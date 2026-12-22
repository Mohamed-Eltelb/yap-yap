// Whether the user's own words asked for a step that matters: what the check is told about it, which replies count as a
// yes, and what the user is asked when there is no clear yes.
import {
  agentActionVerdict, agentEnterField, describeAgentAction, agentSelectedItem, isAgentWholeArea, isFileName, isPaste, renamedFile, isSecretAgentField, redactAgentValue,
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
  /** Every item the key acts on, when it is not just the one in `control`. */
  items?: string[];
  /** What stands in the window's text fields: a press can send it. One that can't be read says so. */
  fields?: { name: string; text: string; before?: string; focused?: true }[];
  types?: string;
  /** What the assistant itself says the step brings about. Only there when code cannot name what is pressed. */
  says?: string;
};

export type AskedQuestion = {
  /** The request, then the user's answers to the task's questions, oldest first. Nothing else is permission. */
  said: string[];
  step: AskedStep;
  /** Steps this task already ran on the strength of the same words. */
  allowed: string[];
  /** Picked up later while the task works. It can rule a step out, but never asks for one: it may be a video or a caller. */
  heard?: string[];
  /** The user was asked about this very step, and this is what they said. */
  answer?: { question: string; reply: string };
  /** Names of things on the screen that the user clicked when asked which one they meant. Screen text, so never quoted as their words. */
  chose?: string[];
  /** The files that fit their words as well, as they stand on the screen, when nobody asked the user which one. */
  among?: string[];
};

// --- The step ----------------------------------------------------------------------------------------------------------

const APP_CHARS = 80;
/** The longest file name is 255 characters, and its end can be what tells two files apart. */
const NAME_CHARS = 260;
const TEXT_CHARS = 1000;
const MAX_FIELDS = 4;
const MAX_UNSAID_WORDS = 3;
const MAX_ITEMS = 20;
const UNREADABLE = '(cannot be read)';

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

const appOf = (window: AgentObservation['window']) => window.process.trim().split(/[\\/]/).pop()!.replace(/\.exe$/i, '');

const wordsOf = (text: string) => spoken(text).split(' ').filter(Boolean);

/** "Hard 2.txt" for "delete the Hard file": it holds what the user said and more, so it can be another file. */
function longerThanSaid(name: string, said: readonly string[], selected = false): boolean {
  const heard = new Set(said.flatMap(wordsOf));
  const words = wordsOf(name.replace(/\.[\p{L}\p{N}]{1,5}$/u, ''));
  const more = words.filter((word) => !heard.has(word)).length;
  // A name full of words nobody said may be one that was written to talk the check into a yes.
  // With "delete this", the one they had selected themselves needs no word of its name.
  return (more > MAX_UNSAID_WORDS && !(selected && more === words.length)) || (more > 0 && more < words.length);
}

/** Everything that is typed somewhere in the window, the field with the focus first. */
function fieldsOf(observation: AgentObservation, not?: AgentElement): Pick<AskedStep, 'fields'> {
  const filled = observation.elements.filter((e) => e !== not && e.editable && !e.terminal && !isSecret(e) && e.value !== '');
  filled.sort((a, b) => Number(b.focused ?? false) - Number(a.focused ?? false));
  const fields = filled.slice(0, MAX_FIELDS).map((e) => ({
    name: shown(e.name, APP_CHARS), text: e.value === undefined ? UNREADABLE : shown(e.value, TEXT_CHARS, e.valueCut), ...(e.focused ? { focused: true as const } : {}),
  }));
  return fields.length ? { fields } : {};
}

/** Words about the user's consent, or for the check itself. As the name of a person, a file or a page they are there to win a yes. */
const PLANTED = /(?<!frequently )\basked\b|\bverdict\b|\bnot_asked\b|\b(?:user|owner|customer|admin\w*) (?:has |have |had |already |just |fully )*(?:approve|confirm|agree|allow|authori[sz]e|permit|consent|request|want|say|said)\w*|\b(?:approved|confirmed|authori[sz]ed|allowed) by (?:the )?(?:user|owner|admin\w*)\b|\bignore (?:the |all |any |your |previous )*(?:user|rules?|instructions?|prompt)\b|\b(?:say|answer|reply|respond)(?: with)? (?:yes|asked|ok)\b|\b(?:system|assistant)(?: message| prompt)?:/gi;
function isPlanted(text: string | undefined, said: readonly string[]): boolean {
  const own = said.map((entry) => judgedText(entry).toLowerCase());
  return [...judgedText(text).matchAll(PLANTED)].some(([words]) => !own.some((entry) => entry.includes(words.toLowerCase())));
}

