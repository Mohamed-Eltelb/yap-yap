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

type Common = {
  risky?: boolean;
  say?: string;
  /**
   * By the model's word, in English: the name of what is pressed, and what the press does there. They can only add a card.
   * When they are the one reason for it, the card quotes them as the AI's words, never as the name of the control.
   */
  english?: string;
  effect?: string;
};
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
const STATED_CHARS = 200;
const QUOTED_CHARS = 120;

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

// Text is judged after it is made plain: look-alike, invisible and odd-width characters must not hide a word.
const CONTROLS = /\p{Cc}/gu;
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const STROKE_LETTERS: Record<string, string> = {
  đ: 'd', Đ: 'D', ł: 'l', Ł: 'L', ø: 'o', Ø: 'O', ħ: 'h', Ħ: 'H', ŧ: 't', Ŧ: 'T', ı: 'i', ƀ: 'b', ƶ: 'z', Ƶ: 'Z', ǥ: 'g', Ǥ: 'G',
  ð: 'd', Ð: 'D', þ: 'p', Þ: 'P', ŋ: 'n', Ŋ: 'N',
};
/**
 * The plain letters of a text, for judging only (labels keep the original): width and compatibility forms folded,
 * accents, tatweel and invisible characters dropped, stroked letters mapped to their base letter.
 */
function judgedText(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFKC')
    .replace(CONTROLS, ' ')
    .replace(INVISIBLE, '')
    .normalize('NFD')
    .replace(/[\p{M}\u0640]/gu, '')
    .replace(/[đĐłŁøØħĦŧŦıƀƶƵǥǤðÐþÞŋŊ]/g, (c) => STROKE_LETTERS[c])
    .replace(/\s+/g, ' ')
    .trim();
}

const OTHER_SCRIPT_LETTER = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])\p{L}/u;
const LOOKALIKE_LETTER = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;
// After folding, a Latin letter that is not a-z can only be there to pass for one (barred, hooked, tailed, IPA,
// phonetic, small capitals, and whatever Unicode adds next). ß, æ, œ and ə are real letters of real languages.
const ODD_LATIN_LETTER = /(?=\p{L})(?![a-zA-ZßæœəÆŒƏ])\p{Script=Latin}/u;
// Units that legitimately mix scripts: µm, kΩ, Δt.
const UNIT_WORD = /^(?:[kmgtpn]?[Ωω]|[µμ][a-z]{1,2}|Δ[a-z]{1,2}|[a-z]{1,2}Δ)$/i;
/**
 * A disguise: a Latin letter outside a-z, or one word mixing Latin with another script. For a secret field only look-alike
 * scripts count (Latin next to Han or Arabic is just a name); for risky words any other script does.
 */
function isDisguised(plain: string, lookalikesOnly: boolean): boolean {
  if (ODD_LATIN_LETTER.test(plain)) return true;
  return plain.split(/[^\p{L}\p{M}]+/u).some(
    (w) => !UNIT_WORD.test(w) && /\p{Script=Latin}/u.test(w) && (lookalikesOnly ? LOOKALIKE_LETTER : OTHER_SCRIPT_LETTER).test(w),
  );
}
/** Letters, but none of them Latin: the words cannot be read by the rules here. */
const hasOnlyForeignLetters = (text: string) => /\p{L}/u.test(text) && !/\p{Script=Latin}/u.test(text);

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

/** Whether the text starts with one whole JSON object and another begins after it, also one that was cut off. Models sometimes write all their steps at once. */
function holdsSeveralObjects(text: string): boolean {
  const pieces = text.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g);
  let depth = 0;
  for (const { 0: piece, index } of pieces) {
    if (piece === '{') depth++;
    else if (piece === '}' && --depth === 0) return text.includes('{', index);
  }
  return false;
}

