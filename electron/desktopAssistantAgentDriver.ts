// The Windows side of agent mode: turns an observation into data the loop can trust, and one approved action into one
// run of the PowerShell script that checks it again and sends the input. Nothing here imports Electron, so it is tested
// with fakes. What the script prints is untrusted: every field is checked, and anything unexpected means "not done".
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { win32 as path } from 'node:path';
import type { AgentActResult, AgentDriver } from './desktopAssistantAgent';
import {
  UNSEEN_STAMP,
  AGENT_ZOOM_STEPS, AGENT_ENTER_REFUSED,
  AGENT_NAMED_ITEMS,
  agentActionRisk,
  agentEnterField,
  agentSelectedItem,
  renamedFile,
  isSecretAgentField,
  readableText,
  type AgentAction,
  type AgentElement,
  type AgentObservation,
  type AgentRect,
  type AgentScreenshot,
} from './desktopAssistantAgentActions';
import { AGENT_BOOTSTRAP, AGENT_CODE_EDITORS, AGENT_NO_TYPING, AGENT_SCRIPT, NEAR_TEXTS } from './desktopAssistantAgentScript';
import { glideEnv } from './desktopAssistantGlideScript';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { foregroundWindow, appWindowShown, releaseMouseButton } from './win32';

type Point = { x: number; y: number };
/** `onReady` is asked when the script is running and waits for the go-ahead; false ends it without any input. */
type RunScript = (mode: string, env: Record<string, string>, signal: AbortSignal, onReady?: () => boolean | Promise<boolean>) => Promise<string>;

export type WindowsAgentDriverDeps = {
  ownWindow(hwnd: string): boolean;
  captureWindow(hwnd: string): Promise<AgentScreenshot | undefined>;
  /** The part around a place of the window, as sharp as the screen shows it. `x` and `y` go from 0 to 1. */
  captureCloser?(hwnd: string, x: number, y: number): Promise<string | undefined>;
  /** The picture with these places of the screen painted over. */
  coverAreas(shot: AgentScreenshot, areas: readonly AgentRect[]): AgentScreenshot | undefined;
  /** How much the picture changed around a screenshot point, 0-255; undefined when it cannot be compared. */
  patchDifference(before: AgentScreenshot, after: AgentScreenshot, x: number, y: number): number | undefined;
  /** Whether the picture shows nothing at all around this point. */
  isBlank?(shot: AgentScreenshot, x: number, y: number): boolean;
  changeWatch(before: AgentScreenshot, different: number): (now: AgentScreenshot) => { x: number; y: number }[];
  supportsImages(): boolean;
  pauseEscape(paused: boolean): void;
  /** Lets the mouse through Yap Yap's own windows, which would otherwise catch it where they lie over the app. */
  letThrough?(on: boolean): void;
  /** Physical pixels. */
  cursor(): Point | undefined;
  /** When Windows last had input from the mouse or the keyboard, and the time now. */
  input?(): { last: number; now: number } | undefined;
  runScript?: RunScript;
  foreground?: () => string;
  /** Whether a window can be seen already. */
  shown?: (hwnd: string) => boolean;
  /** Lets go of the mouse button that a killed script left down. */
  release?: (button: 'left' | 'right') => void;
};

const MAX_ELEMENTS = 150 + NEAR_TEXTS;
/** Files that Explorer has out of view. They go to the AI with every step. */
const MAX_UNSEEN = 80;
const MAX_WINDOWS = 30;
const MAX_OUTPUT_CHARS = 4_000_000;
/** Windows allows 32,767 characters in one environment variable. */
const MAX_ENV_CHARS = 32_000;
const MOUSE_SLACK = 3;
/** How long an opened app may take to come to the front. */
const OPEN_WAIT_MS = 10_000;
const OPEN_POLL_MS = 100;
const WATCH_POLL_MS = 150;
/** A game shows by then whether it took a word, and has stopped flashing or shaking because it did not. */
const JUDGED_MS = 800;
/** Tiles of 8x8 pixels that have to be new at once: fewer are a blinking cursor or a small counter. */
const NEW_TILES = 10;
/** The same for the letters alone, which are this close to their middle. */
const NEW_LETTER_TILES = 4;
const LETTERS_REACH = 56;
/**
 * For the most changed 8x8 tile. Another label at 10-14 px measured 21 or more, even in grey on grey. A blinking caret
 * measured 12-33, so it cannot be told apart and also stops the click.
 */
export const MAX_PATCH_DIFFERENCE = 8;

// --- Reading the observation -------------------------------------------------------------------------------------------

const windowId = /^-?[1-9]\d{0,18}$/;
const stampFormat = /^-?\d+(?:,-?\d+){0,30}\|-?\d+,-?\d+,-?\d+,-?\d+\|[0-9a-f]{64}$/;
const selectionFormat = /^(?:1 this|\d{1,7})$/;
const markFormat = /^\d{1,9}:[0-9a-f]{64}$/;

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined);
const str = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value.length <= max ? value : undefined);

function parseRect(value: unknown): AgentRect | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined;
  if (!value.every((n) => Number.isSafeInteger(n) && Math.abs(n) < 1_000_000)) return undefined;
  const [left, top, right, bottom] = value as number[];
  return right >= left && bottom >= top ? { left, top, right, bottom } : undefined;
}

/** What the script says is selected: how many, which ones and their names. All of it or nothing, so that no part is taken for the whole. */
function parseSelection(raw: Fields): Pick<AgentElement, 'selection' | 'selectionMark' | 'selectedNames'> {
  const selection = str(raw.selection, 10);
  const selectionMark = str(raw.selectionMark, 100);
  if (!selection || !selectionFormat.test(selection) || !selectionMark || !markFormat.test(selectionMark)) return {};
  const count = parseInt(selection, 10);
  if (count > AGENT_NAMED_ITEMS) return raw.selectedNames === undefined ? { selection, selectionMark } : {};
  const names = (Array.isArray(raw.selectedNames) ? raw.selectedNames : []).map((name) => str(name, 2_000)).filter((name) => name?.trim()) as string[];
  return Array.isArray(raw.selectedNames) && raw.selectedNames.length === count && names.length === count ? { selection, selectionMark, selectedNames: names } : {};
}

type Parsed = { element: Omit<AgentElement, 'id'>; offscreen: boolean };

