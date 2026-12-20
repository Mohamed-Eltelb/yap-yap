// Whether the user's own words asked for a risky step: what the check is told about the step, and which replies count
// as a yes. Everything but a clear yes leaves the card in place.
import {
  agentActionVerdict, agentEnterField, agentSelectedItem, isAgentWholeArea, isPaste, isSecretAgentField, redactAgentValue,
  type AgentAction, type AgentElement, type AgentObservation,
} from './desktopAssistantAgentActions';
import { CONTROLS, isDisguised, judgedText } from './desktopAssistantAgentWords';

export type AskedStep = {
  /** What code knows the step does. The other texts come from the screen, or are typed. */
  does: string;
  app: string;
  window: string;
  /** The name of what is pressed, or of the field that is typed into. */
  control?: string;
  kind?: string;
  dialog?: string;
  /** The text in the field that has the focus: what Enter, or a button such as Send, acts on. */
  field?: string;
  types?: string;
};

export type AskedQuestion = {
  /** The request, then the user's answers to the task's questions, oldest first. Nothing else is permission. */
  said: string[];
  step: AskedStep;
  /** Steps this task already ran on the strength of the same words. */
  allowed: string[];
};

// --- The step ----------------------------------------------------------------------------------------------------------

const APP_CHARS = 80;
/** The longest file name is 255 characters, and its end can be what tells two files apart. */
const NAME_CHARS = 260;
const TEXT_CHARS = 1000;

/** Marks that can turn a name around on the screen. Joiners stay: emoji, Arabic and Persian need them. */
const HIDDEN_FORMATTING = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** One clean line. Card numbers are hidden before cutting, and a cut shows, so that a part never passes for the whole. */
function shown(text: string | undefined, max: number, more = false): string {
  const line = redactAgentValue(text ?? '').replace(CONTROLS, ' ').replace(HIDDEN_FORMATTING, '').replace(/\s+/g, ' ').trim();
  if (line.length > max) return `${line.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…`;
  return more ? `${line}…` : line;
}

const NOUNS: Record<string, string> = {
  button: 'button', splitbutton: 'button', hyperlink: 'link', menuitem: 'menu item', tabitem: 'tab', checkbox: 'checkbox',
  radiobutton: 'option', listitem: 'item', dataitem: 'item', treeitem: 'item', edit: 'field', combobox: 'drop-down list',
};
const nounOf = (element: AgentElement) => (element.editable ? 'field' : NOUNS[element.kind.toLowerCase()] ?? 'control');

const isSecret = (element: AgentElement) => element.secret === true || isSecretAgentField(element.name, element.automationId);

/**
 * A name that says which one it is: not a "Delete" that stands in every row. One with look-alike letters in it may
 * stand for another thing than it seems to.
 */
function isNamed(element: AgentElement, { elements }: AgentObservation): boolean {
  const name = judgedText(element.name);
  const same = elements.filter((e) => e.kind === element.kind && judgedText(e.name).toLowerCase() === name.toLowerCase());
  return /[\p{L}\p{N}]/u.test(name) && !isDisguised(name, true) && same.length === 1;
}

/** "Name" or "Type" in a list of files: the cell belongs to a file, and its own name doesn't say which. */
const isFileCell = (element: AgentElement) => /^System\./.test(element.automationId ?? '');

/** Whether a key on this item acts on what is selected, which can be another item, or several. */
const actsOnSelection = (element: AgentElement, observation: AgentObservation) =>
  ['listitem', 'dataitem'].includes(element.kind.toLowerCase()) || agentSelectedItem({ action: 'keys', combo: 'enter' }, observation) !== undefined;

const comboLabel = (combo: string) => combo.split('+').map((key) => key.trim()).map((key) => key.charAt(0).toUpperCase() + key.slice(1)).join('+');