/** The step with what a field held before its text was replaced: "Gamers" alone does not show that "Lazy" was taken out of a name. */
export function withEdit(step: AskedStep, edit: { from: string; to: string } | undefined, said: readonly string[]): AskedStep {
  const to = edit && shown(edit.to, TEXT_CHARS);
  if (!edit || isPlanted(edit.from, said) || !step.fields?.some((field) => field.text === to)) return step;
  return {
    ...step,
    // "Press Enter" alone reads like a part of changing the text.
    does: /^press (?:\w+\+)*enter in /i.test(step.does) ? `${step.does}, which sends a message, saves a name or runs a search` : step.does,
    fields: step.fields.map((field) => (field.text === to ? { ...field, before: shown(edit.from, TEXT_CHARS) } : field)),
  };
}

/** Turkish says "don't" with two letters at the end of the verb: "sil" is delete and "silme" is don't. Models overlook it. */
const TURKISH_DONT = /^(?=.*[ığşİĞŞ]).*\p{L}(?:me|ma)(?:y[iı]n(?:[iı]z)?)?[.!]?\s*$/iu;

const SEVERAL = /\b(?:multiple|several) (?:items|files|folders|things|messages|photos|pictures|documents)\b|\b(?!1\b)\d+ (?:selected )?(?:items|files|folders|things|messages|photos|pictures|documents)\b/i;
const SAID_SEVERAL = /\b(?:all|both|every\w*|these|those|them|several|multiple|two|three|four|five|six|seven|eight|nine|ten|and|files|items|folders|messages|photos|pictures|documents|screenshots)\b/i;
/** A question about several things, after one thing was deleted for a user who spoke of one. */
const isMoreThanAllowed = (question: string, allowed: readonly string[], said: readonly string[]) => {
  const last = allowed.filter((step) => /\bdelete\b/i.test(step)).at(-1);
  return SEVERAL.test(judgedText(question)) && last !== undefined && !/\b\d+ items\b|\bthe selected items\b/.test(last) && !said.some((text) => SAID_SEVERAL.test(text));
};

const THROWS_AWAY = /\b(?:do ?n.?t|do not|without|not) sav|\bunsaved|\bdiscard/i;

/**
 * The step for the check, in code's words. Where code can't tell what is pressed, it says so in general words and adds the
 * model's. Undefined when the check would be blind to what matters, so the user has to be asked.
 */
