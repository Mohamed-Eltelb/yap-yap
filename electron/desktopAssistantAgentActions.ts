// The safety core of agent mode: what the model may ask for, and which steps run, ask the user first, or are
// refused. Everything the model sends is untrusted, and anything this file cannot identify counts as risky.
import { isRiskyDesktopAssistantControl } from './desktopAssistantRequest';
import { REMOTE_PROCESSES, TERMINAL_PROCESSES } from './selectionCopy';

export type AgentRect = { left: number; top: number; right: number; bottom: number };

export type AgentElement = {
  id: string;
  /** Opaque here: the script builds it from everything the risk decision rests on. */
  stamp: string;
  kind: string;
  name: string;
  value?: string;
  focused?: true;
  editable?: true;
  multiline?: true;
  /** Password or payment field. */
  secret?: true;
  /** The element, or a near ancestor, looks like a terminal. */
  terminal?: true;
  automationId?: string;
  /** Name of the nearest dialog around the element. */
  context?: string;
  bounds: AgentRect;
};

export type AgentScreenshot = { pngDataUrl: string; width: number; height: number; window: AgentRect };

export type AgentObservation = {
  window: { hwnd: string; title: string; process: string; dialog?: true };
  elements: AgentElement[];
  windows: { id: string; hwnd: string; app: string }[];
  screenshot?: AgentScreenshot;
};

type Common = { risky?: boolean; say?: string };
export type AgentAction = (
  | { action: 'open_app'; name: string }
  | { action: 'switch_to'; window: string }
  | { action: 'click'; element: string }
  | { action: 'click_at'; x: number; y: number }
  | { action: 'type'; element?: string; text: string }
  | { action: 'keys'; combo: string }
  | { action: 'scroll'; element?: string; direction: 'up' | 'down' }
  | { action: 'wait'; seconds: number }
  | { action: 'done'; message: string }
  | { action: 'ask_user'; question: string }
) & Common;

/** No `win`: it reaches Run and Start search, which would bypass the command-approval setting. */
export const AGENT_KEYS: readonly string[] = [
  'ctrl', 'alt', 'shift', 'enter', 'esc', 'tab', 'backspace', 'delete', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown', 'space',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
];

const MAX_TYPE_CHARS = 4000;
const MAX_WAIT_SECONDS = 5;
const NAME_CHARS = 80;
const VALUE_CHARS = 200;
const LABEL_TEXT_CHARS = 60;

// --- Small helpers ---------------------------------------------------------------------------------------------

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  // Never leave half of an emoji behind.
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

const processKey = (process: unknown) => (typeof process === 'string' ? process : '').trim().toLowerCase().replace(/\.exe$/, '');

// --- Key combinations -------------------------------------------------------------------------------------------

const KEY_SET = new Set(AGENT_KEYS);
const MODIFIERS = ['ctrl', 'alt', 'shift'];
const KEY_ALIASES: Record<string, string> = {
  control: 'ctrl', ctl: 'ctrl', escape: 'esc', return: 'enter', del: 'delete', bksp: 'backspace', spacebar: 'space',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', pgup: 'pageup', pgdn: 'pagedown',
  pagedn: 'pagedown', option: 'alt',
};

/** The one spelling of a combination: modifiers in a fixed order, lower case, aliases resolved. */
function normalizeCombo(raw: unknown): { combo: string; mods: string[]; key: string } | { error: string } {
  if (typeof raw !== 'string') return { error: 'keys needs a "combo" string' };
  const shown = JSON.stringify(cut(raw, 40));
  const mods = new Set<string>();
  let key: string | undefined;
  for (const part of raw.split('+')) {
    const token = part.toLowerCase().replace(/\s+/g, '');
    const name = KEY_ALIASES[token] ?? token;
    if (!name) return { error: `The key combination ${shown} has an empty key` };
    if (!KEY_SET.has(name)) return { error: `The key "${cut(name, 20)}" in ${shown} is not allowed` };
    if (MODIFIERS.includes(name)) {
      if (mods.has(name)) return { error: `The modifier "${name}" appears twice in ${shown}` };
      mods.add(name);
    } else {
      if (key) return { error: `${shown} has more than one non-modifier key` };
      key = name;
    }
  }
  if (!key) return { error: `${shown} has only modifiers and no key` };
  const ordered = MODIFIERS.filter((m) => mods.has(m));
  return { combo: [...ordered, key].join('+'), mods: ordered, key };
}

