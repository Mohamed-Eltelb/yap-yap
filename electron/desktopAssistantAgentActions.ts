// The safety core of agent mode: what the model may ask for, and which steps run, ask the user first, or are
// refused. Everything the model sends is untrusted, and anything this file cannot identify counts as risky.
import { CONTROLS, hasForeignLetter, hasLatinWord, hasOnlyForeignLetters, isDisguised, judgedText, PAYING_TITLE, statedWordsRisky, wordsRisky } from './desktopAssistantAgentWords';
import { REMOTE_PROCESSES, TERMINAL_PROCESSES } from './selectionCopy';

export type AgentRect = { left: number; top: number; right: number; bottom: number };

export type AgentElement = {
  id: string;
  /** Opaque here: the script builds it from everything the risk decision rests on. */
  stamp: string;
  kind: string;
  name: string;
  /** Only for a switch or checkbox: whether it is on. Its name can stay the same either way. */
  on?: boolean;
  /** A row of a menu with a closed menu of its own beside it. */
  submenu?: true;
  /** Greyed out. */
  disabled?: true;
  /** Scrolled out of view. */
  offscreen?: true;
  value?: string;
  /** There is more text than `value` holds. */
  valueCut?: true;
  /** Opaque: stands for the whole text of the focused field, so that a later change can be seen. */
  valueMark?: string;
  focused?: true;
  editable?: true;
  multiline?: true;
  /** Password or payment field. */
  secret?: true;
  /** The element, or a near ancestor, looks like a terminal. */
  terminal?: true;
  /** Has the focus, but is only the frame of the app: which part of it would get the keys is unknown. */
  frame?: true;
  /** Part of the app itself: no web page lies around it. Missing also when that could not be told. */
  ownUi?: true;
  automationId?: string;
  /** Automation id of the control right around a field of File Explorer. */
  parentId?: string;
  /** For the focused item in a list of files: how many items of it are selected. "1 this" when it is the only one. Missing when nobody knows. */
  selection?: string;
  /** Opaque: stands for which items are selected, so that a later change can be seen. There whenever `selection` is. */
  selectionMark?: string;
  /** The names of the selected items, in the order of the list. Missing when nobody knows them, or when more than AGENT_NAMED_ITEMS are selected. */
  selectedNames?: string[];
  /** Name of the nearest dialog around the element. */
  context?: string;
  bounds: AgentRect;
};

export type AgentScreenshot = { pngDataUrl: string; width: number; height: number; window: AgentRect };

/** In front of the name of a file that is out of view, in place of a stamp. It has no other mark until it is shown. */
export const UNSEEN_STAMP = 'unseen|';

export type AgentObservation = {
  /** Yap Yap's own window is in front. Nothing in it was read, so a task can only go to another app. */
  own?: true;
  /** `className` is the kind of window, the same in every language. */
  window: { hwnd: string; title: string; process: string; className?: string; dialog?: true };
  elements: AgentElement[];
  /** How many files of the folder in front are out of view and not among the elements. */
  unlisted?: number;
  windows: { id: string; hwnd: string; app: string }[];
  screenshot?: AgentScreenshot;
  /** All of the window was read, and there is no private field in it. */
  nothingPrivate?: true;
  /** A sharper picture of the part that the model asked for. */
  closer?: string;
};

/** A remark of its own on the screen, next to an element when it names one. */
export type AgentNote = { text: string; element?: string };

type Common = {
  risky?: boolean;
  /** The whole task in a few words, shown while it works. */
  goal?: string;
  /**
   * By the model's word, in English: the name of what is pressed, and what the press does there. They can only add a
   * check, and are never taken for the name of the control.
   */
  english?: string;
  effect?: string;
};
export type AgentAction = (
  | { action: 'open_app'; name: string }
  | { action: 'switch_to'; window: string }
  /** `finish`: what to tell the user once the press has visibly switched the control over. Nothing else is left to do then. */
  | { action: 'click'; element: string; finish?: string }
  | { action: 'click_at'; x: number; y: number }
  /** Moves the mouse onto something and leaves it there, without a press: a control of the list, or a point of the picture. */
  | { action: 'hover'; element?: string; x?: number; y?: number }
  /** Each stroke is made with the button held. One of a single point is a click. */
  | { action: 'draw'; strokes: [number, number][][] }
  /** Undoes all that Yap Yap drew in the window in front, and nothing older. */
  /** Takes back what was drawn: the last `lines` lines, or everything. */
  | { action: 'take_back'; lines?: number }
  /** Waits until something in the window is new, without asking the model. */
  | { action: 'wait_for_change'; seconds: number }
  /** A move in a word game: each word with Enter after it, until the place around the point looks different. */
  | { action: 'try_words'; words: string[]; x: number; y: number }
  /** `replace`: the text takes the place of all that the field holds. Otherwise it goes in at the cursor. */
  | { action: 'type'; element?: string; text: string; replace?: true }
  | { action: 'keys'; combo: string; times?: number }
  | { action: 'scroll'; element?: string; direction: 'up' | 'down' }
  /** `keep`: the zoom is what the user wants. Otherwise it was for seeing better, and is put back at the end. `times`: only from the app itself. */
  | { action: 'zoom'; direction: 'in' | 'out'; keep?: boolean; times?: number }
  | { action: 'wait'; seconds: number }
  /** Takes a sharper picture around a point of the screenshot. */
  | { action: 'look_closer'; x: number; y: number }
  /** Reads all text of the page or document in front. */
  | { action: 'read_window' }
  /** `reached`: false when what the user asked for is not there. */
  /** `about`: the one thing the message is about. It is scrolled into view. */
  | { action: 'done'; message: string; reached?: boolean; about?: string; notes?: AgentNote[] }
  /** The request is not about the screen, so the rest of Yap Yap answers it. */
  | { action: 'hand_over' }
  /** `title`: why it asks. `about`: elements to mark, which the user can choose from when there are several. */
  | { action: 'ask_user'; question: string; title?: string; about?: string[]; notes?: AgentNote[] }
) & Common;

/** No `win`: it reaches Run and Start search, which would bypass the command-approval setting. */
export const AGENT_KEYS: readonly string[] = [
  'ctrl', 'alt', 'shift', 'enter', 'esc', 'tab', 'backspace', 'delete', 'up', 'down', 'left', 'right',
  'home', 'end', 'pageup', 'pagedown', 'space',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
];

/** Notches of the wheel in one zoom: from 100 to 150 percent in a browser. */
export const AGENT_ZOOM_STEPS = 3;
const MAX_TYPE_CHARS = 4000;
const MAX_WAIT_SECONDS = 5;
const NAME_CHARS = 80;
const VALUE_CHARS = 200;
/** Of the field that has the focus the model sees all it could type itself, because it may have to write that text again. */
const FOCUSED_VALUE_CHARS = MAX_TYPE_CHARS;
const LABEL_TEXT_CHARS = 60;
const STATED_CHARS = 200;
const GOAL_CHARS = 60;
const NOTE_CHARS = 300;
/** An answer can be a few paragraphs: "what is on my screen?" */
const ANSWER_CHARS = 2_000;
/** The text of a whole window, once it is asked for. */
export const AGENT_READ_CHARS = 6_000;
const MAX_NOTES = 3;
const MAX_ABOUT = 4;
/** With more items selected than this, their names are not read. */
export const AGENT_NAMED_ITEMS = 50;

// --- Small helpers ---------------------------------------------------------------------------------------------

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  // Never leave half of an emoji behind.
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

/** The file name of a process, without folders or `.exe`; a full path must not hide a terminal. */
const baseName = (process: unknown) => (typeof process === 'string' ? process : '').trim().split(/[\\/]/).pop()!.trim().replace(/\.exe$/i, '');
const processKey = (process: unknown) => baseName(process).toLowerCase();

// Text shown to the user: one clean line. Joiners stay, because emoji and Arabic/Persian need them.
const HIDDEN_FORMATTING = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const lineText = (text: unknown) =>
  (typeof text === 'string' ? text : '').replace(CONTROLS, ' ').replace(HIDDEN_FORMATTING, '').replace(/\s+/g, ' ').trim();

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
    const name = Object.prototype.hasOwnProperty.call(KEY_ALIASES, token) ? KEY_ALIASES[token] : token;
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

// Short words must stand alone ("Pinned messages" is not a PIN, "Shipping" is not either).
const SECRET_WORDS = /\b(?:pin|otp|cvv2?|cvc2?|cvn|csc|pwd|iban|mm yy|card (?:no|num)|(?:one time|verification|authentication|auth|2fa|sms) code)\b/;
// Long words are also found inside joined ids such as `userpassword` or `cc-number`.
const SECRET_JOINED = /password|passwd|passcode|passphrase|cardnumber|cardnum|creditcard|debitcard|cardholder|nameoncard|securitycode|ccnumber|ccnum|ccexp|cardexp|expirydate|expirationdate|expirydt|mmyy|onetimecode|verificationcode|authenticationcode|authcode/;