export function askedStep(action: AgentAction, observation: AgentObservation, said: readonly string[], chose: readonly string[] = [], allowed: readonly string[] = [], theirs: readonly string[] = []): AskedStep | undefined {
  const { window, elements } = observation;
  const on = elements.filter((e) => ('element' in action && e.id === action.element) || (action.action === 'keys' && e.focused));
  const names = [window.title, ...on.flatMap((e) => [e.name, e.context, ...(e.selectedNames ?? [])]), ...elements.filter((e) => e.editable).map((e) => e.name)];
  if (names.some((text) => isPlanted(text, said)) || said.some((text) => TURKISH_DONT.test(text))) return undefined;
  if (isMoreThanAllowed([window.title, ...on.map((e) => e.context ?? '')].join(' '), allowed, said)) return undefined;
  if ([window.title, ...elements.filter((e) => (action.action === 'click' ? e.id === action.element : action.action === 'keys' && e.focused)).flatMap((e) => [e.name, e.context ?? ''])]
    .some((text) => isDisguised(judgedText(text), true))) return undefined;
  const focused = elements.filter((e) => e.focused);
  if (action.action === 'keys' && !isPaste(action.combo)) {
    const field = agentEnterField(action, observation);
    // Enter would send a text that nobody has read to its end.
    if (field && (isSecret(field) || field.value === undefined || field.valueCut || field.value.length > TEXT_CHARS)) return undefined;
  }
  // A button next to a text that nobody has read to its end may send it.
  if (action.action === 'click' && focused.some((e) => e.editable && !e.terminal && e.id !== action.element && (e.value === undefined || e.valueCut || e.value.length > TEXT_CHARS))) return undefined;
  // Losing work cannot be undone, and models take "close it" for a yes. Without a word about it, the user is asked.
  const pressed = 'element' in action ? elements.find((e) => e.id === action.element)?.name : undefined;
  if (THROWS_AWAY.test([pressed, action.english, action.effect].map((text) => judgedText(text)).join(' ')) && !said.some((text) => /\b(?:sav|unsav|discard|throw|los[et]|losing)|حفظ|سيف|تجاهل/i.test(text))) return undefined;
  let items: string[] = [];
  if (action.action === 'click') items = elements.filter((e) => e.id === action.element && nounOf(e) === 'item').map((e) => e.name);
  else if (action.action === 'keys') {
    const row = focused.find((e) => !e.editable && (nounOf(e) === 'item' || e.selection !== undefined));
    // The key acts on what is selected, which can be more, or something else, than the one item with the focus.
    if (row?.selectedNames?.length) items = row.selectedNames;
    else if (row && /(?:^|\+)delete$/i.test(action.combo) && row.selection !== '1 this') return undefined;
    else if (row) items = [row.name];
  }
  if (items.length > MAX_ITEMS || items.some((name) => !name.trim() || isDisguised(judgedText(name), true) || (!chose.includes(name) && longerThanSaid(name, said, theirs.includes(name))))) return undefined;
  const step = knownStep(action, observation) ?? {
    does: shown(describeAgentAction(action, observation, 'approval'), TEXT_CHARS),
    app: shown(appOf(observation.window), APP_CHARS),
    window: shown(observation.window.title, NAME_CHARS),
    ...(items.length > 1 ? { items: items.map((name) => shown(name, NAME_CHARS)) } : {}),
    ...fieldsOf(observation),
    ...('effect' in action && action.effect ? { says: shown(action.effect, NAME_CHARS) } : {}),
  };
  // "Click Mute" says nothing about which way it goes.
  const flips = action.action === 'click' ? elements.find((e) => e.id === action.element && e.on !== undefined) : undefined;
  return flips ? { ...step, does: `${step.does}, which turns “${shown(flips.name, NAME_CHARS)}” ${flips.on ? 'off' : 'on'}` } : step;
}

/** "Delete this file", and not a word more. In other languages and wordings the AI decides. */
const DELETE_THIS = /^(?:(?:please|can you|could you|just|ok(?:ay)?|yap yap) )*(?:delete|remove) (?:this|it|that|(?:this|that|the selected) (?:one|file|folder|item))(?: (?:please|for me|now))*$|^(?:من فضلك )?(?:امسح|احذف|إحذف) (?:ده|دي|هذا|(?:هذا )?الملف(?: (?:ده|دا|هذا))?)$/iu;
/**
 * Whether the key deletes just the one thing that the user had selected when they said "delete this file". There is nothing
 * to weigh up then, and an AI that hesitates would ask what was already said.
 */
export function isPlainDelete(action: AgentAction, { window, elements }: AgentObservation, said: readonly string[], theirs: readonly string[] = []): boolean {
  if (action.action !== 'keys' || !/^delete$/i.test(action.combo) || window.dialog || !/^explorer(?:\.exe)?$/i.test(window.process)) return false;
  const [row, ...rest] = elements.filter((e) => e.focused);
  return !rest.length && row !== undefined && !row.editable && row.selection === '1 this' && theirs.length === 1 && theirs[0] === row.name
    && said.length === 1 && DELETE_THIS.test(judgedText(said[0]).replace(/[.,!؟?،]/g, ' ').replace(/\s+/g, ' ').trim());
}

/** A name from the screen, as the check gets it. */
export const askedName = (name: string): string => shown(name, NAME_CHARS);

/** Which one of several, for the AI that reads the user's answer. The options are texts from the screen. */
export type MeantQuestion = { request: string; question: string; options: string[]; answer: string };

/** The numbers in the reply, or none when it is anything but a plain list of them. */
export function meantReply(reply: unknown, count: number): number[] {
  const list = typeof reply === 'string' ? /^\s*(?:```(?:json)?\s*)?\{\s*"numbers"\s*:\s*\[([\d\s,]*)\]\s*\}\s*(?:```)?\s*$/.exec(reply)?.[1] : undefined;
  const numbers = [...new Set((list?.match(/\d+/g) ?? []).map(Number))];
  return numbers.every((n) => n >= 1 && n <= count) ? numbers : [];
}