// --- Secret fields and card numbers ------------------------------------------------------------------------------

const SECRET_WORDS = /\b(?:pass(?:words?|codes?|phrases?)|passwd|pwd|pin|otp|cvv2?|cvc2?|cvn|csc|security code|card (?:number|no|num)|credit card|debit card|iban|(?:one time|verification|authentication|auth|2fa|sms) code)\b/;

/** Words only: "Pinned messages" is not a PIN. An automation id such as `txtPassword` is split into words first. */
export function isSecretAgentField(name: string, automationId?: string): boolean {
  const words = (text: unknown) =>
    (typeof text === 'string' ? text : '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ');
  return SECRET_WORDS.test(words(name)) || SECRET_WORDS.test(words(automationId));
}

/** Western, Arabic-Indic, Extended Arabic-Indic and fullwidth digits. */
function digitValue(ch: string): number {
  const c = ch.charCodeAt(0);
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x660 && c <= 0x669) return c - 0x660;
  if (c >= 0x6f0 && c <= 0x6f9) return c - 0x6f0;
  if (c >= 0xff10 && c <= 0xff19) return c - 0xff10;
  return -1;
}

function luhnValid(digits: number[]): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits[i];
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Replaces any Luhn-valid 13–19 digit number (spaces and dashes allowed between digits) with `[hidden number]`. */
export function redactAgentValue(value: string): string {
  if (typeof value !== 'string') return '';
  // Runs of digits that may be separated by one space or dash. A number may sit inside a longer run
  // ("2024 4111 1111 1111 1111"), so windows of 13-19 digits are tried, but only between group boundaries:
  // a 16-digit number that fails the check is not cut into smaller ones.
  const hidden: [number, number][] = [];
  let run: { at: number; digit: number; group: number }[] = [];
  let group = 0;
  const flush = () => {
    const groupStart = (k: number) => k === 0 || run[k - 1].group !== run[k].group;
    const groupEnd = (k: number) => k === run.length - 1 || run[k + 1].group !== run[k].group;
    for (let i = 0; i + 13 <= run.length; ) {
      let hit = 0;
      if (groupStart(i)) {
        for (let len = Math.min(19, run.length - i); len >= 13 && !hit; len--) {
          if (groupEnd(i + len - 1) && luhnValid(run.slice(i, i + len).map((d) => d.digit))) hit = len;
        }
      }
      if (hit) {
        hidden.push([run[i].at, run[i + hit - 1].at + 1]);
        i += hit;
      } else i++;
    }
    run = [];
    group = 0;
  };
  for (let i = 0; i < value.length; i++) {
    const digit = digitValue(value[i]);
    if (digit >= 0) {
      run.push({ at: i, digit, group });
    } else if (run.length && /[ \-\u00a0]/.test(value[i]) && digitValue(value[i + 1] ?? '') >= 0 && digitValue(value[i - 1] ?? '') >= 0) {
      group++;
    } else flush();
  }
  flush();
  if (!hidden.length) return value;
  let out = '';
  let from = 0;
  for (const [start, end] of hidden) {
    out += value.slice(from, start) + '[hidden number]';
    from = end;
  }
  return out + value.slice(from);
}

// --- Parsing ---------------------------------------------------------------------------------------------------------

const ACTIONS = ['open_app', 'switch_to', 'click', 'click_at', 'type', 'keys', 'scroll', 'wait', 'done', 'ask_user'];
const LINE_BREAK_OR_TAB = /[\r\n\u2028\u2029\u0085\u000b\u000c\t]/;
// Control characters other than tab and the line breaks above.
const OTHER_CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f]/;

type Fields = Record<string, unknown>;

export function parseAgentAction(reply: string, observation: AgentObservation): { action: AgentAction } | { error: string } {
  try {
    return parseUnchecked(reply, observation);
  } catch {
    // The model's text must never take the loop down.
    return { error: 'The reply could not be read as an action' };
  }
}