function parseElement(value: unknown): Parsed | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const stamp = str(raw.stamp, 1_000);
  const kind = str(raw.kind, 40);
  const name = str(raw.name, 2_000);
  const automationId = str(raw.automationId ?? '', 2_000);
  const parentId = str(raw.parentId, 2_000);
  const context = str(raw.context ?? '', 2_000);
  const bounds = parseRect(raw.box);
  if (!stamp || !stampFormat.test(stamp) || !kind || !/^[A-Za-z]+$/.test(kind) || name === undefined || automationId === undefined
    || context === undefined || !bounds) return undefined;
  // Firefox says that its address bar is a list to choose from, which reads as "not a field". The id alone proves nothing.
  const editable = raw.editable === true || (kind === 'ComboBox' && automationId === 'urlbar-input' && raw.ownUi === true && raw.password !== true);
  // A name that was too long to send may end in anything: the element counts as unnamed, and a field as protected.
  const cut = raw.cut === true;
  const secret = raw.password === true || raw.cutId === true || (cut && editable) || isSecretAgentField(name, automationId);
  const fieldValue = str(raw.value, 5_000);
  const mark = str(raw.mark, 100);
  return {
    offscreen: raw.offscreen === true || bounds.right === bounds.left || bounds.bottom === bounds.top,
    element: {
      stamp,
      kind,
      name: cut ? '' : name,
      ...(!secret && fieldValue !== undefined ? { value: fieldValue } : {}),
      ...(!secret && raw.valueCut === true ? { valueCut: true as const } : {}),
      ...(!secret && mark && markFormat.test(mark) ? { valueMark: mark } : {}),
      ...(typeof raw.on === 'boolean' ? { on: raw.on } : {}),
      ...(raw.submenu === true ? { submenu: true as const } : {}),
      ...(raw.disabled === true ? { disabled: true as const } : {}),
      ...(raw.focused === true ? { focused: true as const } : {}),
      ...(editable ? { editable: true as const } : {}),
      ...(raw.multiline === true ? { multiline: true as const } : {}),
      ...(secret ? { secret: true as const } : {}),
      ...(raw.terminal === true ? { terminal: true as const } : {}),
      ...(raw.frame === true ? { frame: true as const } : {}),
      ...(raw.ownUi === true ? { ownUi: true as const } : {}),
      ...(automationId ? { automationId } : {}),
      ...(parentId ? { parentId } : {}),
      ...parseSelection(raw),
      ...(context && !cut ? { context } : {}),
      bounds,
    },
  };
}

type Reading = {
  observation: AgentObservation;
  /** Where the window shows password and payment fields: a picture is painted over there. Undefined when it has one and nobody knows where. */
  secrets?: AgentRect[];
};

function parseOutput(output: string): Fields | undefined {
  if (typeof output !== 'string' || output.length > MAX_OUTPUT_CHARS) return undefined;
  try {
    return record(JSON.parse(output.replace(/^\uFEFF/, '').trim()));
  } catch {
    return undefined;
  }
}

function parseWindows(value: unknown, front: string): AgentObservation['windows'] {
  const windows = (Array.isArray(value) ? value : []).flatMap((item) => {
    const other = record(item);
    const id = str(other?.hwnd, 20);
    const app = str(other?.app, 200)?.trim();
    return id && windowId.test(id) && id !== front && app ? [{ hwnd: id, app }] : [];
  });
  return windows.slice(0, MAX_WINDOWS).map((w, i) => ({ id: `w${i + 1}`, ...w }));
}

/** Places to paint over in a picture. The controls are often read only in part, and then the ones that were found count. */
function secretAreas(raw: Fields, parsed: readonly Parsed[]): Pick<Reading, 'secrets'> {
  const told = [...(Array.isArray(raw.secrets) ? raw.secrets.slice(0, 200).flatMap((box) => parseRect(box) ?? []) : []), ...parsed.filter((e) => e.element.secret).map((e) => e.element.bounds)];
  if (!told.length && raw.password !== false) return {};
  return { secrets: told.filter((box) => box.right > box.left && box.bottom > box.top) };
}

function parseReading(output: string): Reading | undefined {
  const raw = parseOutput(output);
  const win = record(raw?.window);
  const hwnd = str(win?.hwnd, 20);
  const title = str(win?.title, 2_000);
  const process = str(win?.process, 300);
  const className = str(win?.className, 300);
  if (!raw || !win || !hwnd || !windowId.test(hwnd) || title === undefined || process === undefined || !Array.isArray(raw.elements)) return undefined;

  const given = raw.elements.slice(0, 10_000);
  const parsed = given.map(parseElement).filter((e): e is Parsed => e !== undefined);
  // Two focused elements cannot both be right. The first one is where the script put the focus.
  const focused = parsed.find((e) => e.element.focused);
  const rest = parsed.filter((e) => e !== focused && !e.element.focused);
  const ordered = [...(focused ? [focused] : []), ...rest.filter((e) => !e.offscreen), ...rest.filter((e) => e.offscreen)];
  const elements = ordered.slice(0, MAX_ELEMENTS).map((e, i) => ({ id: `e${i + 1}`, ...e.element, ...(e.offscreen ? { offscreen: true as const } : {}) }));

  const unseen = [...new Set((Array.isArray(raw.unseen) ? raw.unseen.slice(0, 3_000) : []).map((name) => str(name, 2_000)).filter((name): name is string => Boolean(name?.trim()) && !isSecretAgentField(name!, '')))];
  const room = Math.max(0, Math.min(MAX_UNSEEN, MAX_ELEMENTS - elements.length));
  const known = unseen.slice(0, room).map((name, i) => ({ id: `e${elements.length + i + 1}`, stamp: UNSEEN_STAMP + name, kind: 'ListItem', name, offscreen: true as const, bounds: { left: 0, top: 0, right: 0, bottom: 0 } }));

  return {
    observation: {
      ...(unseen.length > known.length ? { unlisted: unseen.length - known.length } : {}),
      window: { hwnd, title, process, ...(className ? { className } : {}), ...(win.dialog === true ? { dialog: true as const } : {}) },
      elements: [...elements, ...known],
      windows: parseWindows(raw.windows, hwnd),
    },
    ...secretAreas(raw, parsed),
  };
}

export function parseAgentObservation(output: string): AgentObservation | undefined {
  return parseReading(output)?.observation;
}