/** Words and joined ids are both read, after the text is made plain. An automation id such as `txtPassword` is split first. */
export function isSecretAgentField(name: string, automationId?: string): boolean {
  return secretByName(name, automationId, true);
}

/** A name that mixes scripts ("Pаssword" with a Cyrillic а) counts as secret only where text can be typed. */
function secretByName(name: unknown, automationId: unknown, disguiseCounts: boolean): boolean {
  const secret = (text: unknown) => {
    const plain = judgedText(text);
    if (disguiseCounts && isDisguised(plain, true)) return true;
    const words = plain
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    return SECRET_WORDS.test(words) || SECRET_JOINED.test(words.replace(/ /g, ''));
  };
  return secret(name) || secret(automationId);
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

const isSeparator = (ch: string | undefined) => ch !== undefined && /[\s\-./\u2010-\u2015\u200b\u00ad\u2060]/.test(ch);

/** Replaces any Luhn-valid 13–19 digit number (spaces, dashes, dots, slashes and line breaks allowed between digits) with `[hidden number]`. */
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
    } else if (run.length && isSeparator(value[i])) {
      // A short gap of separators between two digits keeps the run going.
      let next = i;
      while (isSeparator(value[next])) next++;
      if (next - i <= 3 && digitValue(value[next] ?? '') >= 0) {
        group++;
        i = next - 1;
      } else flush();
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

const ACTIONS = ['open_app', 'switch_to', 'click', 'click_at', 'hover', 'draw', 'take_back', 'wait_for_change', 'try_words', 'type', 'keys', 'scroll', 'zoom', 'wait', 'look_closer', 'read_window', 'done', 'ask_user', 'hand_over'];
/** Pixels. In something taller, such as a canvas, the point itself matters. */
const NAMED_HEIGHT = 90;
/** How far off a point may be. A window has one Close button, and every banner in it has its own without a name. */
const NAMED_NEAR = 160;
const NAMED_NEAR_WINDOW = 24;
/** One word, so that this can never write a message. */
const SINGLE_WORD = /^[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}'’-]{0,38}[\p{L}\p{M}\p{N}])?$/u;
const MAX_WORDS = 8;
const MAX_WATCH_SECONDS = 30;
/** Keys that may be pressed many times in one step: they send, open and delete nothing but typed text. */
const REPEATABLE = ['ctrl+z', 'ctrl+y', 'backspace', 'tab', 'up', 'down', 'left', 'right'];
const MAX_TIMES = 100;
const MAX_STROKES = 300;
const MAX_STROKE_POINTS = 2_500;
/** What is left to do while Yap Yap's own window is in front. */
const OWN_WINDOW_ACTIONS = ['open_app', 'switch_to', 'ask_user', 'done', 'hand_over'];
const LINE_BREAK_OR_TAB = /[\r\n\u2028\u2029\u0085\u000b\u000c\t]/;
// Control characters other than tab and the line breaks above.
const OTHER_CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f]/;

type Fields = Record<string, unknown>;

/** A point of the picture as a point of the screen, where the bounds of the elements are. */
const onScreen = ({ width, height, window }: AgentScreenshot, x: number, y: number) =>
  ({ x: window.left + (x * (window.right - window.left)) / width, y: window.top + (y * (window.bottom - window.top)) / height });
const distanceTo = ({ bounds }: AgentElement, { x, y }: { x: number; y: number }) =>
  Math.hypot(Math.max(bounds.left - x, 0, x - bounds.right), Math.max(bounds.top - y, 0, y - bounds.bottom));