function parseUnchecked(reply: string, observation: AgentObservation): { action: AgentAction } | { error: string } {
  if (typeof reply !== 'string') return { error: 'The reply is not text' };
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end < start) return { error: 'The reply is not a JSON action' };
  let raw: unknown;
  try {
    raw = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return { error: 'The reply is not valid JSON' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'The reply must be one JSON object' };
  const fields = raw as Fields;
  // Own properties only, so nothing is ever read through the prototype.
  const field = (key: string): unknown => (Object.prototype.hasOwnProperty.call(fields, key) && fields[key] !== null ? fields[key] : undefined);

  const name = field('action');
  if (typeof name !== 'string') return { error: 'The JSON has no "action" text' };
  if (!ACTIONS.includes(name)) return { error: `Unknown action ${JSON.stringify(cut(name, 40))}. Use one of: ${ACTIONS.join(', ')}` };

  const risky = field('risky');
  if (risky !== undefined && typeof risky !== 'boolean') return { error: '"risky" must be true or false' };
  const say = field('say');
  if (say !== undefined && typeof say !== 'string') return { error: '"say" must be text' };
  const common: Common = { ...(risky !== undefined ? { risky } : {}), ...(say?.trim() ? { say: cut(say.trim(), 200) } : {}) };

  const elements = Array.isArray(observation?.elements) ? observation.elements : [];
  const knownElement = (id: unknown, label: string): { id: string } | { error: string } => {
    if (typeof id !== 'string' || !id) return { error: `${label} needs an "element" id` };
    const matches = elements.filter((e) => e.id === id);
    if (matches.length !== 1) return { error: `Unknown element ${JSON.stringify(cut(id, 40))}: pick an id from the list` };
    return { id };
  };
  const text = (key: string, label: string, max: number): { value: string } | { error: string } => {
    const value = field(key);
    if (typeof value !== 'string') return { error: `${label} needs "${key}" text` };
    const trimmed = value.trim();
    if (!trimmed) return { error: `${label} "${key}" is empty` };
    return { value: cut(trimmed, max) };
  };

  switch (name) {
    case 'open_app': {
      const app = text('name', 'open_app', 100);
      return 'error' in app ? app : { action: { action: 'open_app', name: app.value, ...common } };
    }
    case 'switch_to': {
      const id = field('window');
      const windows = Array.isArray(observation?.windows) ? observation.windows : [];
      if (typeof id !== 'string' || windows.filter((w) => w.id === id).length !== 1) {
        return { error: `Unknown window ${JSON.stringify(cut(String(id ?? ''), 40))}: pick an id from "windows"` };
      }
      return { action: { action: 'switch_to', window: id, ...common } };
    }
    case 'click': {
      const target = knownElement(field('element'), 'click');
      return 'error' in target ? target : { action: { action: 'click', element: target.id, ...common } };
    }
    case 'click_at': {
      const x = field('x');
      const y = field('y');
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
        return { error: 'click_at needs numbers "x" and "y"' };
      }
      const shot = observation?.screenshot;
      if (!shot) return { error: 'click_at needs a screenshot, and there is none this step' };
      if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) {
        return { error: `click_at (${x}, ${y}) is outside the screenshot (${shot.width} x ${shot.height})` };
      }
      return { action: { action: 'click_at', x, y, ...common } };
    }
    case 'type': {
      const value = field('text');
      if (typeof value !== 'string') return { error: 'type needs "text"' };
      if (value.length === 0) return { error: 'type "text" is empty' };
      if (value.length > MAX_TYPE_CHARS) return { error: `type "text" is ${value.length} characters; the limit is 4000` };
      if (OTHER_CONTROLS.test(value)) return { error: 'type "text" contains a control character' };
      let element: string | undefined;
      if (field('element') !== undefined) {
        const target = knownElement(field('element'), 'type');
        if ('error' in target) return target;
        element = target.id;
      }
      if (LINE_BREAK_OR_TAB.test(value)) {
        const focused = elements.filter((e) => e.focused);
        const targets = element ? elements.filter((e) => e.id === element) : focused;
        if (targets.length !== 1 || !targets[0].multiline) {
          return { error: 'type "text" has a line break or tab, but the target is not a multi-line field' };
        }
      }
      return { action: { action: 'type', ...(element ? { element } : {}), text: value, ...common } };
    }
    case 'keys': {
      const normal = normalizeCombo(field('combo'));
      return 'error' in normal ? normal : { action: { action: 'keys', combo: normal.combo, ...common } };
    }
    case 'scroll': {
      const direction = field('direction');
      if (direction !== 'up' && direction !== 'down') return { error: 'scroll "direction" must be "up" or "down"' };
      let element: string | undefined;
      if (field('element') !== undefined) {
        const target = knownElement(field('element'), 'scroll');
        if ('error' in target) return target;
        element = target.id;
      }
      return { action: { action: 'scroll', ...(element ? { element } : {}), direction, ...common } };
    }
    case 'wait': {
      const seconds = field('seconds');
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return { error: 'wait needs a number of "seconds"' };
      return { action: { action: 'wait', seconds: Math.min(MAX_WAIT_SECONDS, Math.max(0, seconds)), ...common } };
    }
    case 'done': {
      const message = text('message', 'done', 500);
      return 'error' in message ? message : { action: { action: 'done', message: message.value, ...common } };
    }
    default: {
      const question = text('question', 'ask_user', 500);
      return 'error' in question ? question : { action: { action: 'ask_user', question: question.value, ...common } };
    }
  }
}