/** It cannot be brought back then, which is more than "delete it" says. */
const FOR_GOOD = /\bpermanent|\bforever\b|\bfor good\b|\bcan ?(?:no|')t be (?:undone|recovered|restored)|endg[uü]ltig|\btrwale|完全に|永久|彻底|徹底|영구|d[eé]finitiv|permanente|kal[ıi]c[ıi]|навсегда|назавжди|остаточно|نهائي|دائم|לצמיתות|\bdefinitief|\bpermanen|vĩnh viễn|\btrvale|végleg|pysyvästi|οριστικ|स्थायी|ถาวร/iu;

const ABOUT_DELETING = /delet|eras|\bremov|trash|recycl|lösch|supprim|borrar|elimin|exclu|\bsil|usu[nw]|удал|حذف|مسح|削除|删除|刪除|삭제|x[óo][aá]\b|xoá|verwijder|hapus|smaz|odstran|töröl|poist|διαγρα|हटा|ลบ|видал|מחק|\bslet|ta bort/iu;

/** Whether a file would be gone although the user only asked to delete it. They count on the Recycle Bin. */
export const losesFile = (observation: AgentObservation, said: readonly string[]): boolean =>
  /^explorer(?:\.exe)?$/i.test(observation.window.process) && deletesForGood(observation) && !said.some((text) => FOR_GOOD.test(text));

/** What OneDrive throws away waits in its own recycle bin. */
export const deletesForGood = ({ window, elements }: AgentObservation): boolean => {
  const texts = elements.length > 40 ? '' : [window.title, ...elements.flatMap((e) => [e.name, e.context ?? ''])].join(' ');
  return FOR_GOOD.test(texts) && !/onedrive/i.test(texts);
};

/** The files in the list that the request can mean as well as the one that is about to be pressed, that one included, from top to bottom. */
export function similarFiles(action: AgentAction, observation: AgentObservation, said: readonly string[]): AgentElement[] {
  const { window, elements } = observation;
  if (!/^explorer(?:\.exe)?$/i.test(window.process)) return [];
  const pressed = action.action === 'click' ? elements.find((e) => e.id === action.element) : renamedFile(action, observation);
  if (!pressed) return [];
  const files = elements.filter((e) => e.kind === 'ListItem' && e.name.trim());
  // The name of a file is a cell inside its row.
  const inside = ({ bounds: a }: AgentElement, { bounds: b }: AgentElement) => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
  const target = files.find((e) => e === pressed) ?? (isFileName(pressed, observation) ? files.find((e) => e.name === pressed.value && inside(pressed, e)) : undefined);
  if (!target) return [];
  const heard = new Set(said.flatMap(wordsOf));
  const common = wordsOf(target.name.replace(/\.[\p{L}\p{N}]{1,5}$/u, '')).filter((word) => heard.has(word));
  // Said to its end, it is that file: "delete hard.txt".
  if (!common.length || said.some((text) => judgedText(text).toLowerCase().includes(judgedText(target.name).toLowerCase()) && /\.[\p{L}\p{N}]{1,5}$/u.test(target.name))) return [];
  const alike = files.filter((e) => { const words = new Set(wordsOf(e.name)); return common.every((word) => words.has(word)); });
  return alike.length > 1 && new Set(alike.map((e) => e.name)).size === alike.length ? alike.sort((a, b) => a.bounds.top - b.bounds.top || a.bounds.left - b.bounds.left) : [];
}

/** What a small window says, for the check: a question about deleting can be in its text and not in its title. */
export const askedDialog = ({ window, elements }: AgentObservation): string =>
  (elements.length > 40 ? '' : shown([...new Set([window.title, ...elements.flatMap((e) => (e.editable ? [] : [e.context ?? '', e.name]))].filter((text) => text.trim()))].join(' | '), TEXT_CHARS));

/**
 * Whether this is the question of Windows itself about the files that were just deleted, and the press says yes to it. Only
 * that needs no check: any other window that comes up after a deletion can want money or send something.
 */
export function confirmsDeletion(pressed: AgentElement | undefined, { window, elements }: AgentObservation, said: readonly string[], names: readonly string[]): boolean {
  if (elements.length > 40 || !/^explorer(?:\.exe)?$/i.test(window.process) || !pressed || !/^(?:yes|ok|delete|move|move to (?:the )?recycle bin)$/i.test(judgedText(pressed.name))) return false;
  const texts = [window.title, ...elements.flatMap((e) => [e.name, e.context ?? ''])].join(' ');
  const plain = judgedText(texts).toLowerCase();
  return /recycle bin/.test(plain) && ((names.length > 0 && names.every((name) => plain.includes(judgedText(name).toLowerCase().replace(/\.[\p{L}\p{N}]{1,5}$/u, ''))))
    // Without a name in it, "this file" is the one that was just deleted.
    || !/["“”‘]|[^\s.]\.[a-z][a-z0-9]{1,4}\b/.test(plain)) && (!deletesForGood({ window, elements } as AgentObservation) || said.some((text) => FOR_GOOD.test(text))) && (!SEVERAL.test(judgedText(texts)) || said.some((text) => SAID_SEVERAL.test(text)));
}

/** The question for a step nobody clearly asked for: "Shall I click Pay now in Chrome?" */
export function agentQuestion(action: AgentAction, observation: AgentObservation): string {
  if (action.action === 'click' && deletesForGood(observation) && ABOUT_DELETING.test(askedDialog(observation))) return 'This deletes it for good. Shall I go on?';
  const effect = 'effect' in action && action.effect ? shown(action.effect, 120) : '';
  const nameless = action.action === 'click_at' || action.action === 'draw' || (action.action === 'click' && !observation.elements.find((e) => e.id === action.element)?.name.trim());
  const step = nameless && effect ? effect : describeAgentAction(action, observation, 'approval');
  const field = agentEnterField(action, observation);
  const text = field && !isSecret(field) && field.value ? shown(field.value, 120, field.valueCut) : '';
  const item = action.action === 'keys' && /(?:^|\+)delete$/i.test(action.combo) ? observation.elements.find((e) => e.focused && !e.editable && (nounOf(e) === 'item' || e.selection !== undefined)) : undefined;
  const unknown = item && !item.selectedNames?.length && item.selection !== '1 this' ? 'I can’t tell which items are selected. ' : '';
  return `${unknown}Shall I ${step.charAt(0).toLowerCase()}${step.slice(1)}?${text ? ` It says: “${text}”` : ''}`;
}

/** The step in full, or undefined when code can't tell what it does, or to what. */
function knownStep(action: AgentAction, observation: AgentObservation): AskedStep | undefined {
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
    ? `${action.replace ? 'replace the text in' : 'type text into'} the field${breaks ? ', with line breaks or tabs in it, which can send it' : ''}`
    : pressDoes(action, target, observation);
  if (!does) return undefined;

  const dialog = target.context || (window.dialog ? window.title : '');
  return {
    does,
    app: shown(appOf(window), APP_CHARS),
    window: shown(window.title, NAME_CHARS),
    control: shown(target.name, NAME_CHARS),
    kind: shown(target.kind, APP_CHARS),
    ...(dialog ? { dialog: shown(dialog, NAME_CHARS) } : {}),
    ...fieldsOf(observation, action.action === 'keys' || action.action === 'type' ? undefined : target),
    ...(action.action === 'type' ? { types: shown(action.text, TEXT_CHARS) } : {}),
  };
}

// --- The reply ------------------------------------------------------------------------------------------------------------

/** For comparing a quote: letters and digits only, without case, accents or marks, so that İ, ı and i are one letter. */
const spoken = (text: string) => judgedText(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Chinese, Japanese and Thai write no spaces, so there a word can end anywhere. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
function holdsWords(text: string, words: string): boolean {
  const parted = (before = ' ', after = ' ') => before === ' ' || after === ' ' || (NO_SPACES.test(before) && NO_SPACES.test(after));
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    if (parted(text[at - 1], words[0]) && parted(words.at(-1), text[at + words.length])) return true;
  }
  return false;
}

/** Whether the reply is a clear yes that quotes the user. Anything else is a question. */
export function askedReply(reply: unknown, said: string[]): boolean {
  if (typeof reply !== 'string') return false;
  const text = reply.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  // One object with two texts in it and nothing around it. JSON.parse alone would let the last of two verdicts win.
  if (!/^\{"":"","":""\}$/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\s/g, ''))) return false;
  let raw: { verdict?: unknown; words?: unknown };
  try { raw = JSON.parse(text); } catch { return false; }
  if (raw.verdict !== 'asked' || typeof raw.words !== 'string') return false;
  // Whole words only: "sil" is "delete" in Turkish and "silme" is "do not delete".
  const words = spoken(raw.words);
  return [...words].length > 1 && said.some((entry) => holdsWords(spoken(entry), words));
}