/** The control that a press goes to, also one at a point of the picture. */
export function agentPressTarget(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  if (action.action !== 'click_at') return agentActionPresses(action) ? pressedElement(action, observation) : undefined;
  if (!observation.screenshot) return undefined;
  const point = onScreen(observation.screenshot, action.x, action.y);
  const size = ({ bounds }: AgentElement) => (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
  return observation.elements.filter((e) => e.name.trim() && !e.editable && !isAgentWholeArea(e) && e.bounds.bottom - e.bounds.top <= NAMED_HEIGHT && distanceTo(e, point) === 0).sort((a, b) => size(a) - size(b))[0];
}

/** A name that the lists of risky words cannot judge, because it is not in Latin letters: "حذف الحساب". */
export const isForeignLabel = (element: AgentElement): boolean => !PLAIN_KINDS.has(judgedText(element.kind).toLowerCase()) && hasForeignLetter(judgedText(element.name));
export const isRiskyLabel = (text: string): boolean => wordsRisky(judgedText(text)) || statedWordsRisky(judgedText(text));

export function parseAgentAction(reply: string, observation: AgentObservation): { action: AgentAction } | { error: string } {
  try {
    return parseUnchecked(reply, observation);
  } catch {
    // The model's text must never take the loop down.
    return { error: 'The reply could not be read as an action' };
  }
}

/**
 * Whether the text, which starts with a JSON object, holds a second action: after the first object, inside it, or as a
 * second "action" in it, also when it was cut off. Models sometimes write all their steps at once.
 */
function holdsSeveralActions(text: string): boolean {
  const pieces = text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/g);
  let depth = 0;
  let actions = 0;
  for (const { 0: piece, 1: quoted, 2: colon, index } of pieces) {
    if (piece === '{') depth++;
    else if (piece === '}') {
      if (--depth === 0) return /\{|\baction\b["'\s]*:/i.test(text.slice(index));
    } else if (colon && keyName(quoted) === 'action' && ++actions > 1) return true;
  }
  return false;
}
/** A key as JSON reads it: "\u0061ction" is "action". */
function keyName(quoted: string): unknown {
  try { return JSON.parse(quoted); } catch { return undefined; }
}

function parseUnchecked(reply: string, observation: AgentObservation): { action: AgentAction } | { error: string } {
  if (typeof reply !== 'string') return { error: 'The reply is not text' };
  const start = reply.indexOf('{');
  if (start >= 0 && holdsSeveralActions(reply.slice(start))) {
    return { error: 'The reply holds more than one action. Send only the next one; you see the window again after it' };
  }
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
  if (observation?.own && !OWN_WINDOW_ACTIONS.includes(name)) return { error: `No app is in front, so only ${OWN_WINDOW_ACTIONS.join(', ')} are possible now` };

  const risky = field('risky');
  if (risky !== undefined && typeof risky !== 'boolean') return { error: '"risky" must be true or false' };
  const goal = field('goal');
  // One that cannot be judged is left out, and a press without one gets a card.
  const stated = (key: string) => {
    const said = field(key);
    return typeof said === 'string' && said.length <= STATED_CHARS ? said.trim() : '';
  };
  const english = stated('english');
  const effect = stated('effect');
  const common: Common = {
    ...(risky !== undefined ? { risky } : {}), ...(lineText(goal) ? { goal: cut(lineText(goal), GOAL_CHARS) } : {}), ...(english ? { english } : {}),
    ...(effect ? { effect } : {}),
  };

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

  // What is only drawn on the screen is left out when it makes no sense: the question or the answer still counts.
  const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const shownElement = (id: unknown) => (typeof id === 'string' && elements.filter((e) => e.id === id).length === 1 ? id : undefined);
  const notes = (): { notes?: AgentNote[] } => {
    const found = listed(field('notes')).slice(0, MAX_NOTES).flatMap((note): AgentNote[] => {
      const { text: words, element } = (note && typeof note === 'object' ? note : {}) as Fields;
      const line = cut(lineText(words), NOTE_CHARS);
      const at = shownElement(element);
      return line ? [{ text: line, ...(at ? { element: at } : {}) }] : [];
    });
    return found.length ? { notes: found } : {};
  };

  /** A point of the picture. */
  const pointed = (action: 'click_at' | 'look_closer' | 'hover'): { action: AgentAction } | { error: string } => {
    const [x, y, shot] = [field('x'), field('y'), observation?.screenshot];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return { error: `${action} needs numbers "x" and "y"` };
    if (!shot) return { error: `${action} needs a screenshot, and there is none this step` };
    if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) return { error: `${action} (${x}, ${y}) is outside the screenshot (${shot.width} x ${shot.height})` };
    // Models see what they want and still miss it by several rows. When its name is in the list, that is exact.
    const wanted = lineText(common.english).toLowerCase();
    const named = action === 'look_closer' || !wanted ? [] : observation.elements.filter((e) => lineText(e.name).toLowerCase() === wanted && e.bounds.bottom - e.bounds.top <= NAMED_HEIGHT && e.bounds.right > e.bounds.left);
    const near = /^(?:close|minimi[sz]e|maximi[sz]e|restore)$/.test(wanted) ? NAMED_NEAR_WINDOW : NAMED_NEAR;
    if (named.length === 1 && distanceTo(named[0], onScreen(shot, x, y)) <= near) return { action: { action: action === 'hover' ? 'hover' : 'click', element: named[0].id, ...common } };
    return { action: { action, x, y, ...common } };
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
      const finish = lineText(field('finish'));
      return 'error' in target ? target : { action: { action: 'click', element: target.id, ...(finish ? { finish } : {}), ...common } };
    }
    case 'hover':
      if (field('element') !== undefined) {
        const target = knownElement(field('element'), 'hover');
        return 'error' in target ? target : { action: { action: 'hover', element: target.id, ...common } };
      }
      return pointed('hover');
    case 'look_closer':
    case 'click_at':
      return pointed(name);
    case 'take_back': {
      const lines = field('lines');
      return { action: { action: name, ...(typeof lines === 'number' && lines >= 1 ? { lines: Math.floor(lines) } : {}), ...common } };
    }
    case 'wait_for_change':
    case 'try_words': {
      const [x, y, shot] = [field('x'), field('y'), observation?.screenshot];
      if (!shot) return { error: `${name} needs a screenshot, and there is none this step` };
      if (name === 'wait_for_change') {
        const seconds = field('seconds');
        return { action: { action: name, seconds: typeof seconds === 'number' && seconds > 0 ? Math.min(MAX_WATCH_SECONDS, seconds) : MAX_WATCH_SECONDS, ...common } };
      }
      if (typeof x !== 'number' || typeof y !== 'number' || !(x >= 0 && y >= 0 && x < shot.width && y < shot.height)) return { error: `${name} needs "x" and "y" inside the window` };
      if (['explorer', ''].includes(processKey(observation.window.process))) return { error: 'try_words works only in a game' };
      const words = [...new Set(listed(field('words')).map((word) => (typeof word === 'string' ? word.trim() : '')))];
      if (!words.length || !words.every((word) => SINGLE_WORD.test(word))) return { error: 'try_words takes only single words' };
      // A model often offers words without the letters, and each one costs a second of the turn.
      const letters = field('letters');
      const held = typeof letters === 'string' ? letters.replace(/[^\p{L}\p{M}\p{N}]/gu, '').toLowerCase() : '';
      const fitting = words.filter((word) => word.toLowerCase().includes(held));
      if (!fitting.length) return { error: `none of these words has "${held}" in it: ${words.slice(0, MAX_WORDS).join(', ')}` };
      return { action: { action: name, words: fitting.slice(0, MAX_WORDS), x, y, ...common } };
    }
    case 'draw': {
      const shot = observation?.screenshot;
      if (!shot) return { error: 'draw needs a screenshot, and there is none this step' };
      // Dragging there moves files.
      if (['explorer', ''].includes(processKey(observation.window.process))) return { error: 'draw works only in an app with a canvas, and not in this window' };
      const strokes = field('strokes');
      if (!Array.isArray(strokes) || !strokes.length) return { error: 'draw needs shapes that make sense: each with its type and enough points, and boards with four corners, rows and columns. For a whole picture, the point has to be on an empty part of the canvas, and the pencil and the colors have to be on the list: when they are hidden, show the toolbar first' };
      const inside = (point: unknown): point is [number, number] => Array.isArray(point) && point.length === 2 && point.every((n) => typeof n === 'number' && Number.isFinite(n))
        && point[0] >= 0 && point[1] >= 0 && point[0] < shot.width && point[1] < shot.height;
      if (!strokes.every((stroke) => Array.isArray(stroke) && stroke.length > 0 && stroke.every(inside))) return { error: 'draw has points outside the window' };
      if (strokes.length > MAX_STROKES || strokes.flat().length > MAX_STROKE_POINTS) return { error: 'draw has too many shapes for one step; draw it in parts' };
      return { action: { action: 'draw', strokes, ...common } };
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
      const replace = field('replace');
      const found = typeTargets({ element }, observation);
      const held = found.length === 1 && !isSecret(found[0]) ? seenText(found[0]) : undefined;
      if (held && lineText(held.text)) {
        if (typeof replace !== 'boolean') return { error: 'the field holds text already, so type needs "replace": true when your text takes the place of all of it, false when it is added at the cursor' };
        // What the model has not seen it cannot write again, so replacing would lose it.
        if (replace && !held.whole) {
          return { error: found[0].focused ? 'the field holds more than you were shown, so replacing all of it would lose text. Click or select the part that has to change, and type with "replace" false. Only when the user wants all of it gone, press ctrl+a first and then type with "replace" false'
            : 'you were shown only a part of that text. Click into the field first, look at all of its text, and then replace it' };
        }
      }
      return { action: { action: 'type', ...(element ? { element } : {}), text: value, ...(replace === true ? { replace } : {}), ...common } };
    }
    case 'keys': {
      const normal = normalizeCombo(field('combo'));
      if ('error' in normal) return normal;
      const given = field('times');
      const times = typeof given === 'number' && REPEATABLE.includes(normal.combo) ? Math.min(MAX_TIMES, Math.floor(given)) : 1;
      return { action: { action: 'keys', combo: normal.combo, ...(times > 1 ? { times } : {}), ...common } };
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
    case 'zoom': {
      const direction = field('direction');
      if (direction !== 'in' && direction !== 'out') return { error: 'zoom "direction" must be "in" or "out"' };
      return { action: { action: 'zoom', direction, ...(field('keep') === true ? { keep: true } : {}), ...common } };
    }
    case 'wait': {
      const seconds = field('seconds');
      if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return { error: 'wait needs a number of "seconds"' };
      return { action: { action: 'wait', seconds: Math.min(MAX_WAIT_SECONDS, Math.max(0, seconds)), ...common } };
    }
    case 'read_window':
      return { action: { action: 'read_window', ...common } };
    case 'hand_over':
      return { action: { action: 'hand_over', ...common } };
    case 'done': {
      const message = text('message', 'done', ANSWER_CHARS);
      const about = shownElement(field('about'));
      return 'error' in message ? message : { action: { action: 'done', message: message.value.replace(/\*\*([^*\n]+)\*\*/g, '$1'), ...(about ? { about } : {}), ...(typeof field('reached') === 'boolean' ? { reached: field('reached') as boolean } : {}), ...notes(), ...common } };
    }
    default: {
      const question = text('question', 'ask_user', 500);
      if ('error' in question) return question;
      const title = cut(lineText(field('title')), NAME_CHARS);
      const about = [...new Set(listed(field('about')).flatMap((id) => shownElement(id) ?? []))].slice(0, MAX_ABOUT);
      return { action: { action: 'ask_user', question: question.value, ...(title ? { title } : {}), ...(about.length ? { about } : {}), ...notes(), ...common } };
    }
  }
}


// --- Risk ---------------------------------------------------------------------------------------------------------------

// Shells and remote computers: a keystroke there can run a command. The lists in selectionCopy are the base; these
// are the ones seen in the wild beyond them.
const BLOCKED_PROCESSES = new Set([
  ...TERMINAL_PROCESSES, ...REMOTE_PROCESSES, 'putty', 'wsl', 'bash', 'plink', 'powershell_ise',
  'conemu', 'conemu64', 'conemuc', 'conemuc64', 'cmder', 'mobaxterm', 'termius', 'securecrt', 'xshell', 'kitty', 'tabby',
  'warp', 'hyper', 'rio', 'ghostty', 'msrdcw', 'vmware-view', 'vmware-vmx', 'wfica32', 'cdviewer', 'tvnviewer',
]);
export const AGENT_BROWSERS: readonly string[] = ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'comet', 'arc'];
const BROWSERS = new Set(AGENT_BROWSERS);
const VERIFIED_EDITORS = new Set(['notepad', 'notepad++', 'wordpad', 'winword']);
// Programs whose search box starts things: Enter there launches a program or runs a command.
export const LAUNCHERS = new Set([
  'searchhost', 'startmenuexperiencehost', 'searchapp', 'searchui', 'shellexperiencehost', 'flow.launcher',
  'powertoys.powerlauncher', 'powertoys.cmdpal.ui', 'raycast', 'everything', 'listary', 'keypirinha',
]);

// Kinds whose own name says what a click does. A link is not one: shops use links as buttons. Anything else presses something, or could: old apps show buttons as panes.
const NAMED_KINDS = new Set([
  'listitem', 'tabitem', 'treeitem', 'dataitem', 'headeritem', 'checkbox', 'radiobutton', 'combobox', 'edit', 'slider', 'spinner',
]);

// Kinds whose Arabic, Chinese or other non-Latin names are judged by the same words: choosing a chat or a tab is not an act.
const PLAIN_KINDS = new Set(['listitem', 'treeitem', 'tabitem']);

/** Kinds that are part of a window with files and not one of the files. */
const CONTROL_KINDS = new Set(['button', 'splitbutton', 'radiobutton', 'checkbox', 'menuitem', 'tabitem', 'treeitem', 'hyperlink', 'headeritem', 'edit', 'combobox', 'slider', 'spinner']);