// --- Risk ---------------------------------------------------------------------------------------------------------------

const BLOCKED_PROCESSES = new Set([...TERMINAL_PROCESSES, 'putty', 'wsl', 'bash', 'plink', 'powershell_ise', ...REMOTE_PROCESSES]);
const BROWSERS = new Set(['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'comet', 'arc']);
const VERIFIED_EDITORS = new Set(['notepad', 'notepad++', 'wordpad', 'winword']);
const SEARCH_BLOCKED_PROCESSES = new Set(['explorer', 'searchhost', 'startmenuexperiencehost', 'searchapp']);

// The agent adds to the shared list of risky words: calls, posts and discards are as final as a Send.
const AGENT_RISKY = /\b(?:leav(?:e|es|ing)|hang[\s-]*up|disconnect|end[\s-]*call|call|discard|without saving|don['’]?t save|post|publish|share|accept|decline|reject|overwrite|replace|block|paste|sign[\s-]*out|log[\s-]*out)(?:s|es|d|ed|ing)?\b/i;
const riskyText = (text: unknown) => typeof text === 'string' && (isRiskyDesktopAssistantControl(text) || AGENT_RISKY.test(text));

const SAFE_PLAIN_KEYS = new Set(['tab', 'esc', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown']);
const SAFE_COMBOS = new Set(['shift+tab', 'ctrl+a', 'ctrl+f', 'ctrl+tab', 'ctrl+shift+tab']);
const BROWSER_COMBOS = new Set(['ctrl+w', 'ctrl+t', 'ctrl+l', 'alt+left', 'alt+right']);
const SECRET_FRIENDLY_COMBOS = new Set(['tab', 'shift+tab', 'esc']);

const isSecret = (e: AgentElement) => e.secret === true || isSecretAgentField(e.name, e.automationId);

/** A click on this element, judged from its words and its surroundings. */
function clickRisk(element: AgentElement, observation: AgentObservation): 'risky' | 'safe' {
  if (!(typeof element.name === 'string' ? element.name : '').trim()) return 'risky';
  if (riskyText(element.name) || riskyText(element.context)) return 'risky';
  if (observation.window.dialog && riskyText(observation.window.title)) return 'risky';
  return 'safe';
}

/** Enter is safe in a search box (outside the system search) and in a browser's address bar, nowhere else. */
function enterInFieldRisk(element: AgentElement, observation: AgentObservation, process: string): 'risky' | 'safe' {
  if (observation.window.dialog || element.multiline) return 'risky';
  if (riskyText(element.name) || riskyText(element.context)) return 'risky';
  const name = typeof element.name === 'string' ? element.name : '';
  if (/\b(?:search|find)\b/i.test(name) && !SEARCH_BLOCKED_PROCESSES.has(process)) return 'safe';
  if (/\b(?:address|url)\b/i.test(name) && BROWSERS.has(process)) return 'safe';
  return 'risky';
}

function keysRisk(combo: string, observation: AgentObservation, process: string): 'risky' | 'safe' {
  const normal = normalizeCombo(combo);
  if ('error' in normal) return 'risky';
  const { mods, key } = normal;
  const focused = observation.elements.filter((e) => e.focused);
  const target = focused.length === 1 ? focused[0] : undefined;
  const plain = mods.length === 0;
  const editorWithBreaks = !!target?.editable && !!target.multiline && VERIFIED_EDITORS.has(process) && !observation.window.dialog;

  if (normal.combo === 'ctrl+v') return 'risky';
  if (key === 'enter' && (plain || normal.combo === 'shift+enter') && editorWithBreaks) return 'safe';
  if (normal.combo === 'shift+enter') return 'risky';
  if ((key === 'enter' || key === 'space') && plain) {
    if (!target) return 'risky';
    if (!target.editable) return clickRisk(target, observation);
    return key === 'enter' ? enterInFieldRisk(target, observation, process) : 'safe';
  }
  if ((plain && SAFE_PLAIN_KEYS.has(key)) || SAFE_COMBOS.has(normal.combo)) return 'safe';
  if ((normal.combo === 'ctrl+c' || normal.combo === 'ctrl+z') && target) return 'safe';
  if (BROWSER_COMBOS.has(normal.combo) && BROWSERS.has(process) && !observation.window.dialog) return 'safe';
  if (target?.editable) {
    if (plain && (key === 'backspace' || key === 'delete')) return 'safe';
    if ((plain || normal.combo === `shift+${key}`) && /^[a-z0-9]$/.test(key)) return 'safe';
  }
  return 'risky';
}

function typeRisk(action: Extract<AgentAction, { action: 'type' }>, observation: AgentObservation, process: string): 'risky' | 'safe' {
  const targets = typeTargets(action, observation);
  const target = targets.length === 1 ? targets[0] : undefined;
  if (!target || !target.editable) return 'risky';
  if (typeof action.text !== 'string' || OTHER_CONTROLS.test(action.text)) return 'risky';
  if (LINE_BREAK_OR_TAB.test(action.text)) {
    const verified = VERIFIED_EDITORS.has(process) && !observation.window.dialog;
    return verified && target.multiline ? 'safe' : 'risky';
  }
  return 'safe';
}

const typeTargets = (action: { element?: string }, observation: AgentObservation) =>
  action.element !== undefined ? observation.elements.filter((e) => e.id === action.element) : observation.elements.filter((e) => e.focused);

export function agentActionRisk(action: AgentAction, observation: AgentObservation): 'risky' | 'blocked' | 'safe' {
  const process = processKey(observation.window.process);

  if (action.action === 'type' || action.action === 'keys') {
    // Nothing is typed into a shell or a remote computer: a keystroke there can run a command.
    if (BLOCKED_PROCESSES.has(process)) return 'blocked';
    const targets = action.action === 'type' ? typeTargets(action, observation) : observation.elements.filter((e) => e.focused);
    if (targets.some((e) => e.terminal)) return 'blocked';
    if (targets.some(isSecret)) {
      if (action.action === 'type') return 'blocked';
      const normal = normalizeCombo(action.combo);
      if ('error' in normal || !SECRET_FRIENDLY_COMBOS.has(normal.combo)) return 'blocked';
    }
  }

  if (action.risky === true) return 'risky';

  switch (action.action) {
    case 'click_at':
      return 'risky';
    case 'click': {
      const matches = observation.elements.filter((e) => e.id === action.element);
      return matches.length === 1 ? clickRisk(matches[0], observation) : 'risky';
    }
    case 'type':
      return typeRisk(action, observation, process);
    case 'keys':
      return keysRisk(action.combo, observation, process);
    default:
      return 'safe';
  }
}

// --- What the model sees ----------------------------------------------------------------------------------------------

/** Cards are hidden before cutting, so a cut cannot leave most of a number behind. */
const clean = (text: unknown, max: number) => cut(redactAgentValue(typeof text === 'string' ? text : ''), max);

export function modelObservation(observation: AgentObservation) {
  return {
    window: {
      title: clean(observation.window.title, NAME_CHARS),
      process: clean(observation.window.process, NAME_CHARS),
      ...(observation.window.dialog ? { dialog: true as const } : {}),
    },
    elements: observation.elements.map((e) => {
      const secret = isSecret(e);
      return {
        id: e.id,
        kind: clean(e.kind, NAME_CHARS),
        name: clean(e.name, NAME_CHARS),
        // A secret field's content never leaves the main process.
        ...(!secret && e.value !== undefined ? { value: clean(e.value, VALUE_CHARS) } : {}),
        ...(e.focused ? { focused: true as const } : {}),
        ...(e.editable ? { editable: true as const } : {}),
        ...(e.multiline ? { multiline: true as const } : {}),
        ...(secret ? { secret: true as const } : {}),
        ...(e.automationId ? { automationId: clean(e.automationId, NAME_CHARS) } : {}),
        ...(e.context ? { context: clean(e.context, NAME_CHARS) } : {}),
      };
    }) as {
      id: string; kind: string; name: string; value?: string; focused?: true; editable?: true; multiline?: true;
      secret?: true; automationId?: string; context?: string;
    }[],
    windows: observation.windows.map((w) => ({ id: w.id, app: clean(w.app, NAME_CHARS) })),
    ...(observation.screenshot ? { screenshot: { width: observation.screenshot.width, height: observation.screenshot.height } } : {}),
  };
}

// --- Words for the user -------------------------------------------------------------------------------------------------

const KEY_LABELS: Record<string, string> = { pageup: 'Page Up', pagedown: 'Page Down', esc: 'Esc' };
function comboLabel(combo: string): string {
  const normal = normalizeCombo(combo);
  if ('error' in normal) return cut(String(combo), 40);
  return [...normal.mods, normal.key]
    .map((k) => KEY_LABELS[k] ?? (/^f\d+$/.test(k) || k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1)))
    .join('+');
}

/** What is typed, in one line, at most 60 characters of it, line breaks and tabs shown as symbols. */
function textLabel(text: string): string {
  const shown = redactAgentValue(text).replace(/\r\n|[\r\n\u2028\u2029\u0085\u000b\u000c]/g, '↵').replace(/\t/g, '⇥');
  const head = cut(shown, LABEL_TEXT_CHARS);
  return head.length < shown.length ? `${head}…` : head;
}

/**
 * One line for the progress strip ('progress': "Clicking Leave call in Discord") or the approval card ('approval':
 * "Click Leave call in Discord"). Nothing typed into a protected field is ever repeated.
 */
export function describeAgentAction(action: AgentAction, observation: AgentObservation, form: 'progress' | 'approval' = 'progress'): string {
  const v = (progress: string, approval: string) => (form === 'approval' ? approval : progress);
  const rawApp = (observation.window.process || observation.window.title || '').trim().replace(/\.exe$/i, '');
  const app = clean(rawApp ? rawApp[0].toUpperCase() + rawApp.slice(1) : '', NAME_CHARS);
  const where = app ? ` in ${app}` : '';
  const elementName = (e: AgentElement) => clean(e.name, LABEL_TEXT_CHARS).trim() || `an unnamed ${clean(e.kind, 30) || 'element'}`;
  const byId = (id: string | undefined) => (id === undefined ? undefined : observation.elements.filter((e) => e.id === id));
  const focused = observation.elements.filter((e) => e.focused);

  switch (action.action) {
    case 'open_app':
      return `${v('Opening', 'Open')} ${clean(action.name, NAME_CHARS)}`;
    case 'switch_to': {
      const w = observation.windows.find((x) => x.id === action.window);
      return `${v('Switching to', 'Switch to')} ${w ? clean(w.app, NAME_CHARS) : 'another window'}`;
    }
    case 'click': {
      const matches = byId(action.element) ?? [];
      return `${v('Clicking', 'Click')} ${matches.length === 1 ? elementName(matches[0]) : 'an unknown element'}${where}`;
    }
    case 'click_at':
      return `${v('Clicking', 'Click')} the screen at (${Math.round(action.x)}, ${Math.round(action.y)})${where}`;
    case 'type': {
      const targets = byId(action.element) ?? focused;
      const target = targets.length === 1 ? targets[0] : undefined;
      if (targets.some(isSecret)) return `${v('Typing', 'Type')} into a protected field${where}`;
      return `${v('Typing', 'Type')} "${textLabel(action.text)}" into ${target ? elementName(target) : 'the focused field'}${where}`;
    }
    case 'keys': {
      const normal = normalizeCombo(action.combo);
      const target = focused.length === 1 ? focused[0] : undefined;
      if (focused.some(isSecret)) return `${v('Pressing', 'Press')} a key in a protected field${where}`;
      if (!('error' in normal) && normal.combo === 'ctrl+v') {
        return `${v('Pasting', 'Paste')} your clipboard into ${target ? elementName(target) : 'the focused field'}${where}`;
      }
      return `${v('Pressing', 'Press')} ${comboLabel(action.combo)}${where}`;
    }
    case 'scroll': {
      const matches = byId(action.element);
      const inside = matches?.length === 1 ? ` in ${elementName(matches[0])}` : '';
      return `${v('Scrolling', 'Scroll')} ${action.direction}${inside || where}`;
    }
    case 'wait': {
      const n = Math.round(action.seconds * 10) / 10;
      return `${v('Waiting', 'Wait')} ${n} ${n === 1 ? 'second' : 'seconds'}`;
    }
    case 'done':
      return clean(action.message, 200);
    default:
      return clean(action.question, 200);
  }
}