// --- Running the script --------------------------------------------------------------------------------------------------

/** How long each mode may take. Typing is checked before every 20 characters, so it grows with the text. */
function timeLimit(mode: string, env: Record<string, string>): number {
  // Windows scans a script it has not seen before, which took up to 10 seconds. Every mode sends the same script and a task
  // starts by looking, so only looking and warming up pay for that, and they send no input.
  if (mode === 'observe' || mode === 'read' || mode === 'windows' || mode === 'warm') return 30_000;
  if (mode === 'open') return 20_000; // Windows Search takes a while to come up and to find something
  if (mode === 'draw') return 15_000 + (env.YAPYAP_AGENT_STROKES?.length ?? 0) * 4; // about 25 ms for each point, and what lies between them
  if (mode !== 'type') return 10_000;
  // Every 20 characters is one step, and so is every line break, which is at least one character.
  const text = Buffer.from(env.YAPYAP_AGENT_TEXT ?? '', 'base64').toString('utf8');
  const steps = text.length / 20 + 2 * (text.match(/[\r\n\t\u000b\u000c\u0085\u2028\u2029]/g)?.length ?? 0);
  return Math.min(120_000, 10_000 + steps * 250);
}

/** A click holds the button for about 40 ms. A script that was stopped in that moment gets this long to let go of it. */
const RELEASE_MS = 500;
/** Scripts that were told to stop and are not over yet. */
const ending = new Set<Promise<unknown>>();
/** Resolves once no stopped script can be holding a mouse button any more. For when the app quits, which would end them all at once. */
export const agentInputSettled = async () => { await Promise.allSettled([...ending]); };

/** Helpers that have started and wait for something to do. Starting one takes over a second, so the next ones are always ready. */
const ready: ChildProcessWithoutNullStreams[] = [];
const READY_HELPERS = 2;
/** Without a task they are let go after this long. */
const HELPERS_IDLE_MS = 3 * 60_000;
let helpersIdle: ReturnType<typeof setTimeout> | undefined;

function startHelper(): ChildProcessWithoutNullStreams | undefined {
  const exe = desktopAssistantPowerShell();
  if (!exe) return undefined;
  const inherited = { ...process.env };
  // Set by PowerShell 7 when Yap Yap was started from it; Windows PowerShell cannot load those modules.
  for (const key of Object.keys(inherited)) if (key.toLowerCase() === 'psmodulepath') delete inherited[key];
  const child = spawn(
    exe,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(AGENT_BOOTSTRAP, 'utf16le').toString('base64')],
    { cwd: path.dirname(exe), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: inherited },
  ) as unknown as ChildProcessWithoutNullStreams;
  child.stdin.on('error', () => {}); // the process can end before it has read everything
  child.stdin.write(String(AGENT_SCRIPT.length).padStart(10, '0') + AGENT_SCRIPT, 'ascii');
  return child;
}

/** Lets the waiting helpers go. */
export function releaseAgentHelpers(): void {
  clearTimeout(helpersIdle);
  helpersIdle = undefined;
  for (const child of ready.splice(0)) child.stdin.end();
}

/** Has helpers waiting for the steps to come. */
export function prepareAgentHelpers(): void {
  clearTimeout(helpersIdle);
  helpersIdle = setTimeout(releaseAgentHelpers, HELPERS_IDLE_MS);
  helpersIdle.unref?.();
  while (ready.length < READY_HELPERS) {
    const child = startHelper();
    if (!child) return;
    ready.push(child);
    const gone = () => { const at = ready.indexOf(child); if (at >= 0) ready.splice(at, 1); };
    child.once('close', gone);
    child.once('error', gone);
  }
}

/** Whether the last thing said about the mouse button is that it went down. A drawing presses it many times. */
const buttonDown = (lines: readonly string[]) => Math.max(lines.lastIndexOf('DOWN'), lines.lastIndexOf('DOWN right')) > lines.lastIndexOf('UP');

/** Or that Ctrl went down for a zoom, which takes under half a second. */
const holding = (lines: readonly string[]) => buttonDown(lines) || lines.lastIndexOf('CTRL') > lines.lastIndexOf('UP');

/** Resolves with whatever was printed, also when the script was stopped or failed. Never rejects. */
export const runAgentScript: RunScript = (mode, env, signal, onReady) => {
  const running = new Promise<string>((resolve) => {
    if (signal.aborted) return resolve('');
    const child = ready.shift() ?? startHelper();
    if (!child) return resolve('');
    if (helpersIdle) prepareAgentHelpers();
    const chunks: Buffer[] = [];
    let size = 0;
    let asked = false;
    let closed = false;
    let release: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (closed || release !== undefined) return;
      child.stdin.destroy(); // the script stops by itself if the kill does not reach it
      const printed = Buffer.concat(chunks).toString('latin1');
      if (!holding(printed.split(/\r?\n/))) { child.kill(); return; }
      // Ending it now would leave the button or Ctrl down, or say nothing about a click that happened.
      ending.add(running);
      release = setTimeout(() => child.kill(), RELEASE_MS);
    };
    const timer = setTimeout(stop, timeLimit(mode, env));
    const finish = () => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(release);
      ending.delete(running);
      signal.removeEventListener('abort', stop);
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    };
    signal.addEventListener('abort', stop);
    child.on('error', finish);
    child.on('close', finish);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_CHARS) return stop();
      chunks.push(chunk);
      if (asked || !/^READY\r?\n/.test(Buffer.concat(chunks.slice(0, 4)).toString('latin1'))) return;
      asked = true;
      void (async () => onReady?.())().catch(() => false).then((go) => {
        // Anything printed after READY means the script has given up waiting.
        const waiting = /^READY\r?\n$/.test(Buffer.concat(chunks).toString('latin1'));
        if (signal.aborted || closed || !waiting || child.stdin.destroyed) return;
        if (go === true) child.stdin.write('G');
        else child.stdin.end();
      });
    });
    const orders = Buffer.from(JSON.stringify({ ...env, YAPYAP_AGENT_MODE: mode }), 'utf8');
    child.stdin.write(Buffer.concat([Buffer.from(String(orders.length).padStart(10, '0'), 'ascii'), orders]));
  });
  return running;
};

// --- Acting ----------------------------------------------------------------------------------------------------------------