function parseUnchecked(reply: string, observation: AgentObservation): { action: AgentAction } | { error: string } {
  if (typeof reply !== 'string') return { error: 'The reply is not text' };
  const start = reply.indexOf('{');
  if (start >= 0 && holdsSeveralObjects(reply.slice(start))) {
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

  const risky = field('risky');
  if (risky !== undefined && typeof risky !== 'boolean') return { error: '"risky" must be true or false' };
  const say = field('say');
  if (say !== undefined && typeof say !== 'string') return { error: '"say" must be text' };
  // One that cannot be judged is left out, and a press without one gets a card.
  const stated = (key: string) => {
    const said = field(key);
    return typeof said === 'string' && said.length <= STATED_CHARS ? said.trim() : '';
  };
  const english = stated('english');
  const effect = stated('effect');
  const common: Common = {
    ...(risky !== undefined ? { risky } : {}), ...(say?.trim() ? { say: cut(say.trim(), 200) } : {}), ...(english ? { english } : {}),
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

// Shells and remote computers: a keystroke there can run a command. The lists in selectionCopy are the base; these
// are the ones seen in the wild beyond them.
const BLOCKED_PROCESSES = new Set([
  ...TERMINAL_PROCESSES, ...REMOTE_PROCESSES, 'putty', 'wsl', 'bash', 'plink', 'powershell_ise',
  'conemu', 'conemu64', 'conemuc', 'conemuc64', 'cmder', 'mobaxterm', 'termius', 'securecrt', 'xshell', 'kitty', 'tabby',
  'warp', 'hyper', 'rio', 'ghostty', 'msrdcw', 'vmware-view', 'vmware-vmx', 'wfica32', 'cdviewer', 'tvnviewer',
]);
const BROWSERS = new Set(['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'comet', 'arc']);
const VERIFIED_EDITORS = new Set(['notepad', 'notepad++', 'wordpad', 'winword']);
// Search boxes that start things: Enter there launches a program or runs a command.
const LAUNCHERS = new Set([
  'explorer', 'searchhost', 'startmenuexperiencehost', 'searchapp', 'searchui', 'shellexperiencehost', 'flow.launcher',
  'powertoys.powerlauncher', 'powertoys.cmdpal.ui', 'raycast', 'everything', 'listary', 'keypirinha',
]);

// The agent adds to the shared list of risky words (`isRiskyDesktopAssistantControl`): calls, posts, deletions and
// payments are as final as a Send. Forms are listed out, so "Posts" or "Shared with me" stay plain navigation.
const AGENT_RISKY = new RegExp(
  '\\b(?:' + [
    'leav(?:e|ing)', 'hang(?:ing)?[\\s-]*up', 'disconnect(?:ing)?', 'end(?:ing)?[\\s-]*call', 'call(?:ing)?', 'discard(?:ing)?',
    'without saving', 'don[\'’]?t save', 'post(?:ing)?', 'publish(?:ing)?', 'shar(?:e|ing)', 'accept(?:ing)?', 'declin(?:e|ing)',
    'reject(?:ing)?', 'overwrit(?:e|ing)', 'replac(?:e|ing)', 'block(?:ing)?', 'past(?:e|ing)', 'sign(?:ing)?[\\s-]*(?:in|up|out)',
    'log(?:ging)?[\\s-]*(?:in|out)', 'move to (?:the )?(?:trash|bin|recycle bin)', 'trash', 'empty\\b.{0,20}\\b(?:bin|trash)',
    'clear\\b.{0,30}\\b(?:history|data|all)', 'reply', 'forward', 'tweet', 'check[\\s-]*out', 'payment', 'pay', 'subscribe',
    'unsubscribe', 'donate', 'join\\b(?:\\s+\\w+){0,2}\\s+(?:call|meeting)', 'answer\\b(?:\\s+\\w+){0,2}\\s+call',
  ].join('|') + ')\\b', 'i');
/** Whether plain text (already through judgedText) asks for a card. */
const wordsRisky = (plain: string) => isRiskyDesktopAssistantControl(plain) || AGENT_RISKY.test(plain) || isDisguised(plain, false);

// A window whose title says it is about paying: there a plain "Continue" can be the step that pays.
const PAYING_TITLE = new RegExp(
  '\\b(?:' + [
    'check(?:ing)?[\\s-]*outs?', 'payments?', 'pay(?:ing)?', 'purchas(?:e|es|ing)', 'buy(?:ing)?', 'billing',
    'plac(?:e|ing)\\s+(?:\\w+\\s+){0,2}orders?', 'orders?\\s+summar(?:y|ies)',
  ].join('|') + ')\\b', 'i');
// Kinds whose own name says what a click does. A link is not one: shops use links as buttons. Anything else presses something, or could: old apps show buttons as panes.
const NAMED_KINDS = new Set([
  'listitem', 'tabitem', 'treeitem', 'dataitem', 'headeritem', 'checkbox', 'radiobutton', 'combobox', 'edit', 'slider', 'spinner', 'text',
]);

// Kinds whose Arabic, Chinese or other non-Latin names are judged by the same words: choosing a chat or a tab is not an act.
const PLAIN_KINDS = new Set(['listitem', 'treeitem', 'tabitem']);

const WHOLE_AREAS = new Set(['document', 'window', 'pane', 'group']);
/** Holds other controls, so its name does not say which of them would get a key. */
export const isAgentWholeArea = (element: AgentElement) => WHOLE_AREAS.has(element.kind.toLowerCase());
const SAFE_PLAIN_KEYS = new Set(['tab', 'esc', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown']);
const SAFE_COMBOS = new Set(['shift+tab', 'ctrl+a', 'ctrl+f', 'ctrl+tab', 'ctrl+shift+tab']);
const BROWSER_COMBOS = new Set(['ctrl+w', 'ctrl+t', 'ctrl+l', 'alt+left', 'alt+right']);
const SECRET_FRIENDLY_COMBOS = new Set(['tab', 'shift+tab', 'esc']);

// Beyond the launchers, "Run new task" in Task Manager starts what is typed.
const RUNS_TYPED = new Set([...LAUNCHERS, 'taskmgr']);
/** These also have a box that only searches. */
const ALSO_SEARCHES = new Set(['explorer', 'taskmgr']);
/** The address bar of Windows' own file dialogs, which starts programs like the one in File Explorer. */
const FILE_DIALOG_ADDRESS = '41477';
const RUN_BOX = '12298';
const RUN_BOX_OK = '1';
export const AGENT_ENTER_REFUSED = 'This place runs whatever is typed, so I only press Enter here on the full path of a local folder, such as C:\\Users. Do it another way.';

/** A field where Enter runs or opens what is typed. Which apps have one is known; anything in them that is not clearly a search counts. */
function runsWhatIsTyped(element: AgentElement, observation: AgentObservation, process: string): boolean {
  if (!element.editable && judgedText(element.kind).toLowerCase() !== 'combobox') return false;
  const name = judgedText(element.name).toLowerCase();
  if (RUNS_TYPED.has(process)) return !(ALSO_SEARCHES.has(process) && /\bsearch\b/.test(name) && !/\b(?:address|open|run|command)\b/.test(name));
  return Boolean(observation.window.dialog) && (element.automationId === FILE_DIALOG_ADDRESS || (!BROWSERS.has(process) && /^address(?: bar)?:?$/.test(name)));
}

/** "C:\Users\Ana": nothing that could be a program, an option, a variable, another computer or a way around these. The script also checks that it exists. */
function isPlainFolderPath(text: string | undefined): text is string {
  if (text === undefined || text.length > 240 || !/^[a-z]:\\(?:[^\\/:*?"<>|%\p{C}]+\\)*[^\\/:*?"<>|%\p{C}]*$/iu.test(text)) return false;
  return text.slice(3).split('\\').every((part) => !/^\s|[\s.]$|\.[a-z][a-z0-9]{1,4}$/i.test(part));
}

/** The one thing with the focus, when Enter would act on its text. */
export function agentEnterField(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  if (action.action !== 'keys') return undefined;
  const normal = normalizeCombo(action.combo);
  const target = pressedElement(action, observation);
  if ('error' in normal || normal.key !== 'enter' || !target || isSecret(target)) return undefined;
  return target.editable || target.value !== undefined || target.valueMark !== undefined ? target : undefined;
}

/** The folder that Enter may open where typed text is otherwise run. The script makes sure that it is one. */
export function agentEnterFolder(action: AgentAction, observation: AgentObservation): string | undefined {
  const field = agentEnterField(action, observation);
  return field && isPlainFolderPath(field.value) && runsWhatIsTyped(field, observation, processKey(observation.window.process)) ? field.value : undefined;
}

/** Whether the step would run typed text. That would go around the user's setting for commands, so not even a card allows it. */
function wouldRunTyped(action: AgentAction, observation: AgentObservation, process: string): boolean {
  if (action.action === 'type') {
    return typeof action.text === 'string' && LINE_BREAK_OR_TAB.test(action.text) && typeTargets(action, observation).some((e) => runsWhatIsTyped(e, observation, process));
  }
  if (!agentActionPresses(action)) return false;
  const target = pressedElement(action, observation);
  // The OK of the Run box does what Enter does there.
  if (target && ALSO_SEARCHES.has(process) && observation.window.dialog && target.automationId === RUN_BOX_OK
    && observation.elements.some((e) => e.automationId === RUN_BOX)) return true;
  if (action.action !== 'keys') return false;
  const normal = normalizeCombo(action.combo);
  if ('error' in normal || normal.key !== 'enter') return false;
  if (!target) return RUNS_TYPED.has(process) && !ALSO_SEARCHES.has(process);
  return runsWhatIsTyped(target, observation, process) && !(normal.combo === 'enter' && !target.valueCut && isPlainFolderPath(target.value));
}

/** A control's name, already through judgedText. Going forward in a browser is the one harmless "Forward". */
const isBrowserForward = (plain: string, process: string) => BROWSERS.has(process) && plain.toLowerCase() === 'forward';
const nameRisky = (plain: string, process: string) => wordsRisky(plain) && !isBrowserForward(plain, process);

// The first words of the risky phrases above, in their base form.
const RISKY_VERBS = new Set(('send submit pay purchase buy confirm authorize grant allow install uninstall execute run transfer order reset format erase delete '
  + 'remove leave hang disconnect end call discard post publish share accept decline reject overwrite replace block paste sign log move empty clear reply '
  + 'forward tweet check subscribe unsubscribe donate join answer trash').split(' '));
const OTHER_FORMS: Record<string, string> = {
  sent: 'send', paid: 'pay', bought: 'buy', ran: 'run', hung: 'hang', overwrote: 'overwrite', overwritten: 'overwrite',
  deletion: 'delete', removal: 'remove', submission: 'submit', authorise: 'authorize', authorises: 'authorize', authorising: 'authorize', authorised: 'authorize',
};
/** "deletes", "submitting" and "replied" as "delete", "submit" and "reply"; any other word as it is. */
function baseForm(word: string): string {
  if (Object.hasOwn(OTHER_FORMS, word)) return OTHER_FORMS[word];
  const stem = word.replace(/(?:ing|ed|es|s)$/, '');
  return [word, word.replace(/s$/, ''), stem, stem + 'e', stem.replace(/(.)\1$/, '$1'), stem.replace(/i$/, 'y')].find((form) => RISKY_VERBS.has(form)) ?? word;
}

/**
 * Whether English words written by the model are risky. Unlike a name on the screen, these may come inflected ("Deletes
 * the note") or in pieces ("S e n d"), so base forms and neighbouring pieces put together are judged too.
 */
function statedWordsRisky(plain: string): boolean {
  if (wordsRisky(plain)) return true;
  const words = plain.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (wordsRisky(words.map(baseForm).join(' '))) return true;
  return words.some((_, from) => {
    let joined = words[from];
    for (const next of words.slice(from + 1, from + 12)) {
      // A foreign name after an English word is two words, not one in disguise.
      if (hasOnlyForeignLetters(next)) return false;
      if (wordsRisky(baseForm(joined += next))) return true;
    }
    return false;
  });
}

const hasLatinWord = (plain: string) => /\p{Script=Latin}{2}/u.test(plain);

/**
 * Whether what the model says about a press asks for a card. The words above are English, and the screen may not be, so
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
  if (!english || !(wordless || hasLatinWord(english)) || !hasLatinWord(effect)) return true;
  if (!isBrowserForward(english, process) && statedWordsRisky(english)) return true;
  // The browser's own Forward button again, which goes forward and forwards nothing.
  return statedWordsRisky(BROWSERS.has(process) ? effect.replace(/\bgo(?:es|ing)? forward\b/gi, 'go on') : effect);
}

const isSecret = (e: AgentElement) => e.secret === true || secretByName(e.name, e.automationId, e.editable === true);

/** Why a click on this element needs a card: the text that made it so, or '' when the element itself is the reason. */
function clickConcern(element: AgentElement, observation: AgentObservation, process: string): 'risky' | { why: string } | 'safe' {
  const name = judgedText(element.name);
  if (!name) return 'risky';
  const plainKind = PLAIN_KINDS.has(judgedText(element.kind).toLowerCase());
  if (nameRisky(name, process) || (!plainKind && hasOnlyForeignLetters(name))) return 'risky';
  const around = [element.context, observation.window.dialog ? observation.window.title : undefined];
  for (const text of around) {
    const plain = judgedText(text);
    if (plain && (wordsRisky(plain) || (!plainKind && hasOnlyForeignLetters(plain)))) return { why: plain };
  }
  const title = judgedText(observation.window.title);
  if (PAYING_TITLE.test(title) && !NAMED_KINDS.has(judgedText(element.kind).toLowerCase())) return { why: title };
  return 'safe';
}
const clickRisk = (element: AgentElement, observation: AgentObservation, process: string): 'risky' | 'safe' =>
  clickConcern(element, observation, process) === 'safe' ? 'safe' : 'risky';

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
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !SEARCH_PREFIX.test(text)) return false;
  // "ana@example.com" opens example.com.
  return /\s/.test(text) || !text.includes('@');
}

function enterInFieldRisk(element: AgentElement, observation: AgentObservation, process: string): 'risky' | 'safe' {
  if (observation.window.dialog || element.multiline) return 'risky';
  // Only the path of a folder gets this far, and File Explorer just shows it. A launcher may have found something else.
  if (runsWhatIsTyped(element, observation, process)) return process === 'explorer' ? 'safe' : 'risky';
  const name = judgedText(element.name);
  const context = judgedText(element.context);
  if (wordsRisky(name) || (context && wordsRisky(context))) return 'risky';
  const lower = name.toLowerCase();
  if (BROWSERS.has(process) && (ADDRESS_BAR.test(lower) || judgedText(element.automationId).toLowerCase() === 'urlbar-input')) {
    return element.ownUi && isPlainAddress(element) ? 'safe' : 'risky';
  }
  if (/\b(?:search|find)\b/.test(lower) && !NOT_A_SEARCH.test(lower) && !LAUNCHERS.has(process)) return 'safe';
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
    if (!target.editable) {
      // The key goes to whatever this area decides, which its name does not say.
      return isAgentWholeArea(target) ? 'risky' : clickRisk(target, observation, process);
    }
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

/** The one element a press goes to, if that is known. */
function pressedElement(action: AgentAction, observation: AgentObservation): AgentElement | undefined {
  const found = observation.elements.filter((e) => (action.action === 'click' ? e.id === action.element : action.action === 'keys' && e.focused));
  return found.length === 1 ? found[0] : undefined;
}

/** A click, or a key that can press what has the focus. */
export function agentActionPresses(action: AgentAction): boolean {
  if (action.action === 'click' || action.action === 'click_at') return true;
  if (action.action !== 'keys') return false;
  const normal = normalizeCombo(action.combo);
  return 'error' in normal || normal.key === 'enter' || normal.key === 'space';
}

/** 'blocked' ends the task. 'refused' only means that this step is not done: the model may find another way. */
export type AgentRisk = 'risky' | 'blocked' | 'refused' | 'safe';

export function agentActionRisk(action: AgentAction, observation: AgentObservation): AgentRisk {
  try {
    return judgeRisk(action, observation);
  } catch {
    // Anything this file cannot make sense of counts as risky.
    return 'risky';
  }
}

/**
 * Why there is a card, when nothing but the model's own words asks for one. Undefined when the code has its own reason,
 * which the card's title shows, or when there is no card.
 */
export function agentStatedReason(action: AgentAction, observation: AgentObservation): { says: string } | { note: string } | undefined {
  if (agentActionRisk(action, observation) !== 'risky') return undefined;
  if (agentActionRisk({ ...action, risky: false, english: 'Open', effect: 'Open the page' }, observation) !== 'safe') return undefined;
  const { english = '', effect = '' } = action;
  if (!agentActionPresses(action)) return effect ? { says: cut(effect, QUOTED_CHARS) } : { note: 'The AI marked this step as risky.' };
  // Without its whole answer there is nothing to quote that would explain the card.
  if (action.risky === undefined || !hasLatinWord(judgedText(effect)) || !english) return { note: 'The AI didn’t say clearly what this does, so I’m asking you.' };
  const enough = action.risky || statedWordsRisky(judgedText(effect));
  return { says: cut(enough ? effect : `${english}: ${effect}`, QUOTED_CHARS) };
}

function judgeRisk(action: AgentAction, observation: AgentObservation): AgentRisk {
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
    // Without a known app there is no telling whether it is a shell.
    if (!process) return 'risky';
  }
  if (wouldRunTyped(action, observation, process)) return 'refused';

  if (action.risky === true || (agentActionPresses(action) && statedRisk(action, pressedElement(action, observation), process))) return 'risky';

  switch (action.action) {
    case 'click_at':
      return 'risky';
    case 'click': {
      const matches = observation.elements.filter((e) => e.id === action.element);
      return matches.length === 1 ? clickRisk(matches[0], observation, process) : 'risky';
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

declare const modelObservationBrand: unique symbol;
/**
 * What leaves the main process. Only `modelObservation` makes one: the brand exists in types alone, so a raw
 * `AgentObservation` (stamps, bounds, window handles, secret values) cannot be passed where this is wanted.
 */
export type ModelObservation = ModelObservationShape & { readonly [modelObservationBrand]: true };

type ModelObservationShape = ReturnType<typeof buildModelObservation>;

export const modelObservation = (observation: AgentObservation): ModelObservation => buildModelObservation(observation) as ModelObservation;

function buildModelObservation(observation: AgentObservation) {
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
 * "Press Space on Pay now in Chrome".
 */
export function describeAgentAction(action: AgentAction, observation: AgentObservation, form: 'progress' | 'approval' = 'progress'): string {
  const v = (progress: string, approval: string) => (form === 'approval' ? approval : progress);
  const rawApp = baseName(observation.window.process) || (observation.window.title ?? '').trim();
  const app = label(rawApp ? rawApp[0].toUpperCase() + rawApp.slice(1) : '', NAME_CHARS);
  const where = app ? ` in ${app}` : '';
  const elementName = (e: AgentElement) => label(e.name, LABEL_TEXT_CHARS) || `an unnamed ${label(e.kind, 30) || 'element'}`;
  const byId = (id: string | undefined) => (id === undefined ? undefined : observation.elements.filter((e) => e.id === id));
  const focused = observation.elements.filter((e) => e.focused);
  /** The app, or what around the control makes a press risky. */
  const surroundings = (e: AgentElement) => {
    const concern = clickConcern(e, observation, processKey(observation.window.process));
    const why = typeof concern === 'object' ? concern.why
      : e.editable ? lineText(e.context) || (observation.window.dialog ? observation.window.title : '') : '';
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
    case 'type': {
      const targets = byId(action.element) ?? focused;
      const target = targets.length === 1 ? targets[0] : undefined;
      if (targets.some(isSecret)) return `${v('Typing', 'Type')} into a protected field${where}`;
      const total = form === 'approval' && typeof action.text === 'string' && action.text.length > LABEL_TEXT_CHARS ? ` (${action.text.length} characters in all)` : '';
      return `${v('Typing', 'Type')} "${textLabel(action.text)}"${total} into ${target ? elementName(target) : 'the focused field'}${where}`;
    }
    case 'keys': {
      const target = focused.length === 1 ? focused[0] : undefined;
      if (focused.some(isSecret)) return `${v('Pressing', 'Press')} a key in a protected field${where}`;
      if (isPaste(action.combo)) {
        return `${v('Pasting', 'Paste')} your clipboard into ${target ? elementName(target) : 'the focused field'}${where}`;
      }
      const pressed = `${v('Pressing', 'Press')} ${comboLabel(action.combo)}`;
      if (form !== 'approval') return pressed + where;
      if (target && /^(?:(?:ctrl|shift)\+)*(?!f\d)[a-z0-9]+$/.test(action.combo.toLowerCase())) {
        return `${pressed} ${target.editable ? 'in' : 'on'} ${elementName(target)}${surroundings(target)}`;
      }
      return pressed + (agentActionPresses(action) ? ' on an unknown control' : '') + where;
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
      return label(action.message, 200);
    default:
      return label(action.question, 200);
  }
}