const WHOLE_AREAS = new Set(['document', 'window', 'pane', 'group']);
/** Holds other controls, so its name does not say which of them would get a key. */
export const isAgentWholeArea = (element: AgentElement) => WHOLE_AREAS.has(element.kind.toLowerCase());
const SAFE_PLAIN_KEYS = new Set(['tab', 'esc', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown']);
const SAFE_COMBOS = new Set(['shift+tab', 'shift+f10', 'ctrl+a', 'ctrl+f', 'ctrl+tab', 'ctrl+shift+tab']);
const BROWSER_COMBOS = new Set(['ctrl+w', 'ctrl+t', 'ctrl+l', 'alt+left', 'alt+right']);
const SECRET_FRIENDLY_COMBOS = new Set(['tab', 'shift+tab', 'esc']);

/** The address bar of file dialogs, Control Panel and the File Explorer of Windows 10. It is only there while it has the focus. */
const OLD_ADDRESS = '41477';
/** The address bar of File Explorer in Windows 11, and its search box. */
export const EXPLORER_FIELD = 'TextBox';
/** What lies around the search box, in every language. Around the address bar it is "PART_AutoSuggestBox". */
export const EXPLORER_SEARCH = 'FileExplorerSearchBox';
/** Of the letters, digits, Space and Enter, with or without modifiers, the only ones that neither write nor run anything in a field. */
export const WRITES_NOTHING: readonly string[] = ['ctrl+a', 'ctrl+c', 'ctrl+f', 'ctrl+z'];
/** The box in "Run", in every language. */
const RUN_BOX = '12298';
/** A cell in a list of files ("Name", "Type"), which belongs to the row of one file. */
const FILE_CELL = /^System\./;
/** The name of a file or folder in Explorer, or its whole row. The head of that column has the same id, but is a button. */
export const isFileName = ({ kind, automationId = '' }: AgentElement, observation: AgentObservation): boolean =>
  processKey(observation.window.process) === 'explorer' && !observation.window.dialog && showsFiles(observation, 'explorer')
  && (kind === 'Edit' ? automationId === 'System.ItemNameDisplay' : ['ListItem', 'DataItem'].includes(kind));
/** The file that a step gives a new name. Without "replace", what is typed on a file only looks for one. */
export function renamedFile(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  if (action.action !== 'type' || !action.replace) return undefined;
  const found = typeTargets(action, observation);
  return found.length === 1 && isFileName(found[0], observation) ? found[0] : undefined;
}
/** Whether Enter only finishes the new name that was just typed: the field in which Explorer renames is called what it holds. */
export function savesName(action: AgentAction, observation: AgentObservation, wrote: string | undefined): boolean {
  if (action.action !== 'keys' || action.combo.trim().toLowerCase() !== 'enter' || !wrote?.trim() || observation.window.dialog || processKey(observation.window.process) !== 'explorer') return false;
  const [field, ...more] = observation.elements.filter((e) => e.focused);
  return !!field && !more.length && field.kind === 'Edit' && !!field.editable && !field.automationId && !!field.value && field.name === field.value && field.value.startsWith(wrote.trim());
}
/** What only a dialog with a list of files has: that list, the folders beside it, its search box, its address bar and the file name. */
const FILE_PARTS = new Set(['listview', 'ProperTreeHost', 'SearchEditBox', OLD_ADDRESS, '1148']);
/** Where Windows shows the open windows: Task View and Alt+Tab, in Windows 11 and 10. Their titles are translated. */
const WINDOW_SWITCHERS = new Set(['XamlExplorerHostIslandWindow', 'MultitaskingViewFrame']);
export const AGENT_ENTER_REFUSED = 'This runs whatever is typed in it, so I never type, paste or press Enter there. To open a folder, click it in File Explorer, for example in the list on the left. To open an app, use open_app.';

/**
 * File Explorer, the desktop and Control Panel, and the dialogs that open or save a file. In explorer.exe every window is
 * one unless it is known to be another: the list of elements may be too short to show any sign of files.
 */
function showsFiles({ elements, window }: AgentObservation, process: string): boolean {
  if (process === 'explorer') return !WINDOW_SWITCHERS.has(window.className ?? '');
  return window.dialog === true && elements.some(({ automationId = '' }) => FILE_PARTS.has(automationId) || FILE_CELL.test(automationId));
}
const isRunBox = ({ elements, window }: AgentObservation, process: string) =>
  window.dialog === true && ['explorer', 'taskmgr'].includes(process) && elements.some((e) => e.automationId === RUN_BOX);

/**
 * Whether this field of File Explorer is its search box. What lies around it says so. Where that is not known, the English
 * name does. The title of the window never counts: after a search it holds whatever was searched for.
 */
const searchesFolder = ({ parentId, name }: AgentElement) => (parentId ? parentId === EXPLORER_SEARCH : /^search\b/i.test(judgedText(name)));

/** A field that runs or opens what is typed in it. Nothing is ever typed there, not even the path of a folder. */
function runsWhatIsTyped(element: AgentElement, observation: AgentObservation, process: string): boolean {
  const kind = judgedText(element.kind).toLowerCase();
  if (!element.editable && kind !== 'combobox') return false;
  if (element.automationId === OLD_ADDRESS || LAUNCHERS.has(process) || isRunBox(observation, process)) return true;
  // "Run new task" in Task Manager.
  if (process === 'taskmgr') return observation.window.dialog === true;
  // The address bar is in a pane without a name until it gets the focus.
  const explorer = process === 'explorer' && !observation.window.dialog;
  if (kind === 'pane' && !element.name) return explorer || showsFiles(observation, process);
  return explorer && element.automationId === EXPLORER_FIELD && !searchesFolder(element);
}

const isStart = (process: string) => LAUNCHERS.has(process) && process !== 'shellexperiencehost';

/** What was searched for in Start, for the card: "Open" alone does not say what it opens. */
function searchedFor(action: AgentAction, observation: AgentObservation): string {
  if (!isStart(processKey(observation.window.process)) || !agentActionPresses(action)) return '';
  return observation.elements.map((e) => (e.editable && !isSecret(e) ? e.value ?? '' : '')).find((text) => text.trim()) ?? '';
}

// --- Files ------------------------------------------------------------------------------------------------------------------

// In a browser, names such as "Node.js" and "example.com" are everywhere.
const DOWNLOADED_PROGRAM = /\.(?:exe|scr|pif|bat|cmd|ps1|vbs|vbe|jse|wsf|wsh|hta|msi|msp|msix|msixbundle|appx|appxbundle|appinstaller|appref-ms|reg|lnk|msc|cpl|jar|pyw?|settingcontent-ms)(?![\w-]|\.\w)/i;
/** Files that only show or play something. None of them can hold a script, a macro or a link to a program. */
const DOCUMENT = /\.(txt|log|md|csv|pdf|docx|xlsx|pptx|jpe?g|png|gif|bmp|webp|heic|tiff?|mp3|m4a|wav|flac|ogg|mp4|m4v|mov|mkv|avi|webm)$/i;
/** What Windows and Office call these files when the type does not name the ending, as in "PDF File". */
const DOCUMENT_TYPES: Record<string, readonly string[]> = {
  txt: ['text document'], log: ['text document'], md: ['markdown source file'], csv: ['microsoft excel comma separated values file'], pdf: ['adobe acrobat document'], bmp: ['bitmap image'],
  docx: ['microsoft word document'], xlsx: ['microsoft excel worksheet'], pptx: ['microsoft powerpoint presentation'],
};
/** Two spellings of one ending. */
const SAME_ENDING: Record<string, string> = { jpg: 'jpe?g', jpeg: 'jpe?g', tif: 'tiff?', tiff: 'tiff?' };
/** A type can name an ending and still start something: "Shortcut to PDF Document". */
const PROGRAM_TYPE = /shortcut|application|program|script|batch|command|install|package|registration|macro|executable/i;
/** Whole names only: "Virtual Hard Disk" is a file. */
const FOLDER_TYPE = /^(?:file folder|system folder|compressed \(zipped\) folder|local disk|removable disk|(?:usb|network|cd|dvd|dvd rw) drive)$/i;
/** "Windows (C:)". No file can have this colon in its name, but others that look like it, so this is for the name as it is. */
const DRIVE = /\([a-z]:\)$/i;

/** Whether the place that gets clicked lies on the other one. */
function liesOn({ bounds: a }: AgentElement, { bounds: b }: AgentElement): boolean {
  const x = (a.left + a.right) / 2;
  const y = (a.top + a.bottom) / 2;
  return x >= b.left && x < b.right && y >= b.top && y < b.bottom;
}

/** Whether this type is known to belong to this ending. The ending has to stand alone: "Security Certificate" holds "tif". */
function typeFits(ending: string, type: string): boolean {
  if (DOCUMENT_TYPES[ending]?.includes(type.toLowerCase())) return true;
  return new RegExp(`(?<![a-z0-9])${SAME_ENDING[ending] ?? ending}(?![a-z0-9])`, 'i').test(type) && !PROGRAM_TYPE.test(type);
}

/**
 * A folder, a drive or an ordinary document. Windows hides the ending of a shortcut always and of other files by default,
 * so a name proves nothing without a type that fits it.
 */
function opensHarmlessly(item: AgentElement, elements: AgentElement[]): boolean {
  const name = judgedText(item.name);
  const ending = DOWNLOADED_PROGRAM.test(name.replace(DOCUMENT, '')) ? undefined : DOCUMENT.exec(name)?.[1].toLowerCase();
  const own = elements.filter((e) => e.automationId === 'System.ItemTypeText' && liesOn(e, item));
  if (DRIVE.test(item.name) && !own.length) return true;
  // Items can overlap, so the type may lie on no other one either.
  const shared = own.length === 1 && elements.some((e) => e !== item && ['ListItem', 'DataItem'].includes(e.kind) && !e.context && liesOn(own[0], e));
  const type = own.length === 1 && !shared ? judgedText(own[0].value) : '';
  if (FOLDER_TYPE.test(type)) return true;
  return ending !== undefined && typeFits(ending, type);
}

/** "(F5)" or "(Alt + Up Arrow)". */
const SHORTCUT = /\((?:f\d{1,2}|[^()+]+\+[^()]+)\)$/i;

/**
 * The button beside an address bar, which runs the text in it and names it: `Go to "cmd"`, in any word order. Buttons that
 * only go to a folder say their shortcut after its name: `Up to "Ana" (Alt + Up Arrow)`. It counts only when it is not the
 * end of what was typed.
 */
function runsAddress(name: string, observation: AgentObservation, process: string): boolean {
  const shortcut = SHORTCUT.test(name);
  if (/["“”„«»「」『』]/.test(name) && !shortcut) return true;
  const plain = name.toLowerCase();
  return observation.elements.some((e) => {
    const typed = runsWhatIsTyped(e, observation, process) ? judgedText(e.value).toLowerCase() : '';
    return typed !== '' && (shortcut ? plain.endsWith(typed) : plain.includes(typed));
  });
}

/** Whether a press on this could start a program. In a window with files, everything that is not known to be harmless could. */
function mayStartProgram(element: AgentElement, observation: AgentObservation, process: string): boolean {
  const { window, elements } = observation;
  const kind = judgedText(element.kind).toLowerCase();
  const name = judgedText(element.name);
  if (BROWSERS.has(process) && !window.dialog) {
    if (['tabitem', 'edit', 'combobox'].includes(kind)) return false;
    if (element.ownUi || /^downloads\b/i.test(judgedText(window.title))) return DOWNLOADED_PROGRAM.test(name) || DOWNLOADED_PROGRAM.test(judgedText(element.context));
    return !/\s/.test(name) && DOWNLOADED_PROGRAM.test(name);
  }
  // An earlier command, which would go into the field.
  if (isRunBox(observation, process)) return !CONTROL_KINDS.has(kind);
  const files = showsFiles(observation, process);
  if (!files && (window.dialog || process !== 'explorer')) return window.dialog === true && DOWNLOADED_PROGRAM.test(name);
  const cell = kind === 'edit' && FILE_CELL.test(element.automationId ?? '');
  // The button that ends a dialog calls itself a pane. Files have numbers too: the second one is also "1".
  if ((CONTROL_KINDS.has(kind) && !cell) || (window.dialog && kind === 'pane' && element.automationId === '1')) {
    if (kind === 'button' && runsAddress(name, observation, process)) return true;
    // "Open" opens what is selected.
    return (!window.dialog && /^open\b/i.test(name)) || (['treeitem', 'hyperlink', 'button', 'menuitem'].includes(kind) && DOWNLOADED_PROGRAM.test(name));
  }
  // The suggestions under an address bar run what they say.
  if (element.context) return true;
  // Another window of explorer.exe, such as Task View, where an item is an open window.
  if (!files) return DOWNLOADED_PROGRAM.test(name);
  // What lies on an item opens that item.
  const under = ['listitem', 'dataitem'].includes(kind) ? [element] : elements.filter((e) => ['ListItem', 'DataItem'].includes(e.kind) && !e.context && liesOn(element, e));
  return under.length > 1 || (cell && !under.length) || !opensHarmlessly(under[0] ?? element, elements);
}

/** Windows opens everything that is selected in a list of files, whichever item has the focus. */
const opensSelection = (focused: AgentElement, observation: AgentObservation, process: string) =>
  showsFiles(observation, process) && (!CONTROL_KINDS.has(judgedText(focused.kind).toLowerCase()) || FILE_CELL.test(focused.automationId ?? ''));

/** The one thing with the focus, when the key acts on what is selected around it: opens it, deletes it or cuts it. */
export function agentSelectedItem(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  if (action.action !== 'keys') return undefined;
  const normal = normalizeCombo(action.combo);
  const target = pressedElement(action, observation);
  if ('error' in normal || !target || (!['enter', 'space', 'delete'].includes(normal.key) && normal.combo !== 'ctrl+x')) return undefined;
  const listed = target.selection !== undefined && ['listitem', 'dataitem'].includes(judgedText(target.kind).toLowerCase());
  return listed || opensSelection(target, observation, processKey(observation.window.process)) ? target : undefined;
}

/** The one thing with the focus, when Enter would act on its text. */
export function agentEnterField(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  if (action.action !== 'keys') return undefined;
  const normal = normalizeCombo(action.combo);
  const target = pressedElement(action, observation);
  if ('error' in normal || normal.key !== 'enter' || !target || isSecret(target)) return undefined;
  return target.editable || target.value !== undefined || target.valueMark !== undefined ? target : undefined;
}

/** Whether the step types into a field that runs it, or runs what is there. That would go around the user's setting for commands, so not even a card allows it. */
function wouldRunTyped(action: AgentAction, observation: AgentObservation, process: string): boolean {
  if (action.action === 'type') return isStart(process) || typeTargets(action, observation).some((e) => runsWhatIsTyped(e, observation, process));
  const target = pressedElement(action, observation);
  const inRunBox = isRunBox(observation, process);
  if (inRunBox && agentActionPresses(action) && target?.automationId === '1') return true;
  const normal = action.action === 'keys' ? normalizeCombo(action.combo) : undefined;
  if (!normal || 'error' in normal) return false;
  const enter = normal.key === 'enter';
  // Also with modifiers: AltGr writes letters, and Ctrl+M is Enter in some fields.
  if (!/^(?:enter|space|[a-z0-9])$/.test(normal.key) || WRITES_NOTHING.includes(normal.combo)) return false;
  const focused = observation.elements.filter((e) => e.focused);
  if (!focused.length) return isStart(process);
  // In the Run box, Enter presses OK from everywhere but another button.
  return focused.some((e) => runsWhatIsTyped(e, observation, process)) || (enter && inRunBox && target?.kind !== 'Button');
}

/** A control's name, already through judgedText. Going forward in a browser or in folders is the one harmless "Forward". */
const isBrowserForward = (plain: string, process: string) => /^forward \(alt ?\+ ?right arrow\)$/i.test(plain) || ((BROWSERS.has(process) || process === 'explorer') && plain.toLowerCase() === 'forward');
const nameRisky = (plain: string, process: string) => wordsRisky(plain) && !isBrowserForward(plain, process);

/** The model says that the press only gets something out of the way. Its name was looked at before this. */
const CLEARS_AWAY = /^(?:close|dismiss|hide|skip|postpone|decline)s? (?:the |this |a |an )?(?:(?!and\b|then\b|without\b|sav|delet|discard|los[et])[\w-]+ ){0,4}(?:pop-?up|prompt|notice|notification|tip|tooltip|banner|offer|tour|newsletter|survey|dialog|message|reminder|suggestion)\.?$/i;
/**
 * Whether what the model says about a press asks for a card. The risky words are English, and the screen may not be, so
 * the model must say in English what it presses and what that does there: an "OK" can delete or pay. Its word is never
 * enough to leave a card out.
 */
function statedRisk(action: AgentAction, pressed: AgentElement | undefined, process: string): boolean {
  if (action.risky !== false) return true;
  const english = judgedText(action.english);
  const effect = judgedText(action.effect);
  // A key named "7" has no other name in English.
  const name = judgedText(pressed?.name);
  const wordless = Boolean(name) && !/\p{L}/u.test(name);
  if (!english || !(hasLatinWord(english) || (wordless && !hasForeignLetter(english))) || !hasLatinWord(effect)) return true;
  if (!isBrowserForward(english, process) && statedWordsRisky(english)) return true;
  // "Dismiss the sign-in prompt" signs nobody in.
  return /\bunsaved|without saving|\bdiscard/i.test(`${english} ${effect}`) || (!CLEARS_AWAY.test(effect) && statedWordsRisky(effect));
}

const isSecret = (e: AgentElement) => e.secret === true || secretByName(e.name, e.automationId, e.editable === true);

/** Why a click on this element needs a card. `why` is the text around it, when only that makes it so. */
function clickConcern(element: AgentElement, observation: AgentObservation, process: string): { reasons: AgentRiskReason[]; why?: string } {
  const name = judgedText(element.name);
  const kind = judgedText(element.kind).toLowerCase();
  const unreadable = (text: string) => !PLAIN_KINDS.has(kind) && hasOnlyForeignLetters(text);
  const own: AgentRiskReason[] = [];
  if (!name || unreadable(name)) own.push('unknown');
  if (nameRisky(name, process)) own.push('word');
  if (mayStartProgram(element, observation, process)) own.push('program');

  const around: { reason: AgentRiskReason; text: string }[] = [];
  // "Cancel" closes a question about deleting. Only in one about cancelling can it be the answer that does it.
  const closes = kind === 'button' && /^cancel$/i.test(name);
  // These only put off what is offered, whatever that is: "Sign in to sync your data", "Update now?"
  const putsOff = kind === 'button' && /^(?:skip|not now|no,? thanks|no,? thank you|maybe later|later|remind me later|dismiss)$/i.test(name);
  for (const text of [element.context, observation.window.dialog ? observation.window.title : undefined]) {
    const plain = judgedText(text);
    if (!plain || putsOff || (closes && !/\bcancel/i.test(plain))) continue;
    if (wordsRisky(plain)) around.push({ reason: 'word', text: plain });
    else if (unreadable(plain)) around.push({ reason: 'unknown', text: plain });
  }
  const title = judgedText(observation.window.title);
  if (PAYING_TITLE.test(title) && !NAMED_KINDS.has(kind)) around.push({ reason: 'word', text: title });
  return { reasons: [...own, ...around.map(({ reason }) => reason)], ...(!own.length && around.length ? { why: around[0].text } : {}) };
}

// Where Enter can be harmless: the browser's own address bar, depending on what is in it, and search boxes that only search.
const ADDRESS_BAR = /^(?:address and search bar|address bar|url|search or enter (?:web )?address|search with .{1,40} or enter address)$/;
const NOT_A_SEARCH = /\b(?:message|chat|e-?mail|mail|comment|reply|post|command|run|shipping|billing|address|prompt|compose|note|task|ask)\b/;

// Words that search engines read before a colon. Any other one is taken for a scheme, which can start a script or a program.
const SEARCH_PREFIX = /^(?:site|define|intitle|inurl|intext|filetype|related):/i;
const HOST = String.raw`(?:localhost|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)(?::\d{1,5})?`;
/** A host and a path, and nothing that tells the page to do something: no user name, query or fragment. */
const SIMPLE_ADDRESS = new RegExp(String.raw`^(?:https?://)?${HOST}(?:/[^\s?#@\\]*)?$`, 'iu');
const STARTS_LIKE_ADDRESS = new RegExp(String.raw`^${HOST}(?:[/?#]|$)`, 'iu');

/** Whether the text in an address bar only searches or opens a plain page. */
function isPlainAddress(element: AgentElement): boolean {
  if (element.value === undefined || element.valueCut) return false;
  const text = element.value.trim();
  if (/[\p{Cc}\\]/u.test(text) || /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(text.replace(/[\u200c\u200d]/g, ''))) return false;
  if (SIMPLE_ADDRESS.test(text)) return true;
  // From here on it is either a search or something to ask about.
  // A name without a dot can be a computer in the office: "intranet/delete?id=4".
  if (STARTS_LIKE_ADDRESS.test(text) || text.startsWith('/') || /^[^\s/]+\/\S*[?#]\S*$/.test(text)) return false;
  // Other hosts that a browser may still open: "my_app.example.com?delete=1", "[::1]?x=1".
  if (/[?#]/.test(text) && /[.:[\u3002\uff0e\uff61]/.test(text.split(/\s/)[0])) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !SEARCH_PREFIX.test(text)) return false;
  // "ana@example.com" opens example.com.
  return /\s/.test(text) || !text.includes('@');
}

function enterInFieldRisk(element: AgentElement, observation: AgentObservation, process: string): AgentRiskReason[] {
  const name = judgedText(element.name);
  const context = judgedText(element.context);
  const asks = (): AgentRiskReason[] => ['send', ...clickConcern(element, observation, process).reasons];
  if (observation.window.dialog || element.multiline || wordsRisky(name) || (context && wordsRisky(context))) return asks();
  const lower = name.toLowerCase();
  if (BROWSERS.has(process) && (ADDRESS_BAR.test(lower) || judgedText(element.automationId).toLowerCase() === 'urlbar-input')) {
    return element.ownUi && isPlainAddress(element) ? [] : asks();
  }
  if (/\b(?:search|find)\b/.test(lower) && !NOT_A_SEARCH.test(lower) && !LAUNCHERS.has(process)) return [];
  return asks();
}

function keysRisk(combo: string, observation: AgentObservation, process: string): AgentRiskReason[] {
  const normal = normalizeCombo(combo);
  if ('error' in normal) return ['unknown'];
  const { mods, key } = normal;
  const focused = observation.elements.filter((e) => e.focused);
  const target = focused.length === 1 ? focused[0] : undefined;
  const plain = mods.length === 0;
  const editorWithBreaks = !!target?.editable && !!target.multiline && VERIFIED_EDITORS.has(process) && !observation.window.dialog;

  if (isPaste(normal.combo)) return target?.editable ? ['paste'] : ['paste', 'unknown'];
  if (key === 'enter' && (plain || normal.combo === 'shift+enter') && editorWithBreaks) return [];
  if (key === 'enter' || key === 'space') {
    // The key goes to whatever a whole area decides, which its name does not say.
    const pressed: AgentRiskReason[] = !target ? ['unknown']
      : [...(!target.editable && isAgentWholeArea(target) ? ['unknown' as const] : []), ...clickConcern(target, observation, process).reasons];
    const several = !!target && target.selection !== '1 this' && opensSelection(target, observation, process);
    if (several && !pressed.includes('program')) pressed.push('program');
    if (!plain) return [key === 'enter' ? 'send' : 'shortcut', ...pressed];
    if (!target?.editable || (key === 'space' && FILE_CELL.test(target.automationId ?? ''))) return pressed;
    const field = key === 'enter' ? enterInFieldRisk(target, observation, process) : [];
    return several ? [...field, ...pressed] : field;
  }
  if ((plain && SAFE_PLAIN_KEYS.has(key)) || SAFE_COMBOS.has(normal.combo)) return [];
  if ((normal.combo === 'ctrl+c' || normal.combo === 'ctrl+z') && target) return [];
  if (BROWSER_COMBOS.has(normal.combo) && BROWSERS.has(process) && !observation.window.dialog) return [];
  if (target?.editable) {
    // On the name of a file, Delete is about the file.
    if (plain && (key === 'backspace' || (key === 'delete' && !FILE_CELL.test(target.automationId ?? '')))) return [];
    if ((plain || normal.combo === `shift+${key}`) && /^[a-z0-9]$/.test(key)) return [];
  }
  return ['shortcut'];
}

/** The text of a field as the model gets it, and whether that is all of it. */
export function seenText(element: AgentElement): { text: string; whole: boolean } | undefined {
  if (element.value === undefined) return undefined;
  const plain = redactAgentValue(element.value);
  const max = element.focused && element.editable ? FOCUSED_VALUE_CHARS : VALUE_CHARS;
  return { text: cut(plain, max), whole: !element.valueCut && plain === element.value && plain.length <= max };
}

function typeRisk(action: Extract<AgentAction, { action: 'type' }>, observation: AgentObservation, process: string): AgentRiskReason[] {
  const targets = typeTargets(action, observation);
  const target = targets.length === 1 ? targets[0] : undefined;
  if (!target || !(target.editable || renamedFile(action, observation))) return ['unknown'];
  if (typeof action.text !== 'string' || OTHER_CONTROLS.test(action.text)) return ['unknown'];
  if (LINE_BREAK_OR_TAB.test(action.text)) {
    const verified = VERIFIED_EDITORS.has(process) && !observation.window.dialog;
    return verified && target.multiline ? [] : ['send'];
  }
  return [];
}

export const typeTargets = (action: { element?: string }, observation: AgentObservation) =>
  action.element !== undefined ? observation.elements.filter((e) => e.id === action.element) : observation.elements.filter((e) => e.focused);

/** The one element a press goes to, if that is known. */
function pressedElement(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  const found = observation.elements.filter((e) => (action.action === 'click' ? e.id === action.element : action.action === 'keys' && e.focused));
  return found.length === 1 ? found[0] : undefined;
}

/** A click, or a key that can press what has the focus. */
export function agentActionPresses(action: AgentAction): boolean {
  if (action.action === 'click' || action.action === 'click_at' || action.action === 'draw') return true;
  if (action.action !== 'keys') return false;
  const normal = normalizeCombo(action.combo);
  return 'error' in normal || normal.key === 'enter' || normal.key === 'space';
}

/** 'blocked' ends the task. 'refused' only means that this step is not done: the model may find another way. */
export type AgentRisk = 'risky' | 'blocked' | 'refused' | 'safe';

/**
 * Why a step asks:
 * - 'unknown': nobody can tell what it presses or where it goes;
 * - 'program': it may start a program;
 * - 'word': a risky word in the name of the control or around it;
 * - 'send': Enter or a line break that may send or open what is in the field;
 * - 'paste': it pastes whatever is in the clipboard;
 * - 'shortcut': a key combination whose effect is not known;
 * - 'model': what the model said about it, or left out.
 */
export type AgentRiskReason = 'unknown' | 'program' | 'word' | 'send' | 'paste' | 'shortcut' | 'model';
/** `reasons` holds every reason, not only the first, so that nobody takes one of them for the only one. It is empty unless the step is risky. */
export type AgentVerdict = { risk: AgentRisk; reasons: AgentRiskReason[] };

export function agentActionVerdict(action: AgentAction, observation: AgentObservation): AgentVerdict {
  try {
    const verdict = judgeStep(action, observation);
    if (typeof verdict === 'string') return { risk: verdict, reasons: [] };
    return { risk: verdict.length ? 'risky' : 'safe', reasons: [...new Set(verdict)] };
  } catch {
    // Anything this file cannot make sense of counts as risky.
    return { risk: 'risky', reasons: ['unknown'] };
  }
}

/** The verdict without its reasons. */
export const agentActionRisk = (action: AgentAction, observation: AgentObservation): AgentRisk => agentActionVerdict(action, observation).risk;

/** Whether what the model said about the step, or left out, asks for a check by itself. */
/** Enter in a search box only searches, also when the AI did not say whether it is harmless. */
const onlySearches = (action: AgentAction, observation: AgentObservation) => {
  const field = action.action === 'keys' && action.combo.trim().toLowerCase() === 'enter' ? pressedElement(action, observation) : undefined;
  return action.risky === undefined && !!field?.editable && /\b(?:search|find)\b/i.test(judgedText(field.name)) && enterInFieldRisk(field, observation, processKey(observation.window.process)).length === 0;
};
const modelAsks = (action: AgentAction, observation: AgentObservation) => action.risky === true
  || (!onlySearches(action, observation) && agentActionPresses(action) && statedRisk(action, pressedElement(action, observation), processKey(observation.window.process)));

/** Every reason to ask, none when the step is safe, or why it is not done at all. */
function judgeStep(action: AgentAction, observation: AgentObservation): AgentRiskReason[] | 'blocked' | 'refused' {
  if (action.action === 'try_words') {
    // Where typing or Enter is not possible, this is not either.
    for (const part of [{ action: 'type', text: action.words[0] }, { action: 'keys', combo: 'enter' }] satisfies AgentAction[]) {
      const verdict = judgeStep(part, observation);
      if (typeof verdict === 'string') return verdict;
    }
    return ['send'];
  }
  if (observation.own && !OWN_WINDOW_ACTIONS.includes(action.action)) return 'refused';
  const process = processKey(observation.window.process);
  // Without a known app there is no telling whether it is a shell.
  const unknownApp = !process && (action.action === 'type' || action.action === 'keys');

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
  if (!unknownApp && wouldRunTyped(action, observation, process)) return 'refused';

  // Whatever is pressed in Start can be the program that was found.
  const first: AgentRiskReason[] = [...(unknownApp ? ['unknown' as const] : []), ...(isStart(process) && agentActionPresses(action) ? ['program' as const] : [])];
  return [...first, ...stepRisk(action, observation, process), ...(modelAsks(action, observation) ? ['model' as const] : [])];
}

function stepRisk(action: AgentAction, observation: AgentObservation, process: string): AgentRiskReason[] {
  switch (action.action) {
    case 'click_at':
    case 'draw':
      return ['unknown'];
    case 'click': {
      const matches = observation.elements.filter((e) => e.id === action.element);
      return matches.length === 1 ? clickConcern(matches[0], observation, process).reasons : ['unknown'];
    }
    case 'type':
      return typeRisk(action, observation, process);
    case 'keys':
      return keysRisk(action.combo, observation, process);
    default:
      return [];
  }
}

// --- What the model sees ----------------------------------------------------------------------------------------------

/** Cards are hidden before cutting, so a cut cannot leave most of a number behind. */
const clean = (text: unknown, max: number) => cut(redactAgentValue(typeof text === 'string' ? text : ''), max);

/** The text of a window as it may leave the main process: its beginning and its end, without card numbers. */
export const readableText = (text: string) => {
  const whole = redactAgentValue(text.replace(/[ \t]+/g, ' ').trim());
  return whole.length <= AGENT_READ_CHARS ? whole : `${cut(whole, AGENT_READ_CHARS / 2)} [… left out …] ${whole.slice(-AGENT_READ_CHARS / 2)}`;
};

declare const modelObservationBrand: unique symbol;
/**
 * What leaves the main process. Only `modelObservation` makes one: the brand exists in types alone, so a raw
 * `AgentObservation` (stamps, bounds, window handles, secret values) cannot be passed where this is wanted.
 */
export type ModelObservation = ModelObservationShape & { readonly [modelObservationBrand]: true };

type ModelObservationShape = ReturnType<typeof buildModelObservation>;

export const modelObservation = (observation: AgentObservation): ModelObservation => buildModelObservation(observation) as ModelObservation;

/** Whether more choices open beside this row under the mouse: Windows says so, or an arrow stands at its end. */
export const hasSubmenu = (e: AgentElement, elements: readonly AgentElement[]): boolean => e.submenu === true
  || (e.kind === 'Text' && (ARROW.test(e.name) || elements.some((other) => ARROW.test(other.name) && other.bounds.left >= e.bounds.right && other.bounds.left - e.bounds.right < 500
    && Math.abs(other.bounds.top + other.bounds.bottom - e.bounds.top - e.bounds.bottom) < e.bounds.bottom - e.bounds.top)));
const ARROW = /^\s*[›❯▸▶►⯈]\s*$/;

/** For names that are there several times, such as "Medium" in every row of a menu: what stands right in front of each. */
function besideOf(e: AgentElement, elements: readonly AgentElement[]): string | undefined {
  if (!e.name.trim() || !elements.some((other) => other !== e && other.name === e.name)) return undefined;
  const height = e.bounds.bottom - e.bounds.top;
  const gap = (other: AgentElement) => e.bounds.left - other.bounds.right;
  const [nearest] = elements.filter((other) => other !== e && other.name !== e.name && !isSecret(other) && /[\p{L}\p{N}]/u.test(other.name) && height > 0
    && Math.abs(other.bounds.top + other.bounds.bottom - e.bounds.top - e.bounds.bottom) < height && gap(other) > -4 && gap(other) < height * 3).sort((a, b) => gap(a) - gap(b));
  return nearest && clean(nearest.name, NAME_CHARS);
}

function buildModelObservation(observation: AgentObservation) {
  return {
    window: {
      title: clean(observation.window.title, NAME_CHARS),
      process: clean(observation.window.process, NAME_CHARS),
      ...(observation.window.dialog ? { dialog: true as const } : {}),
    },
    elements: observation.elements.map((e) => {
      const secret = isSecret(e);
      const beside = besideOf(e, observation.elements);
      return {
        id: e.id,
        kind: clean(e.kind, NAME_CHARS),
        name: clean(e.name, NAME_CHARS),
        // A secret field's content never leaves the main process.
        ...(!secret && e.value !== undefined ? { value: seenText(e)!.text, ...(seenText(e)!.whole ? {} : { more: 'not all of its text is shown' }) } : {}),
        // A button "Mute" that is on unmutes. Models read its name and press it the wrong way round.
        ...(e.on !== undefined ? { on: e.on, press: `turns “${clean(e.name, NAME_CHARS)}” ${e.on ? 'off' : 'on'}` } : {}),
        ...(e.offscreen ? { out_of_view: true as const } : {}),
        ...(e.disabled ? { disabled: true as const } : {}),
        ...(e.focused ? { focused: true as const } : {}),
        ...(e.editable ? { editable: true as const } : {}),
        ...(e.multiline ? { multiline: true as const } : {}),
        ...(secret ? { secret: true as const } : {}),
        ...(e.automationId ? { automationId: clean(e.automationId, NAME_CHARS) } : {}),
        ...(e.context ? { context: clean(e.context, NAME_CHARS) } : {}),
        ...(beside ? { beside } : {}),
        ...(hasSubmenu(e, observation.elements) ? { submenu: 'more choices open beside it with hover' } : {}),
      };
    }) as {
      id: string; kind: string; name: string; on?: boolean; out_of_view?: true; disabled?: true; value?: string; more?: string; focused?: true; editable?: true; multiline?: true;
      secret?: true; automationId?: string; context?: string; beside?: string; submenu?: string;
    }[],
    ...(observation.unlisted ? { unlisted: `${observation.unlisted} more files of this folder are not in this list. To find one, use the search box, or scroll` } : {}),
    windows: observation.windows.map((w) => ({ id: w.id, app: clean(w.app, NAME_CHARS) })),
    ...(observation.own ? { possible: OWN_WINDOW_ACTIONS } : {}),
    ...(observation.screenshot ? { screenshot: { width: observation.screenshot.width, height: observation.screenshot.height } } : {}),
  };
}

// --- Words for the user -------------------------------------------------------------------------------------------------

/** The element's name as the user sees it, or nothing when it has none or is a protected field. */
export const visibleElementName = (element: AgentElement): string => (element.secret ? '' : label(element.name, NAME_CHARS));

/** Text for a label: card numbers hidden, one clean line, cut. */
const label = (text: unknown, max: number) => cut(lineText(redactAgentValue(typeof text === 'string' ? text : '')), max);

const KEY_LABELS: Record<string, string> = { pageup: 'Page Up', pagedown: 'Page Down', esc: 'Esc' };
function comboLabel(combo: string): string {
  const normal = normalizeCombo(combo);
  if ('error' in normal) return label(combo, 40);
  return [...normal.mods, normal.key]
    .map((k) => KEY_LABELS[k] ?? (/^f\d+$/.test(k) || k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1)))
    .join('+');
}

/** The name of a file. The end of a long one stays, because it says what kind of file it is. */
function fileLabel(name: string): string {
  const shown = label(name, Infinity);
  return shown.length > LABEL_TEXT_CHARS ? `${cut(shown, LABEL_TEXT_CHARS - 20)}…${shown.slice(-19).replace(/^[\udc00-\udfff]/, '')}` : shown;
}

/** What is selected around the item with the focus: "a.txt" or "3 items: a.txt, b.txt, c.txt". */
function selectionLabel({ selection, selectedNames }: AgentElement): string {
  if (!selectedNames) return Number(selection) > 1 ? `${selection} items` : 'the selected items';
  if (selectedNames.length === 1) return fileLabel(selectedNames[0]);
  const more = selectedNames.length - 3;
  return `${selectedNames.length} items: ${selectedNames.slice(0, 3).map(fileLabel).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** What is typed, in one line, at most 60 characters of it, line breaks and tabs shown as symbols. */
function textLabel(text: string): string {
  const shown = lineText(redactAgentValue(text).replace(/\r\n|[\r\n\u2028\u2029\u0085\u000b\u000c]/g, '↵').replace(/\t/g, '⇥'));
  const head = cut(shown, LABEL_TEXT_CHARS);
  return head.length < shown.length ? `${head}…` : head;
}

export const isPaste = (combo: string) => {
  const normal = normalizeCombo(combo);
  return !('error' in normal) && (normal.combo === 'ctrl+v' || normal.combo === 'ctrl+shift+v');
};

/**
 * One line for the progress strip ('progress': "Clicking Leave call in Discord") or the approval card ('approval':
 * "Click Leave call in Discord"). Nothing typed into a protected field is ever repeated. On the card, a press that
 * is risky because of its surroundings says so: "Click OK in Delete message (Discord)". A key says what it acts on:
 * "Press Space on Pay now in Chrome". In a list of files that is what is selected: "Delete Hard.txt in Explorer".
 */
export function describeAgentAction(action: AgentAction, observation: AgentObservation, form: 'progress' | 'approval' = 'progress'): string {
  const searched = form === 'approval' ? label(searchedFor(action, observation), LABEL_TEXT_CHARS) : '';
  return describeStep(action, observation, form) + (searched ? `, after searching for "${searched}"` : '');
}

function describeStep(action: AgentAction, observation: AgentObservation, form: 'progress' | 'approval'): string {
  const v = (progress: string, approval: string) => (form === 'approval' ? approval : progress);
  const rawApp = baseName(observation.window.process) || (observation.window.title ?? '').trim();
  const app = label(rawApp ? rawApp[0].toUpperCase() + rawApp.slice(1) : '', NAME_CHARS);
  const where = app ? ` in ${app}` : '';
  const elementName = (e: AgentElement) => label(e.name, LABEL_TEXT_CHARS) || `an unnamed ${label(e.kind, 30) || 'element'}`;
  const byId = (id: string | undefined) => (id === undefined ? undefined : observation.elements.filter((e) => e.id === id));
  const focused = observation.elements.filter((e) => e.focused);
  /** The app, or what around the control makes a press risky. */
  const surroundings = (e: AgentElement) => {
    const why = clickConcern(e, observation, processKey(observation.window.process)).why
      ?? (e.editable ? lineText(e.context) || (observation.window.dialog ? observation.window.title : '') : '');
    return why ? ` in ${label(why, NAME_CHARS)}${app ? ` (${app})` : ''}` : where;
  };

  switch (action.action) {
    case 'open_app':
      return `${v('Opening', 'Open')} ${label(action.name, NAME_CHARS)}`;
    case 'switch_to': {
      const w = observation.windows.find((x) => x.id === action.window);
      return `${v('Switching to', 'Switch to')} ${w ? label(w.app, NAME_CHARS) : 'another window'}`;
    }
    case 'click': {
      const matches = byId(action.element) ?? [];
      if (matches.length !== 1) return `${v('Clicking', 'Click')} an unknown element${where}`;
      return `${v('Clicking', 'Click')} ${elementName(matches[0])}${form === 'approval' ? surroundings(matches[0]) : where}`;
    }
    case 'click_at':
      return `${v('Clicking', 'Click')} the screen at (${Math.round(action.x)}, ${Math.round(action.y)})${where}`;
    case 'hover': {
      const target = byId(action.element);
      return `${v('Pointing at', 'Point at')} ${target?.length === 1 ? elementName(target[0]) : action.english ? label(action.english, NAME_CHARS) : 'the screen'}${where}`;
    }
    case 'wait_for_change':
      return `${v('Waiting for a change', 'Wait for a change')}${where}`;
    case 'try_words':
      return form === 'approval' ? `Play a word game, turn after turn, by typing single words with Enter after each${where}` : `Trying ${action.words.map((word) => label(word, 40)).join(', ')}${where}`;
    case 'look_closer':
      return `${v('Looking', 'Look')} closer at (${Math.round(action.x)}, ${Math.round(action.y)})${where}`;
    case 'read_window':
      return `${v('Reading', 'Read')} the text${where}`;
    case 'take_back':
      return `${v('Taking back the drawing', 'Take back the drawing')}${where}`;
    case 'draw':
      return `${v('Drawing', 'Draw')} ${action.strokes.length === 1 ? 'a line' : `${action.strokes.length} lines`}${where}`;
    case 'type': {
      const targets = byId(action.element) ?? focused;
      const target = targets.length === 1 ? targets[0] : undefined;
      if (targets.some(isSecret)) return `${v('Typing', 'Type')} into a protected field${where}`;
      const total = form === 'approval' && typeof action.text === 'string' && action.text.length > LABEL_TEXT_CHARS ? ` (${action.text.length} characters in all)` : '';
      if (target && renamedFile(action, observation)) return `${v('Renaming', 'Rename')} ${label(target.value ?? target.name, LABEL_TEXT_CHARS)} to "${textLabel(action.text)}"${where}`;
      if (action.replace) return `${v('Replacing', 'Replace')} the text in ${target ? elementName(target) : 'the focused field'} with "${textLabel(action.text)}"${total}${where}`;
      return `${v('Typing', 'Type')} "${textLabel(action.text)}"${total} into ${target ? elementName(target) : 'the focused field'}${where}`;
    }
    case 'keys': {
      const target = focused.length === 1 ? focused[0] : undefined;
      if (focused.some(isSecret)) return `${v('Pressing', 'Press')} a key in a protected field${where}`;
      if (isPaste(action.combo)) {
        return `${v('Pasting', 'Paste')} your clipboard into ${target ? elementName(target) : 'the focused field'}${where}`;
      }
      const pressed = `${v('Pressing', 'Press')} ${comboLabel(action.combo)}${action.times ? ` ${action.times} times` : ''}`;
      if (form !== 'approval') return pressed + where;
      const item = agentSelectedItem(action, observation);
      // With nothing selected, only the focus is left to name.
      if (item && item.selection !== '0') {
        const normal = normalizeCombo(action.combo);
        const combo = 'error' in normal || !opensSelection(item, observation, processKey(observation.window.process)) ? '' : normal.combo;
        const does = combo === 'delete' ? 'Delete' : combo === 'shift+delete' ? 'Permanently delete' : `${pressed} on`;
        return `${does} ${selectionLabel(item)}${surroundings(item)}`;
      }
      if (target && (agentActionPresses(action) || /^(?:(?:ctrl|shift)\+)*(?!f\d)[a-z0-9]+$/.test(action.combo.toLowerCase()))) {
        return `${pressed} ${target.editable ? 'in' : 'on'} ${elementName(target)}${surroundings(target)}`;
      }
      return pressed + (agentActionPresses(action) ? ' on an unknown control' : '') + where;
    }
    case 'scroll': {
      const matches = byId(action.element);
      const inside = matches?.length === 1 ? ` in ${elementName(matches[0])}` : '';
      return `${v('Scrolling', 'Scroll')} ${action.direction}${inside || where}`;
    }
    case 'zoom':
      return `${v('Zooming', 'Zoom')} ${action.direction}${where}`;
    case 'wait': {
      const n = Math.round(action.seconds * 10) / 10;
      return `${v('Waiting', 'Wait')} ${n} ${n === 1 ? 'second' : 'seconds'}`;
    }
    case 'hand_over':
      return v('Answering', 'Answer');
    case 'done':
      return label(action.message, 200);
    default:
      return label(action.question, 200);
  }
}