const KEY_CODES: Record<string, number> = {
  shift: 0x10, ctrl: 0x11, alt: 0x12, enter: 0x0d, esc: 0x1b, tab: 0x09, backspace: 0x08, delete: 0x2e, up: 0x26, down: 0x28,
  left: 0x25, right: 0x27, plus: 0xbb, minus: 0xbd, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, space: 0x20,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0x70 + i])),
  ...Object.fromEntries([...'abcdefghijklmnopqrstuvwxyz0123456789'].map((c) => [c, c.toUpperCase().charCodeAt(0)])),
};

type Failure = Extract<AgentActResult, { ok: false }>;
const no = (kind: Failure['kind'], reason: string): Failure => ({ ok: false, kind, reason });

/** Every last word the script can print other than OK. The model reads the reasons. */
const WORDS: Record<string, Failure> = {
  STALE: no('stale', 'The control changed or the focus moved.'),
  CHANGED: no('stale', 'The text in the field changed.'),
  UNSELECTED: no('failed', 'The text in the field could not be selected, so nothing was typed. Click into the field and press ctrl+a, look whether all of its text is selected, and then type with "replace" false.'),
  NORENAME: no('failed', 'The name of the file did not open for editing, so nothing was typed. It may not be allowed to be renamed.'),
  KEPT: { ...no('failed', 'The old text is still in the field, next to the new one. Put that right before you press Enter or a button: press ctrl+a, then backspace, look whether the field is empty, and type the text again.'), already: 'typed-all' },
  SELECTION: no('stale', 'Something else is selected now.'),
  COMMAND: no('failed', AGENT_ENTER_REFUSED),
  WINDOW: no('window', 'Another window came to the front.'),
  MOVED: no('moved', 'The mouse was moved.'),
  BLOCKED: no('failed', 'This is a terminal. I never type or press keys in a terminal.'),
  SECRET: no('failed', 'This is a password field. I never type there.'),
  HELD: no('failed', 'A key or mouse button is being held down.'),
  FRAME: no('failed', 'I cannot tell which part of this app has the focus, and it could be a terminal. Click the field first. If that does not help, I cannot type in this app.'),
  IDE: no('failed', 'I can’t type in this app, because I can’t tell its editor from its terminal. I can still click in it.'),
  SCALED: no('failed', 'Windows does not give me exact screen positions.'),
  LATE: no('failed', 'The check before this step took too long.'),
  ADMIN: no('failed', 'This program runs as administrator, and Windows does not let me control it.'),
  DISABLED: no('failed', 'This control is disabled.'),
  HIDDEN: no('failed', 'This control is not visible. Scroll to it first.'),
  COVERED: no('failed', 'Something else covers this place.'),
  NOFOCUS: no('failed', 'The field could not be focused. Click it first.'),
  VALUE: no('failed', 'Scrolling here would change a value instead.'),
  LOST: no('failed', 'Windows did not accept all of the input.'),
  ELSEWHERE: no('failed', 'These keys mean something else in this app.'),
  NOSEARCH: no('failed', 'It is not on the taskbar, and Windows Search did not open.'),
  NOTFOUND: no('failed', 'No installed app with that name was found. Try once with the name it has in the Start menu, or tell the user.'),
  REFUSED: no('failed', 'Windows did not bring that window to the front.'),
  CANCELLED: no('failed', 'Stopped.'),
  ERROR: no('failed', 'The control could not be read.'),
};
/** These end a step before its input, unless part of a text had already gone in. */
const NOTHING_SENT = new Set(['STALE', 'CHANGED', 'SELECTION', 'COMMAND', 'WINDOW', 'HELD', 'SCALED', 'LATE']);
const resultLine = /^([A-Z]+)(?: (-?\d{1,6}),(-?\d{1,6}))?$/;

/** Ends early when stopped. */
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const finish = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    resolve();
  };
  const timer = setTimeout(finish, ms);
  signal.addEventListener('abort', finish);
  if (signal.aborted) finish();
});

/** Whether two names mean the same app: "Edge" is Microsoft Edge, but Visual Studio is not Visual Studio Code. */
function sameApp(label: string, wanted: string): boolean {
  const [one, other] = [label, wanted].map((text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  return other !== '' && (one === other || ['microsoft', 'google', 'mozilla', 'windows'].some((maker) => one === maker + other));
}

/** Whether the window in front seems to be this app's. */
function looksLikeApp(name: string, window: AgentObservation['window']): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/\.exe$/, '').replace(/[^\p{L}\p{N}]/gu, '');
  const wanted = plain(name);
  return wanted !== '' && (plain(window.process) === wanted || plain(window.title).endsWith(wanted));
}

/** How many lines and clicks of a drawing lie on top in a window, so that exactly these can be undone, also in a later task. */
const drawn = new Map<string, number>();
const USES_MOUSE: ReadonlySet<string> = new Set<AgentAction['action']>(['open_app', 'click', 'click_at', 'hover', 'draw', 'scroll', 'zoom']);
/** After pointing at something, the mouse rests there until the next step. Yap Yap's own windows stay out of its way that long, at most. */
const REST_MS = 10_000;
const ON_EMPTY = /\b(?:empty|blank|canvas|background|outside|area|space|board|square|cell|tile|map|page|document|paint|fill|draw\w*|dismiss|close)\b/i;
/** So many steps of an own picture can be undone by hand. */
const MAX_OWN_UNDO = 3;