/** What code knows a press on this element does, or undefined when it doesn't know what the press goes to. */
function pressDoes(action: AgentAction, target: AgentElement, observation: AgentObservation): string | undefined {
  const noun = nounOf(target);
  if (action.action === 'click') return `${noun === 'item' ? 'select or open' : 'click'} the ${noun}`;
  if (action.action !== 'keys') return undefined;

  if (target.frame || (!target.editable && isAgentWholeArea(target))) return undefined;
  // What any other shortcut does depends on the app, and the check would only guess. Shift+Delete skips the Recycle Bin.
  if (!isPaste(action.combo) && !/^(?:(?:(?:ctrl|alt|shift)\+)*enter|space|delete)$/i.test(action.combo)) return undefined;
  if (isPaste(action.combo)) return `paste whatever is in the clipboard into the ${noun}`;
  const selected = actsOnSelection(target, observation);
  if (selected && target.selection !== '1 this') return undefined;
  const on = `the ${noun}${selected ? ', the only one selected' : ''}`;
  return `press ${comboLabel(action.combo)} ${target.editable ? 'in' : 'on'} ${on}`;
}

/** The step for the check. Undefined means "always show the card": nobody can tell what the step does, or to what. */
export function askedStep(action: AgentAction, observation: AgentObservation): AskedStep | undefined {
  const { risk, reasons } = agentActionVerdict(action, observation);
  if (risk === 'blocked' || risk === 'refused' || reasons.includes('unknown')) return undefined;

  const { window, elements } = observation;
  if (action.action === 'open_app') return { does: 'open the app', app: shown(action.name, APP_CHARS), window: '' };
  if (action.action === 'switch_to') {
    const other = observation.windows.find((w) => w.id === action.window);
    return other && { does: 'switch to the window of the app', app: shown(other.app, APP_CHARS), window: '' };
  }
  if (action.action !== 'click' && action.action !== 'type' && action.action !== 'keys') return undefined;

  const focused = elements.filter((e) => e.focused);
  const id = action.action === 'keys' ? undefined : action.element;
  const targets = id === undefined ? focused : elements.filter((e) => e.id === id);
  const target = targets.length === 1 ? targets[0] : undefined;
  if (!target || !isNamed(target, observation) || isFileCell(target)) return undefined;
  if (action.action !== 'click' && isSecret(target)) return undefined;

  const breaks = action.action === 'type' && /[\r\n\t\u2028\u2029\u0085\u000b\u000c]/.test(action.text);
  const does = action.action === 'type'
    ? `type text into the field${breaks ? ', with line breaks or tabs in it, which can send it' : ''}`
    : pressDoes(action, target, observation);
  if (!does) return undefined;

  // What would be sent. A button such as Send acts on the field that has the focus, so its text goes along with a click too.
  const only = focused.length === 1 ? focused[0] : undefined;
  const field = action.action === 'click' ? (only !== target && only?.editable ? only : undefined) : agentEnterField(action, observation);
  const readable = field && !isSecret(field) && !field.terminal && field.value !== undefined;
  // Enter would send a text that nobody has read.
  if (action.action === 'keys' && field && !readable) return undefined;

  const app = window.process.trim().split(/[\\/]/).pop()!.replace(/\.exe$/i, '');
  const dialog = target.context || (window.dialog ? window.title : '');
  return {
    does,
    app: shown(app, APP_CHARS),
    window: shown(window.title, NAME_CHARS),
    control: shown(target.name, NAME_CHARS),
    kind: shown(target.kind, APP_CHARS),
    ...(dialog ? { dialog: shown(dialog, NAME_CHARS) } : {}),
    ...(readable ? { field: shown(field.value, TEXT_CHARS, field.valueCut) } : {}),
    ...(action.action === 'type' ? { types: shown(action.text, TEXT_CHARS) } : {}),
  };
}

// --- The reply ------------------------------------------------------------------------------------------------------------

/** For comparing a quote: letters and digits only, without case, accents or marks, so that İ, ı and i are one letter. */
const spoken = (text: string) => judgedText(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Whether the reply is a clear yes that quotes the user. Anything else shows the card. */
export function askedReply(reply: unknown, said: string[]): boolean {
  if (typeof reply !== 'string') return false;
  const text = reply.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  // One object with two texts in it and nothing around it. JSON.parse alone would let the last of two verdicts win.
  if (!/^\{"":"","":""\}$/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\s/g, ''))) return false;
  let raw: { verdict?: unknown; words?: unknown };
  try { raw = JSON.parse(text); } catch { return false; }
  if (raw.verdict !== 'asked' || typeof raw.words !== 'string') return false;
  const words = spoken(raw.words);
  return [...words].length > 1 && said.some((entry) => spoken(entry).includes(words));
}