export function createWindowsAgentDriver(deps: WindowsAgentDriverDeps): AgentDriver {
  const run = deps.runScript ?? runAgentScript;
  const foreground = deps.foreground ?? foregroundWindow;
  const shown = deps.shown ?? appWindowShown;
  const release = deps.release ?? releaseMouseButton;
  /** Where the mouse was left. Undefined means nobody can tell, which counts as moved. */
  let leftAt = deps.cursor();
  /** The last input that Windows knows of, right after a step of ours. Anything newer comes from the user. */
  let ours = deps.input?.()?.last;
  /** The last step only pointed at something, so a menu that opened next to it may still hang on the mouse. */
  let pointing = false;
  let resting: ReturnType<typeof setTimeout> | undefined;
  /** How often the last step pressed the mouse, also when it was not finished. */
  let presses = 0;
  /** A window that has just come up, and may not have drawn anything yet. */
  let justOpened = '';

  const runAction = async (mode: string, observation: { window: { hwnd: string } }, env: Record<string, string>, signal: AbortSignal, onReady?: () => boolean | Promise<boolean>): Promise<AgentActResult> => {
    if (!leftAt) return WORDS.MOVED;
    const all = { ...glideEnv(), YAPYAP_AGENT_WINDOW: observation.window.hwnd, YAPYAP_AGENT_CURSOR: `${leftAt.x},${leftAt.y}`, ...(pointing ? { YAPYAP_AGENT_SIDEWAYS: '1' } : {}), ...env };
    if (Object.values(all).some((value) => value.length > MAX_ENV_CHARS || value.includes('\0'))) return no('failed', 'That is too long to send.');
    if (signal.aborted) return WORDS.CANCELLED;
    let output = '';
    presses = 0;
    try {
      output = await run(mode, all, signal, onReady);
    } catch { /* handled below, like a script that printed nothing */ }
    ours = deps.input?.()?.last;
    const lines = output.trim().split(/\r?\n/);
    const match = resultLine.exec(lines.at(-1) ?? '');
    const word = match?.[1] ?? '';
    const ended = word === 'OK' || Object.prototype.hasOwnProperty.call(WORDS, word);
    // Stopped between down and up. Only then: a button that is down at any other time is the user's own. Keys go down and
    // up in one call, so there is never one to let go of.
    const down = lines.find((line) => line === 'DOWN' || line === 'DOWN right');
    presses = lines.filter((line) => line === 'DOWN').length;
    const held = buttonDown(lines);
    if (held) release(down === 'DOWN' ? 'left' : 'right');
    if (ended && match?.[2] !== undefined) leftAt = { x: Number(match[2]), y: Number(match[3]) };
    if (word === 'OK') return { ok: true };
    const failure = ended ? WORDS[word]
      : signal.aborted ? WORDS.CANCELLED
      : no('failed', 'This did not finish, so it may or may not have worked. Look again.');
    // `PRESSED` is said right before a key, and before a covered control is pressed without the mouse. One of these words
    // after it means that the step ended before that.
    const maybe = lines.includes('PRESSED') && !(ended && (word === 'MOVED' || word === 'CANCELLED' || NOTHING_SENT.has(word)));
    const pressed = down ? (held ? 'maybe-clicked' : 'clicked') : maybe ? (mode === 'keys' ? 'maybe-pressed' : 'maybe-clicked') : undefined;
    if (pressed) return { ...failure, already: pressed };
    if (word === 'KEPT') return failure;
    if (lines.includes('TYPED') && env.YAPYAP_AGENT_REPLACE) return { ...failure, already: 'typed', reason: `${failure.reason} But the old text is gone, and part of the new one was already typed.` };
    if (lines.includes('TYPED')) return { ...failure, already: 'typed', reason: `${failure.reason} But part of the text was already typed.` };
    return NOTHING_SENT.has(word) ? { ...failure, reason: `${failure.reason} Nothing was sent.` } : failure;
  };

  /** A click on a point of the picture, or strokes over it. */
  const clickAt = async (action: Extract<AgentAction, { action: 'click_at' | 'draw' }>, observation: AgentObservation, signal: AbortSignal) => {
    const shot = observation.screenshot;
    const strokes = action.action === 'draw' ? action.strokes : [[[action.x, action.y] as const]];
    if (!shot || !strokes.length || !strokes.every((stroke) => stroke.length && stroke.every(([x, y]) => x >= 0 && y >= 0 && x < shot.width && y < shot.height))) return no('failed', 'There is no screenshot of that place.');
    const { left, top, right, bottom } = shot.window;
    const onScreen = ([x, y]: readonly [number, number]) => [
      Math.min(right - 1, Math.round(left + (x * (right - left)) / shot.width)), Math.min(bottom - 1, Math.round(top + (y * (bottom - top)) / shot.height))];
    // Compared while the script already waits, so little time passes before the click, and before the mouse gets there,
    // because buttons change colour under it.
    let looksSame: boolean | undefined;
    const compare = async () => {
      looksSame = false;
      const now = await deps.captureWindow(observation.window.hwnd).catch(() => undefined);
      if (!now || now.width !== shot.width || now.height !== shot.height
        || now.window.left !== left || now.window.top !== top || now.window.right !== right || now.window.bottom !== bottom) return false;
      const difference = deps.patchDifference(shot, now, ...strokes[0][0]);
      looksSame = difference !== undefined && difference <= MAX_PATCH_DIFFERENCE;
      return looksSame;
    };
    const to = strokes.map((stroke) => stroke.flatMap(onScreen).join(',')).join(';');
    const env = { [action.action === 'draw' ? 'YAPYAP_AGENT_STROKES' : 'YAPYAP_AGENT_POINT']: to, YAPYAP_AGENT_FRAME: [left, top, right, bottom].join(',') };
    const result = await runAction(action.action, observation, env, signal, compare);
    return !result.ok && looksSame === false && !signal.aborted ? no('stale', 'The window looks different now, so nothing was clicked.') : result;
  };

  const hoverOver = (action: Extract<AgentAction, { action: 'hover' }>, observation: AgentObservation, targetEnv: Record<string, string>, signal: AbortSignal) => {
    if (action.element !== undefined) return runAction('hover', observation, targetEnv, signal);
    const [shot, { x = -1, y = -1 }] = [observation.screenshot, action];
    if (!shot || x < 0 || y < 0 || x >= shot.width || y >= shot.height) return no('failed', 'There is no screenshot of that place.');
    const { left, top, right, bottom } = shot.window;
    return runAction('hover', observation, {
      YAPYAP_AGENT_POINT: `${Math.min(right - 1, Math.round(left + (x * (right - left)) / shot.width))},${Math.min(bottom - 1, Math.round(top + (y * (bottom - top)) / shot.height))}`,
      YAPYAP_AGENT_FRAME: [left, top, right, bottom].join(','),
    }, signal);
  };

  /** What ended the last waits, and how often in a row. A clock that only ticks must not keep waking the model. */
  let woke = new Map<string, number>();
  const MAX_WAKES = 3;
  /** The last move in a game was not made, because the screen seemed to have changed. */
  let heldBack = false;
  /** Looks several times a second, until something is different. Nothing leaves this computer. */
  const watch = async (differs: (shot: AgentScreenshot, now: AgentScreenshot) => boolean, observation: AgentObservation, ms: number, signal: AbortSignal): Promise<AgentActResult & { changed?: boolean }> => {
    const shot = observation.screenshot;
    if (!shot) return no('failed', 'There is no screenshot of that place.');
    const until = performance.now() + ms;
    do {
      await pause(WATCH_POLL_MS, signal);
      if (signal.aborted) return WORDS.CANCELLED;
      if (foreground() !== observation.window.hwnd) return WORDS.WINDOW;
      const now = await deps.captureWindow(observation.window.hwnd).catch(() => undefined);
      if (!now) continue;
      if (differs(shot, now)) return { ok: true, note: 'It looks different now.', changed: true };
    } while (performance.now() < until);
    return { ok: true, note: 'Nothing changed there so far.', changed: false };
  };

  const processName = (process: string) => process.trim().toLowerCase().replace(/\.exe$/, '');
  /** The script judges this again on the live control; here it saves starting it. */
  const onFrame = (element: AgentElement | undefined, process: string) => {
    const inCodeEditor = AGENT_CODE_EDITORS.includes(processName(process));
    if (!element) return inCodeEditor;
    return element.frame === true || (inCodeEditor && element.kind === 'Document' && !element.editable && ['', 'RootWebArea'].includes(element.automationId ?? ''));
  };

  /** Opening only starts an app. The next look has to find its window, so this waits until another one is in front. */
  const waitForApp = async (before: string, signal: AbortSignal): Promise<AgentActResult> => {
    for (let waited = 0; waited < OPEN_WAIT_MS; waited += OPEN_POLL_MS) {
      const now = foreground();
      if (windowId.test(now) && now !== before && !deps.ownWindow(now) && shown(now)) {
        justOpened = now;
        return { ok: true };
      }
      await pause(OPEN_POLL_MS, signal);
      if (signal.aborted) return { ...WORDS.CANCELLED, already: 'opened' };
    }
    return { ok: true, note: 'Its window has not come to the front yet.' };
  };

  const switchTo = (to: { hwnd: string; app: string }, observation: AgentObservation, signal: AbortSignal) =>
    runAction('switch', observation, { YAPYAP_AGENT_TO: to.hwnd, YAPYAP_AGENT_APP: Buffer.from(to.app, 'utf8').toString('base64') }, signal);

  const act = async (action: AgentAction, observation: AgentObservation, signal: AbortSignal): Promise<AgentActResult> => {
    if (signal.aborted) return WORDS.CANCELLED;
    // The loop has already refused these. Checked again, because this is the last place that knows the field's name.
    const risk = agentActionRisk(action, observation);
    if (risk === 'blocked') return no('failed', 'I never type into password or payment fields or into a terminal.');
    if (risk === 'refused') return observation.own ? no('failed', 'No app is in front. Open one or switch to one first.') : WORDS.COMMAND;
    const one = (id: string | undefined) => {
      const found = observation.elements.filter((e) => (id === undefined ? e.focused : e.id === id));
      return found.length === 1 ? found[0] : undefined;
    };
    const target = 'element' in action && action.element !== undefined ? one(action.element) : undefined;
    if ('element' in action && action.element !== undefined && !target) return no('failed', 'That element is not on the list.');
    // Neither is "blocked" in the risk rules, which would end the task: the model may go on by clicking.
    if (action.action === 'type' || action.action === 'keys' || action.action === 'try_words') {
      if (AGENT_NO_TYPING.includes(processName(observation.window.process))) return WORDS.IDE;
      if (onFrame(target ?? one(undefined), observation.window.process)) return WORDS.FRAME;
    }
    const targetEnv: Record<string, string> = { YAPYAP_AGENT_TARGET: target?.stamp ?? '' };
    const focusEnv = { YAPYAP_AGENT_FOCUS: one(undefined)?.stamp ?? 'none' };

    switch (action.action) {
      case 'open_app': {
        // An app that is open already only has to come to the front.
        const open = observation.windows.filter((w) => sameApp(w.app, action.name) && !deps.ownWindow(w.hwnd));
        if (open.length === 1) return switchTo(open[0], observation, signal);
        if (!observation.own && looksLikeApp(action.name, observation.window)) return { ok: true, note: 'It is in front already.' };
        const before = foreground();
        const opened = await runAction('open', observation, { YAPYAP_AGENT_NAME: Buffer.from(action.name, 'utf8').toString('base64') }, signal);
        return opened.ok ? waitForApp(before, signal) : opened;
      }
      case 'switch_to': {
        const to = observation.windows.find((w) => w.id === action.window);
        if (!to || deps.ownWindow(to.hwnd)) return no('failed', 'That window is not on the list.');
        return switchTo(to, observation, signal);
      }
      case 'click':
        return runAction('click', observation, targetEnv, signal);
      case 'wait_for_change': {
        let changes: ReturnType<typeof deps.changeWatch> | undefined;
        return watch((shot, now) => {
          const fresh = (changes ??= deps.changeWatch(shot, MAX_PATCH_DIFFERENCE))(now).map(({ x, y }) => `${x},${y}`);
          if (fresh.length < NEW_TILES || !fresh.some((tile) => (woke.get(tile) ?? 0) < MAX_WAKES)) return false;
          woke = new Map(fresh.map((tile) => [tile, (woke.get(tile) ?? 0) + 1]));
          return true;
        }, observation, action.seconds * 1000, signal);
      }
      case 'try_words': {
        const tried: string[] = [];
        woke.clear();
        const shot = observation.screenshot;
        if (!shot) return no('failed', 'There is no screenshot of the game.');
        const { left, top, right, bottom } = shot.window;
        const [across, down] = [shot.width / (right - left), shot.height / (bottom - top)];
        const field = observation.elements.find((e) => e.focused && e.editable)?.bounds;
        // What is typed shows up in the field, so that says nothing. Models often give the field as the place of the letters,
        // so where the field is known, anything new outside it counts instead.
        const outside = ({ x, y }: { x: number; y: number }) => !field || x < (field.left - left) * across - 12 || x > (field.right - left) * across + 12 || y < (field.top - top) * down - 12 || y > (field.bottom - top) * down + 12;
        const changes = deps.changeWatch(shot, MAX_PATCH_DIFFERENCE);
        /** Looks until the time is up, and then says whether the last look shows something new that stays. */
        const turnedOver = async (ms: number) => {
          let fresh: { x: number; y: number }[] = [];
          const looked = await watch((_, now) => { fresh = changes(now); return false; }, observation, ms, signal);
          const changed = field ? fresh.filter(outside).length >= NEW_TILES : fresh.filter(({ x, y }) => Math.abs(x - action.x) < LETTERS_REACH && Math.abs(y - action.y) < LETTERS_REACH).length >= NEW_LETTER_TILES;
          return { ...looked, changed };
        };
        // The words were thought of for letters that may be gone by now. Not typing twice in a row would be worse than a wrong word.
        const early = heldBack ? undefined : await turnedOver(WATCH_POLL_MS);
        heldBack = false;
        if (early && !early.ok) return early;
        if (early?.changed) heldBack = true;
        if (early?.changed) return { ok: true, note: 'Typed nothing: the letters changed in the meantime. Look at whose turn it is, and at the new letters.' };
        for (const word of action.words) {
          const sent = await runAction('submit', observation, { ...focusEnv, YAPYAP_AGENT_TEXT: Buffer.from(word, 'utf8').toString('base64') }, signal);
          if (!sent.ok) return tried.length && sent.kind === 'stale' ? { ok: true, note: `Tried ${tried.join(', ')}. The field is gone, so the turn is over.` } : sent;
          tried.push(word);
          const after = await turnedOver(JUDGED_MS);
          if (!after.ok) return { ...after, already: 'typed-all' };
          if (after.changed) return { ok: true, note: `“${word}” was accepted, or the turn is over: the screen changed.${tried.length > 1 ? ` Not accepted: ${tried.slice(0, -1).join(', ')}.` : ''}` };
        }
        return { ok: true, note: `Not accepted: ${tried.join(', ')}. Nothing changed, so try other words.` };
      }
      case 'take_back': {
        const { hwnd } = observation.window;
        // Nothing is left of it, so what comes instead can be drawn.
        if (!drawn.get(hwnd)) return { ok: true };
        for (let left = Math.min(drawn.get(hwnd)!, action.lines ?? Infinity); left > 0; left -= 100) {
          const undone = await runAction('keys', observation, { ...focusEnv, YAPYAP_AGENT_DREW: '1', YAPYAP_AGENT_KEYS: `${KEY_CODES.ctrl},${KEY_CODES.z}`, YAPYAP_AGENT_TIMES: String(Math.min(100, left)) }, signal);
          if (!undone.ok) return undone;
          drawn.set(hwnd, drawn.get(hwnd)! - Math.min(100, left));
        }
        return { ok: true };
      }
      case 'hover':
        return hoverOver(action, observation, targetEnv, signal);
      case 'click_at':
        return clickAt(action, observation, signal);
      case 'draw': {
        const made = await clickAt(action, observation, signal);
        const { hwnd } = observation.window;
        // What was drawn before it broke off is to be taken back as well.
        const lines = made.ok ? action.strokes.length : presses;
        if (lines) drawn.set(hwnd, (drawn.get(hwnd) ?? 0) + lines);
        return made.ok || !presses ? made : { ...made, drew: presses };
      }
      case 'type': {
        // With nothing focused there is no telling where the text would go.
        const into = target ?? one(undefined);
        if (!into) return WORDS.NOFOCUS;
        const renames = !!renamedFile(action, observation);
        const typed = await runAction('type', observation, { ...targetEnv, ...focusEnv, ...(renames ? { YAPYAP_AGENT_TARGET: into.stamp, YAPYAP_AGENT_RENAME: '1' } : {}), ...(action.replace || renames ? { YAPYAP_AGENT_REPLACE: into.valueMark ?? 'none' } : {}), YAPYAP_AGENT_TEXT: Buffer.from(action.text, 'utf8').toString('base64') }, signal);
        // Nobody can tell what such a field holds now.
        return typed.ok && action.replace && !renames && (!into.editable || into.value === undefined) ? { ok: true, note: 'Its old text could not be read. Look whether the field holds only the new text before you go on.' } : typed;
      }
      case 'keys': {
        const names = action.combo.split('+');
        const keys = names.map((name) => (Object.prototype.hasOwnProperty.call(KEY_CODES, name) ? KEY_CODES[name] : 0));
        if (keys.includes(0)) return no('failed', 'That key is not allowed.');
        // What was judged, and shown on the card, is the text or the selection as it was then. The script compares it right before the key.
        const field = agentEnterField(action, observation);
        const item = agentSelectedItem(action, observation);
        const env = {
          ...focusEnv, YAPYAP_AGENT_KEYS: keys.join(','), ...(action.combo === 'ctrl+z' && drawn.get(observation.window.hwnd) ? { YAPYAP_AGENT_DREW: '1' } : {}), ...(action.times ? { YAPYAP_AGENT_TIMES: String(action.times) } : {}), ...(field ? { YAPYAP_AGENT_VALUE: field.valueMark ?? 'none' } : {}),
          ...(item ? { YAPYAP_AGENT_SELECTION: item.selectionMark ?? 'none' } : {}),
        };
        // A model that wants another color would undo until the canvas is empty.
        if (action.combo === 'ctrl+z' && (action.times ?? 1) > MAX_OWN_UNDO && drawn.get(observation.window.hwnd)) return no('failed', 'That would take your picture back line by line, so nothing was pressed. To change it, use change_picture. If they want it gone, use remove_picture.');
        if (!names.includes('esc')) {
          const pressed = await runAction('keys', observation, env, signal);
          const { hwnd } = observation.window;
          if (pressed.ok && action.combo === 'ctrl+z') drawn.set(hwnd, Math.max(0, (drawn.get(hwnd) ?? 0) - (action.times ?? 1)));
          return pressed;
        }
        // Yap Yap's own Escape shortcut would take the key and stop the task. It is off only from the moment the script is
        // ready to press, so that the user can stop the task with it until then.
        let paused = false;
        try {
          return await runAction('keys', observation, { ...env, YAPYAP_AGENT_WAIT: '1' }, signal, () => {
            paused = true;
            deps.pauseEscape(true);
            return true;
          });
        } finally {
          if (paused) deps.pauseEscape(false);
        }
      }
      case 'look_closer': {
        const { hwnd } = observation.window;
        const shot = observation.screenshot;
        const closer = shot && observation.nothingPrivate && deps.supportsImages() ? await deps.captureCloser?.(hwnd, action.x / shot.width, action.y / shot.height) : undefined;
        if (signal.aborted) return WORDS.CANCELLED;
        return closer ? { ok: true, closer } : no('failed', 'A closer picture could not be taken. Go by the one you have.');
      }
      case 'read_window': {
        if (observation.elements.some((e) => e.secret)) return no('failed', 'There is a private field in this window, so its text is not read as a whole. Go by the picture and the list.');
        const output = await run('read', { YAPYAP_AGENT_WINDOW: observation.window.hwnd }, signal).catch(() => '');
        if (signal.aborted) return WORDS.CANCELLED;
        const text = parseOutput(output)?.text;
        const read = typeof text === 'string' ? readableText(text) : '';
        return read ? { ok: true, read } : no('failed', 'Its text cannot be read. Go by the picture, and scroll.');
      }
      case 'scroll':
        return runAction('scroll', observation, { ...targetEnv, YAPYAP_AGENT_DIRECTION: action.direction }, signal);
      case 'zoom':
        return runAction('scroll', observation, { YAPYAP_AGENT_DIRECTION: action.direction === 'in' ? 'up' : 'down', YAPYAP_AGENT_ZOOM: String(action.times ?? AGENT_ZOOM_STEPS) }, signal);
      default:
        return no('failed', 'That is not something to do on the screen.');
    }
  };

  return {
    async warmUp() {
      // Only saves time later, so a failure does not matter.
      await run('warm', {}, new AbortController().signal).catch(() => undefined);
      if (!deps.runScript) prepareAgentHelpers();
    },
    async observe(signal) {
      const hwnd = foreground();
      if (signal.aborted || !windowId.test(hwnd)) return undefined;
      if (deps.ownWindow(hwnd)) {
        const output = await run('windows', { YAPYAP_AGENT_WINDOW: hwnd }, signal).catch(() => '');
        if (signal.aborted) return undefined;
        const windows = parseWindows(parseOutput(output)?.windows, hwnd).filter((w) => !deps.ownWindow(w.hwnd));
        return { own: true, window: { hwnd, title: '', process: '' }, elements: [], windows };
      }
      let reading: Reading | undefined;
      // Taken while the controls are read, so that seeing costs no extra time. A new window is still blank then.
      const look = () => (deps.supportsImages() ? deps.captureWindow(hwnd).catch(() => undefined) : undefined);
      const early = justOpened !== hwnd;
      const capture = early ? look() : undefined;
      try {
        reading = parseReading(await run('observe', { YAPYAP_AGENT_WINDOW: hwnd }, signal));
      } catch { /* nothing readable */ }
      // The script answers for the window it was given; this makes sure of it.
      if (!reading || signal.aborted || reading.observation.window.hwnd !== hwnd) return undefined;
      const { observation, secrets } = reading;
      observation.windows = observation.windows.filter((w) => !deps.ownWindow(w.hwnd));
      const taken = await (early ? capture : look());
      if (signal.aborted) return undefined;
      justOpened = '';
      if (secrets?.length === 0) observation.nothingPrivate = true;
      const screenshot = !taken || !secrets ? undefined : secrets.length ? deps.coverAreas(taken, secrets) : taken;
      if (screenshot && foreground() === hwnd) observation.screenshot = screenshot;
      return observation;
    },
    async act(action, observation, signal) {
      const mouse = USES_MOUSE.has(action.action);
      const rested = resting !== undefined;
      clearTimeout(resting);
      resting = undefined;
      let rests = false;
      try {
        if (mouse) deps.letThrough?.(true);
        const acted = await act(action, observation, signal);
        rests = acted.ok && (action.action === 'hover' || (pointing && !mouse));
        return acted;
      } catch {
        return no('failed', 'Something went wrong, so it may not have worked.');
      } finally {
        pointing = rests;
        if (rests && action.action === 'hover') resting = setTimeout(() => { resting = undefined; deps.letThrough?.(false); }, REST_MS);
        else if (mouse || rested) deps.letThrough?.(false);
      }
    },
    async instant(order, signal) {
      const hwnd = foreground();
      if (!windowId.test(hwnd) || deps.ownWindow(hwnd)) return WORDS.WINDOW;
      const env: Record<string, string> = order.do === 'keys'
        ? { YAPYAP_AGENT_KEYS: order.combo.split('+').map((name) => KEY_CODES[name]).join(','), ...(order.in === 'tabs' ? { YAPYAP_AGENT_TABS: '1' } : {}) }
        : { YAPYAP_AGENT_DIRECTION: order.direction, YAPYAP_AGENT_NOTCHES: String(order.notches) };
      leftAt = deps.cursor();
      try {
        if (order.do === 'scroll') deps.letThrough?.(true);
        return await runAction('instant', { window: { hwnd } }, env, signal);
      } finally { if (order.do === 'scroll') deps.letThrough?.(false); }
    },
    reveal: (element, observation, signal) => runAction('reveal', observation, { YAPYAP_AGENT_TARGET: element.stamp }, signal),
    nothingAt(action, observation) {
      const shot = observation.screenshot;
      if ((action.action !== 'click_at' && action.action !== 'hover') || !shot || action.x === undefined || action.y === undefined) return false;
      // An empty page to write on, a canvas or a board is empty and still meant.
      if (ON_EMPTY.test(`${action.english ?? ''} ${action.effect ?? ''}`)) return false;
      const { left, top, right, bottom } = shot.window;
      const [x, y] = [left + (action.x * (right - left)) / shot.width, top + (action.y * (bottom - top)) / shot.height];
      if (observation.elements.some((e) => e.editable && x >= e.bounds.left && x < e.bounds.right && y >= e.bounds.top && y < e.bounds.bottom)) return false;
      return deps.isBlank?.(shot, action.x, action.y) === true;
    },
    userMovedMouse() {
      const now = deps.cursor();
      return !now || !leftAt || Math.abs(now.x - leftAt.x) > MOUSE_SLACK || Math.abs(now.y - leftAt.y) > MOUSE_SLACK;
    },
    front: () => foreground(),
    resetMouse() {
      leftAt = deps.cursor();
      ours = deps.input?.()?.last;
    },
    idle() {
      const input = deps.input?.();
      return input && { ms: input.now - input.last, since: input.last !== ours };
    },
  };
}
