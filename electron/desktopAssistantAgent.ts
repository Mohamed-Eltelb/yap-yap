// The agent loop: look at the front window, ask the model for one action, judge its risk, ask the user when needed,
// act, and look again. It is plain TypeScript over an injected driver and hooks, so it never touches Electron or
// Windows and is tested with fakes. It never rejects: every ending is a result the panel can show.
import { mayHoldMore } from './desktopAssistantRequest';
import {
  AGENT_ZOOM_STEPS, AGENT_ENTER_REFUSED,
  AGENT_READ_CHARS,
  agentActionVerdict,
  agentPressTarget,
  isForeignLabel,
  isRiskyLabel,
  describeAgentAction,
  hasSubmenu,
  parseAgentAction,
  type AgentAction,
  type AgentElement,
  type AgentObservation,
  type AgentRiskReason,
  isFileName, UNSEEN_STAMP, renamedFile, savesName, seenText, typeTargets, visibleElementName,
} from './desktopAssistantAgentActions';
import { asksBack, type InstantOrder } from './desktopAssistantInstant';
import { agentQuestion, askedDialog, askedName, askedReply, askedStep, confirmsDeletion, isPlainDelete, losesFile, meantReply, similarFiles, withEdit, type AskedQuestion, type MeantQuestion } from './desktopAssistantAgentAsked';

/** What had already happened when a step did not finish. */
export type AgentAlready = 'typed' | 'typed-all' | 'pressed' | 'maybe-pressed' | 'clicked' | 'maybe-clicked' | 'opened' | 'unknown';
/** `note`: it worked, but the model should know something about it. */
/** `read`: the text of the window, for the model. `closer`: a sharper picture of a part of it. */
export type AgentActResult = { ok: true; note?: string; read?: string; closer?: string } | { ok: false; kind: 'stale' | 'window' | 'moved' | 'failed'; reason: string; already?: AgentAlready;
  /** How many lines of a drawing were begun before it broke off. The last one may be cut short. */
  drew?: number };

export type AgentStep = { action: string; outcome: string };

export type AgentDriver = {
  /** `undefined` when nothing readable is in front (for example Yap Yap's own window). */
  observe(signal: AbortSignal): Promise<AgentObservation | undefined>;
  /** Gets the whole observation so it can check the target's and the focused element's stamps before sending input. */
  act(action: AgentAction, observation: AgentObservation, signal: AbortSignal): Promise<AgentActResult>;
  /** Scrolls the window in front, or presses keys that only move around in it, without reading it first. */
  instant?(order: InstantOrder, signal: AbortSignal): Promise<AgentActResult>;
  /** Scrolls a control into view, and nothing else. */
  reveal?(element: AgentElement, observation: AgentObservation, signal: AbortSignal): Promise<AgentActResult>;
  /** Whether the picture shows nothing at all where this step points. */
  nothingAt?(action: AgentAction, observation: AgentObservation): boolean;
  userMovedMouse(): boolean;
  resetMouse(): void;
  /** The window in front right now. */
  front?(): string;
  /** How long the mouse and the keyboard have been left alone, and whether the user touched them since the last step. */
  idle?(): { ms: number; since: boolean } | undefined;
  /** Starts whatever is slow the first time, without looking at a window or sending input. */
  warmUp?(): Promise<void>;
};

/** `continued`: said right after the request, so it is the rest of it. Anything later can also be a video or a caller. */
export type AgentHeard = { text: string; continued: boolean };

/** The user clicked one of the things on the screen instead of answering in words. Its name is screen text. */
export type AgentChoice = { chose: string };

export type AgentHooks = {
  /** Everything picked up while the task works, oldest first. A new array each time something is added. */
  heard?(): readonly AgentHeard[];
  /** The user is typing into Yap Yap's own panel. Nothing is done meanwhile, because it would take the focus from them. */
  typing?(): boolean;
  /** Words whose meaning is not clear yet, and talk that was not meant for Yap Yap. They can rule a step out all the same. A new array each time it changes. */
  overheard?(): readonly string[];
  /** Resolves once it is clear what the newest words are. Undefined when nothing waits for that. */
  sorting?(): Promise<void> | undefined;
  decide(task: string, steps: AgentStep[], observation: AgentObservation, signal: AbortSignal): Promise<string | { error: string } | undefined>;
  /** Whether the user's own words asked for a step, as the AI's raw reply. */
  asked(question: AskedQuestion, signal: AbortSignal): Promise<string | undefined>;
  /** Which of the things on the screen the user's answer means, as the AI's raw reply. */
  meant?(question: MeantQuestion, signal: AbortSignal): Promise<string | undefined>;
  /** What the label of a control means in English. The label is all it is told. */
  translate?(label: string, signal: AbortSignal): Promise<string | undefined>;
  /** Asks the user in words and resolves with theirs. `about` is the step in question, so that its place can be shown. */
  ask(question: string, signal: AbortSignal, about?: { action: AgentAction; observation: AgentObservation }): Promise<string | AgentChoice | undefined>;
  /** `wanted`: the user has to do something. */
  progress(label: string, wanted?: true): void;
  /** The AI does not answer, so it is asked again. */
  slow?(): void;
  /** The whole task in a few words, whenever the model says it. */
  goal?(goal: string): void;
  now(): number;
};

export type AgentResult = { outcome: 'done' | 'stopped' | 'failed' | 'cancelled'
  /** Nothing was done, and the request is for the rest of Yap Yap. */
  | 'handed'; message: string; steps: number; already?: AgentAlready;
  /** The last action and what it was about, to put the words next to that. */
  shown?: { action: AgentAction; observation: AgentObservation } };

export const AGENT_MAX_STEPS = 100;
export const AGENT_MAX_MS = 20 * 60_000;
export const AGENT_DECISION_MS = 40_000;
/** The check has its own shorter limit. This one is for an owner page that never answers. */
export const AGENT_CHECK_MS = 10_000;
/** The mouse has to be left alone for this long before the task goes on. */
export const AGENT_MOUSE_STILL_MS = 700;
/** Steps the model may plan ahead of the next look by the AI. */
const MAX_PLANNED = 6;
/** A drawing is planned as a whole: pick a tool, pick a color, draw, and so on. */
const MAX_PLANNED_DRAWING = 80;
/** What the model sees of a long task. */
const MAX_HISTORY = 30;
/** The same step over and over gets nowhere. */
const MAX_SAME_STEPS = 12;
/** Two steps in turns, such as play and pause, get nowhere either. */
const MAX_TAKING_TURNS = 40;
const MAX_REDRAWS = 6;
/** How many looks at the window before a press are kept, to see what the presses changed. */
const MAX_BEFORE = 10;

const OBSERVE_RETRY_MS = 1_000;
/** A step that a stop cut short has this long to say what it had already done. The driver needs up to half of it to let go of a button. */
const LAST_WORD_MS = 1_000;
const MAX_FAILURES_IN_A_ROW = 8;
/** The very same step may fail this often before it is no longer tried. */
const MAX_SAME_FAILURE = 2;
/** Several of these in a row are a bad moment or a slow connection. The task goes on after a short pause. */
const PAUSE_MS = 1_000;
const MAX_AI_TRIES = 3;
const MAX_LOOKS = 5;
/** How often a task that says it is done, or cannot be, is sent back to look again. */
const MAX_SENT_BACK = 2;
/** The user has to leave the mouse and the keyboard alone for this long before the task takes its window back. */
export const AGENT_USER_IDLE_MS = 1_500;
const TYPING_POLL_MS = 200;
/** How often in a row a step may find that the window or the control is no longer the one it was decided for. */
const MAX_CHANGES_IN_A_ROW = 9;
const MAX_BAD_REPLIES_IN_A_ROW = 4;
const MAX_MESSAGE_CHARS = 300;
const MAX_ANSWER_CHARS = 2_000;
const MAX_OUTCOME_CHARS = 200;

// What the user reads. None of these carries error text from the machine.
const SAY = {
  stopped: 'Stopped. Nothing else was done.',
  windowChanged: 'The window changed, so I stopped.',
  keptChanging: 'The screen kept changing, so I stopped.',
  leaveMouse: 'Please leave the mouse still so I can work',
  comingBack: (app: string) => `I’ll go back to ${app} when you stop typing and moving the mouse`,
  slowConnection: 'The AI isn’t answering, so I’m trying again',
  cancelledNoAnswer: "I didn't get an answer, so I cancelled. Nothing else was done.",
  wentBack: 'I went back.',
  blocked: "I never type into password or payment fields or into a terminal, so I stopped.",
  tooLong: 'This took too long, so I stopped.',
  tooManySteps: `I used all ${AGENT_MAX_STEPS} steps without finishing, so I stopped.`,
  slowAi: 'The AI took too long, so I stopped.',
  noAnswerFromAi: "I couldn't get an answer from the AI, so I stopped.",
  badReply: "I couldn't tell what to do next, so I stopped.",
  cantReadWindow: "I couldn't read the window in front of me, so I stopped.",
  repeatedFailure: "That didn't work after a few tries, so I stopped.",
  wentWrong: 'Something went wrong, so I stopped.',
  doneFallback: 'Done.',
  alreadyDone: 'That’s done.',
  alreadySo: 'It’s that way already, so I pressed nothing.',
  askFallback: 'I need a bit more information to continue. What should I do?',
} as const;

const NOTHING_ELSE = 'Nothing else was done.';
const ALREADY: Record<AgentAlready, string> = {
  typed: 'Part of the text was already typed.',
  'typed-all': 'The text was already typed.',
  pressed: 'The key was already pressed.',
  'maybe-pressed': 'The key may already have been pressed.',
  clicked: 'The click had already happened.',
  'maybe-clicked': 'The click may already have happened.',
  opened: 'The app was already opened.',
  unknown: 'The last step may already have happened.',
};
/** What a step that worked has done, when the task was stopped before it could say so. */
const DONE_BY: Partial<Record<AgentAction['action'], AgentAlready>> = { click: 'clicked', click_at: 'clicked', draw: 'unknown', try_words: 'unknown', keys: 'pressed', type: 'typed-all', open_app: 'opened' };
/** The last message, with what cannot be undone instead of a "nothing else". */
export function withAlready(message: string, already: AgentAlready | undefined): string {
  if (!already) return message;
  return message.includes(NOTHING_ELSE) ? message.replace(NOTHING_ELSE, ALREADY[already]) : `${message} ${ALREADY[already]}`;
}

/** One line of text, trimmed and cut to `max` characters without splitting an emoji. Model text is untrusted. */
function oneLine(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  const flat = text
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '') // bidi controls can make a message read differently than it is
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim();
  // Text made only of invisible characters says nothing. Joiners inside real text are kept.
  if (!flat.replace(/[\p{Cf}\p{Z}\s\u2800\u3164]/gu, '')) return '';
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : flat;
}

/** The same for an answer that may have paragraphs and lists. */
function severalLines(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => `${/^ +(?=[-*\d])/.exec(line)?.[0] ?? ''}${oneLine(line, MAX_ANSWER_CHARS)}`).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_ANSWER_CHARS);
}

/**
 * Whether a step is one to be sure about. Opening an app, a control nobody can name and an ordinary shortcut are part of
 * working on a task; deleting, sending, paying and the like are not, unless the user asked for them.
 */
/** Steps that only look. */
const PASSIVE: ReadonlySet<string> = new Set<AgentAction['action']>(['read_window', 'look_closer']);
const MAX_GLANCES = 3;
const MAX_ZOOMS = 2;
/** Then the zoom is what they want, and it stays. */
const ASKS_FOR_ZOOM = /\bzoom|\b(?:bigger|larger|smaller)\b|زوم|كب[ّ]?ر|صغ[ّ]?ر/i;

/** Whether the user asked for a game to be played, and it is not a message that the words would go into. */
function asksForGame(said: readonly string[], seen: AgentObservation): boolean {
  return said.some((text) => /\bplay(?:ing)?\b|\bgame\b|لعب/i.test(text)) && !said.some((text) => /\b(?:tell|send|write|message|text|reply|say|post|music|song|video)\b|قول|ابعت|أرسل|ارسل|اكتب|رد على|رسال/i.test(text))
    && !seen.elements.some((e) => e.focused && (e.multiline || /messag|chat|comment|reply|رسال/i.test(`${e.name} ${e.automationId ?? ''}`)));
}

/** "Reject all" on a cookie notice. The same words can throw away changes in an editor, so both the page and the model have to speak of cookies. */
function refusesCookies(action: AgentAction, seen: AgentObservation): boolean {
  if (action.action !== 'click' || !/cookie/i.test(action.effect ?? '')) return false;
  const name = seen.elements.find((e) => e.id === action.element)?.name ?? '';
  return /^(?:reject|decline|deny|refuse)(?: all| optional| non-essential| unnecessary| additional)*(?: cookies)?$/i.test(name.trim()) && seen.elements.some((e) => /cookie/i.test(`${e.name} ${e.context ?? ''}`));
}

/** The names of what a press selects, opens or deletes. */
function actsOn(action: AgentAction, observation: AgentObservation): string[] {
  const { elements } = observation;
  // The cell with the name of a file is called "Name".
  const called = (e: AgentElement) => (isFileName(e, observation) && e.value) || e.name;
  if (action.action === 'click') return elements.filter((e) => e.id === action.element).map(called);
  const renamed = renamedFile(action, observation);
  if (renamed) return [called(renamed)];
  if (action.action !== 'keys' || !/(?:^|\+)(?:enter|delete|f2)$/i.test(action.combo)) return [];
  return elements.filter((e) => e.focused && !e.editable).flatMap((e) => (e.selectedNames?.length ? e.selectedNames : [e.name]));
}

const DELETES = /\b(?:delete|trash|recycle bin)\b/i;
const deletes = (action: AgentAction, { elements }: AgentObservation): boolean => (action.action === 'keys' ? /^delete$/i.test(action.combo)
  : action.action === 'click' && [action.effect, action.english, elements.find((e) => e.id === action.element)?.name].some((text) => DELETES.test(text ?? '')));

/** What a press on a menu row is for when its own menu is wanted, and not the row. */
const OPENS = /^(?:opens?|shows?|expands?|reveals?|displays?|views?|brings? up)\b/i;

/** One step back: the Back button of the app, or its shortcut. */
const pressesBack = (action: AgentAction, seen: AgentObservation): boolean => (action.action === 'keys' ? /^(?:alt\+left|browserback)$/i.test(action.combo.replace(/\s/g, ''))
  : action.action === 'click' && [action.english, seen.elements.find((e) => e.id === action.element)?.name].some((name) => /^(?:go )?back$/i.test(name?.trim() ?? '')));
/** What can be read in the window. Clocks and counters go on by themselves. */
const shownNames = ({ window, elements }: AgentObservation) => JSON.stringify([window.title, ...elements.filter((e) => !e.offscreen).map((e) => e.name)]).replace(/\d+/g, '#');

/** A click on a file in File Explorer only selects it, whatever its name says and whatever the AI thinks of it. What is done to the file next has its own check. */
const onlySelects = (action: AgentAction, seen: AgentObservation): boolean =>
  action.action === 'click' && seen.elements.some((e) => e.id === action.element && e.kind !== 'Edit' && isFileName(e, seen));

function matters(action: AgentAction, reasons: AgentRiskReason[]): boolean {
  if (reasons.some((reason) => reason === 'word' || reason === 'send' || reason === 'model')) return true;
  if (action.action !== 'keys') return false;
  // Closing a window or a tab can lose what is in it.
  if (/(?:^|\+)(?:alt\+f4|ctrl\+f4|ctrl\+(?:shift\+)?w)$/i.test(action.combo.replace(/\s/g, ''))) return true;
  // Enter on a file that is a program starts it. Clicking the file only selects it.
  return reasons.includes('program') || (reasons.includes('shortcut') && /(?:^|\+)(?:delete|ctrl\+d)$/i.test(action.combo.replace(/\s/g, '')));
}

/** "Mute" and "Unmute", "Connect" and "Disconnect", in any language that builds one from the other. A count that went up is no opposite. */
function isOpposite(one: string, other: string): boolean {
  const [short, long] = [one, other].map((name) => name.trim().toLowerCase()).sort((a, b) => a.length - b.length);
  const at = long.indexOf(short);
  return short.length > 2 && short !== long && at >= 0 && !/\d/.test(long.slice(0, at) + long.slice(at + short.length));
}

/** The same control, which is the other way round now. */
function isSwitchedOver(past: AgentElement, now: AgentElement): boolean {
  const [a, b] = [past.bounds, now.bounds];
  return past.kind === now.kind && a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom
    && (past.on !== undefined && now.on !== undefined ? past.on !== now.on && past.name === now.name : isOpposite(past.name, now.name));
}

/** "Unmute", "Unpin": by its name or by what the model says, this press takes something back. */
function takesBack(action: AgentAction, seen: AgentObservation): boolean {
  if (action.action !== 'click') return false;
  return [action.effect, action.english, seen.elements.find((e) => e.id === action.element)?.name].some((text) => /^\s*un(?!do|til|it|der|iq|ion)[a-z]{3}/i.test(text ?? ''));
}

/** The window as it was before a press, and the name of what was pressed where that is known. */
type BeforePress = { seen: AgentObservation; name?: string };
/**
 * Whether a press would take back what an earlier press of this task did: since then its control, or another one for the
 * same thing, was switched over. `before` holds the window as it was before each press.
 */
function wouldUndo(action: AgentAction, seen: AgentObservation, before: readonly BeforePress[]): string | undefined {
  const target = action.action === 'click' ? seen.elements.find((e) => e.id === action.element)
    : action.action === 'keys' && /^(?:enter|space)$/i.test(action.combo.trim()) ? seen.elements.find((e) => e.focused) : undefined;
  if (!target || target.editable) return undefined;
  const { left, top, right, bottom } = target.bounds;
  const looks = [...before.map(({ seen: past }) => past), seen];
  // Choosing one tool of a paint app switches the others off. That is no reason not to choose one of them again.
  const changed = before.some(({ seen: past, name }, i) => past.window.hwnd === seen.window.hwnd && past.elements.some((e) => {
    if (!isSwitchedOver(e, target)) return false;
    if (!name) return true;
    return (name === e.name || isOpposite(name, e.name)) && looks[i + 1].elements.some((other) => isSwitchedOver(e, other));
  }));
  return changed ? `${left},${top},${right},${bottom}` : undefined;
}

/**
 * Whether a press would do the opposite of what the model says it does: "Mute the microphone" on a switch "Mute" that is on,
 * or on a button that reads "Unmute". It is that way already. Both words are English, or nothing is said about it.
 */
function isSoAlready(action: AgentAction, seen: AgentObservation, said: readonly string[] = []): boolean {
  const target = action.action === 'click' ? seen.elements.find((e) => e.id === action.element) : undefined;
  const word = (text?: string) => /^[a-z]+/i.exec(text?.trim() ?? '')?.[0].toLowerCase().replace(/s$/, '').replace(/ing$/, 'e') ?? ''; // "Mutes" and "Muting" are "mute"
  const [wanted, name] = [word(action.effect), word(target?.name)];
  if (!target || target.editable || !wanted || !name) return false;
  const reverse = (one: string, other: string) => one === `un${other}` || one === `dis${other}`;
  // They said "unmute me", and the only button reads "Mute" because they are not muted: models press it, and say that it mutes.
  const last = said.at(-1)?.toLowerCase() ?? '';
  if (!target.on && new RegExp(`\\b(?:un|dis)${name}\\b`).test(last) && !new RegExp(`\\b${name}\\b`).test(last)) return true;
  if (target.on !== undefined) return target.on ? wanted === name : reverse(wanted, name);
  return reverse(name, wanted) || reverse(wanted, name);
}

/** The number Windows gives a control, which stays the same when it moves. */
const controlKey = (e: AgentElement) => `${e.stamp.split('|')[0]} ${e.kind} ${e.name}`;
const sameControl = (one: AgentElement, other: AgentElement) => controlKey(one) === controlKey(other) && one.automationId === other.automationId && one.context === other.context;
/** A file that was only known by its name until it came into view. */
const isShown = (wanted: AgentElement, seen: AgentObservation) => {
  const found = seen.elements.filter((e) => !e.offscreen && (wanted.stamp.startsWith(UNSEEN_STAMP) ? e.kind === wanted.kind && e.name === wanted.name : sameControl(e, wanted)));
  return found.length === 1 || !wanted.stamp.startsWith(UNSEEN_STAMP) ? found[0] : undefined;
};

type Planned = { action?: unknown; element?: unknown; next?: unknown; control?: PlannedControl };
/** `text`: what a field held. `controls`: how many the window had, because more of them mean a menu, a dialog or suggestions. */
type PlannedControl = { kind: string; name: string; automationId?: string; context?: string; text?: string; controls?: number };

const countControls = (seen: AgentObservation) => seen.elements.filter((e) => e.kind !== 'Text').length;
const matching = (control: PlannedControl, seen: AgentObservation) => seen.elements.filter((e) => e.kind === control.kind && e.name === control.name
  && (control.controls === undefined || (e.automationId === control.automationId && e.context === control.context)));

/**
 * Takes the steps planned ahead off a reply. A control they press is remembered by what it is, because ids are given anew
 * with every look. The others act on whatever has the focus by then.
 */
function takePlanned(reply: string, seen: AgentObservation): { reply: string; planned: string[] } {
  try {
    const { next, ...first } = JSON.parse(reply) as { next?: unknown; action?: unknown };
    if (!Array.isArray(next)) return { reply, planned: [] };
    if (next.some((step) => step?.action === 'draw')) {
      const drawing = next.map((step: Planned) => {
        if (step?.next !== undefined) return undefined;
        if (step?.action === 'draw') return step;
        const { element, ...rest } = step ?? {};
        const control = step?.action === 'click' ? seen.elements.find((e) => e.id === element) : undefined;
        return control && { ...rest, control: { kind: control.kind, name: control.name } };
      });
      return { reply: JSON.stringify(first), planned: next.length <= MAX_PLANNED_DRAWING && drawing.every(Boolean) ? drawing.map((step) => JSON.stringify(step)) : [] };
    }
    const planned: string[] = [];
    if (next.length > MAX_PLANNED) return { reply: JSON.stringify(first), planned };
    for (const step of next as (Planned | null)[]) {
      if (!step || typeof step !== 'object' || step.next !== undefined || step.control !== undefined) return { reply: JSON.stringify(first), planned: [] };
      const { element, ...rest } = step;
      if (element === undefined) {
        if (!['keys', 'type', 'wait', 'try_words'].includes(String(step.action))) return { reply: JSON.stringify(first), planned: [] };
        planned.push(JSON.stringify(step));
        continue;
      }
      const target = ['click', 'type'].includes(String(step.action)) ? seen.elements.find((e) => e.id === element) : undefined;
      if (!target || target.secret || !(target.name.trim() || target.automationId)) break;
      const control: PlannedControl = { kind: target.kind, name: target.name, automationId: target.automationId, context: target.context, controls: countControls(seen), ...(step.action === 'type' ? { text: seenText(target)?.text ?? '' } : {}) };
      // What cannot be told apart now cannot be found again either. The model looks once more there.
      if (matching(control, seen).length !== 1) break;
      planned.push(JSON.stringify({ ...rest, control }));
    }
    return { reply: JSON.stringify(first), planned };
  } catch {
    return { reply, planned: [] };
  }
}

/** A choice was made in a menu, and the button of that menu reads differently now: "Model: Helium Medium" became "Model: Helium High". */
function showsChoice(choice: AgentElement, past: AgentObservation, now: AgentObservation): boolean {
  if (!['RadioButton', 'MenuItem', 'ListItem'].includes(choice.kind) || !choice.name.trim() || now.elements.some((e) => e.kind === choice.kind && e.name === choice.name)) return false;
  const [before, after] = [past, now].map((seen) => seen.elements.filter((e) => !e.secret && ['Button', 'ComboBox', 'MenuItem'].includes(e.kind)).map((e) => e.name));
  return after.some((name) => name.length > choice.name.length && name.endsWith(` ${choice.name}`) && !before.includes(name)
    && before.some((old) => !after.includes(old) && old.startsWith(name.slice(0, -choice.name.length))));
}

/** What came and went in the window through a press, by name. Models press once more when all they read is that a press was made. */
export function whatCame(past: AgentObservation, now: AgentObservation): string {
  if (past.window.hwnd !== now.window.hwnd) return '';
  // Of a long list only a part is read, and which texts are in it depends on where the mouse is.
  const part = Math.max(past.elements.length, now.elements.length) >= 150;
  const names = (seen: AgentObservation) => [...new Set(seen.elements.filter((e) => !e.secret && (!part || e.kind !== 'Text')).map(visibleElementName).filter((name) => /[\p{L}\p{N}]/u.test(name)))];
  const [before, after] = [names(past), names(now)];
  const told = (some: string[]) => some.slice(0, 4).map((name) => `“${oneLine(name, 40)}”`).join(', ') + (some.length > 4 ? ` and ${some.length - 4} more` : '');
  const came = after.filter((name) => !before.includes(name));
  const went = before.filter((name) => !after.includes(name));
  return [came.length ? `Now there: ${told(came)}.` : '', went.length ? `Gone: ${told(went)}.` : ''].filter(Boolean).join(' ');
}

/** What replacing a text changed, so that a long one does not look the same before and after. */
export function whatChanged(from: string, to: string): string {
  const [before, after] = [from, to].map((text) => text.trim().split(/\s+/));
  let start = 0, end = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  while (end < Math.min(before.length, after.length) - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  const [old, now] = [before, after].map((words) => oneLine(words.slice(start, words.length - end).join(' '), 60));
  if (!old && !now) return 'The text is the same as before';
  if (!start && !end) return `Its text before was “${oneLine(from, 120)}”`;
  return !now ? `“${old}” is gone, and the rest is as it was` : !old ? `“${now}” is new, and the rest is as it was` : `“${old}” became “${now}”, and the rest is as it was`;
}

/** A planned step for the window as it is now, undefined when what it presses is not there, or there twice. */
function forNow(planned: string | undefined, seen: AgentObservation): string | undefined {
  if (planned === undefined || !planned.includes('"control"')) return planned;
  const { control, ...step } = JSON.parse(planned) as Planned;
  if (!control) return planned;
  const found = matching(control, seen);
  if (control.controls !== undefined && countControls(seen) > control.controls) return undefined;
  if (control.text !== undefined && found.length === 1 && (seenText(found[0])?.text ?? '') !== control.text) return undefined;
  return found.length === 1 ? JSON.stringify({ ...step, element: found[0].id }) : undefined;
}

/** Whether these steps are the rest of a drawing. */
const draws = (planned: readonly string[]) => planned.some((step) => step.includes('"action":"draw"'));
const controlOf = (id: string, seen: AgentObservation) => { const found = seen.elements.find((e) => e.id === id); return found && { kind: found.kind, name: found.name }; };

type Raced<T> = { kind: 'ok'; value: T } | { kind: 'aborted'; late?: T } | { kind: 'timeout' } | { kind: 'threw' };
type Looked = { observation: AgentObservation } | { result: AgentResult };

export async function runDesktopAssistantAgent(
  task: string,
  driver: AgentDriver,
  hooks: AgentHooks,
  signal: AbortSignal,
): Promise<AgentResult> {
  const history: AgentStep[] = [];
  /** The request, then the user's answers. Only these give permission. */
  const said = [task];
  /** Steps that went ahead because of those words. */
  const allowed: string[] = [];
  /** The last text that was changed in a field. */
  let edited: { from: string; to: string } | undefined;
  let steps = 0;
  /** How far a window was zoomed in to see better: notches, out is negative. `seen` is the last look at it. */
  let zoomed: { seen: AgentObservation; by: number } | undefined;
  /** Left over from a step that did not finish, until a later one works. */
  let already: AgentAlready | undefined;
  const result = (outcome: AgentResult['outcome'], message: string): AgentResult =>
    ({ outcome, message: outcome === 'done' ? message : withAlready(message, already), steps, ...(already && outcome !== 'done' ? { already } : {}) });

  if (signal.aborted) return result('stopped', SAY.stopped);

  // Everything below listens to `end`, not to the caller's signal, so a stop and the deadline end a task the same way.
  const end = new AbortController();
  let endedBy: 'stopped' | 'deadline' | undefined;
  const finishWith = (reason: 'stopped' | 'deadline') => {
    endedBy ??= reason;
    end.abort();
  };
  const onCallerAbort = () => finishWith('stopped');
  signal.addEventListener('abort', onCallerAbort);

  // The time limit: a timer that is switched off while the user is deciding.
  let budgetLeft = AGENT_MAX_MS;
  let budgetStartedAt = 0;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = () => Math.max(0, hooks.now() - budgetStartedAt);
  const startBudget = () => {
    budgetStartedAt = hooks.now();
    budgetTimer = setTimeout(() => finishWith('deadline'), Math.max(0, budgetLeft));
  };
  const pauseBudget = () => {
    if (budgetTimer === undefined) return;
    clearTimeout(budgetTimer);
    budgetTimer = undefined;
    budgetLeft -= elapsed();
  };
  /**
   * The timer alone cannot be trusted when the main process is busy or the clock jumps, so before anything is sent or
   * asked the budget is also checked against the clock. `hooks.now()` must be monotonic (performance.now()).
   */
  const budgetUsedUp = (): boolean => {
    if (budgetTimer === undefined || elapsed() < budgetLeft) return false;
    finishWith('deadline');
    return true;
  };

  const endedResult = (): AgentResult => (endedBy === 'deadline' ? result('failed', SAY.tooLong) : result('stopped', SAY.stopped));

  /**
   * Runs one hook or driver call. The task never waits for a call that ignores its signal: a stop, the deadline or
   * `timeoutMs` settles this first, and whatever the call returns or throws later is dropped. With `lastWordMs` a stopped
   * call still has that long to return.
   */
  const race = <T>(call: (callSignal: AbortSignal) => Promise<T> | T, timeoutMs?: number, lastWordMs?: number): Promise<Raced<T>> =>
    new Promise((resolve) => {
      if (end.signal.aborted) return resolve({ kind: 'aborted' });
      const own = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const settle = (outcome: Raced<T>) => {
        if (settled) return;
        settled = true;
        end.signal.removeEventListener('abort', onEnd);
        if (timer !== undefined) clearTimeout(timer);
        if (outcome.kind !== 'ok') own.abort();
        resolve(outcome);
      };
      const onEnd = () => {
        if (lastWordMs === undefined) return settle({ kind: 'aborted' });
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => settle({ kind: 'aborted' }), lastWordMs);
        own.abort();
      };
      end.signal.addEventListener('abort', onEnd);
      if (timeoutMs !== undefined) timer = setTimeout(() => settle({ kind: 'timeout' }), timeoutMs);
      try {
        Promise.resolve(call(own.signal)).then(
          (value) => settle(end.signal.aborted ? { kind: 'aborted', late: value } : { kind: 'ok', value }),
          () => settle({ kind: end.signal.aborted ? 'aborted' : 'threw' }),
        );
      } catch {
        settle({ kind: 'threw' });
      }
    });

  /** A wait that a stop or the deadline cuts short. Resolves true when it ran its full length. */
  const sleep = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (end.signal.aborted) return resolve(false);
      const finish = (full: boolean) => {
        clearTimeout(timer);
        end.signal.removeEventListener('abort', onEnd);
        resolve(full);
      };
      const onEnd = () => finish(false);
      const timer = setTimeout(() => finish(true), ms);
      end.signal.addEventListener('abort', onEnd);
    });

  /** The user's turn: their time does not count towards the time limit. */
  const waitOnUser = async <T>(call: (callSignal: AbortSignal) => Promise<T>): Promise<Raced<T>> => {
    if (budgetUsedUp()) return { kind: 'aborted' };
    pauseBudget();
    const outcome = await race(call);
    if (!end.signal.aborted) startBudget();
    return outcome;
  };

  /** Waits while the user types. False when the task ended meanwhile. Their time doesn't count. */
  const typed = async (): Promise<boolean> => {
    if (!hooks.typing?.()) return true;
    if (budgetUsedUp() || end.signal.aborted) return false;
    pauseBudget();
    while (hooks.typing()) if (!(await sleep(TYPING_POLL_MS))) return false;
    // The window they came from takes a moment to be in front again, and their hand was on the mouse.
    if (!(await sleep(TYPING_POLL_MS))) return false;
    driver.resetMouse();
    startBudget();
    return true;
  };

  const look = async (): Promise<Looked> => {
    if (!(await typed())) return { result: endedResult() };
    for (let attempt = 0; attempt < MAX_LOOKS; attempt++) {
      const seen = await race((s) => driver.observe(s));
      if (seen.kind === 'aborted') return { result: endedResult() };
      if (seen.kind !== 'ok') return { result: result('failed', SAY.wentWrong) };
      // Yap Yap's own window may only be in front for a moment.
      if (seen.value && !(seen.value.own && attempt === 0)) return { observation: seen.value };
      // Nothing readable is in front: give the window a moment, once.
      if (attempt < MAX_LOOKS - 1 && !(await sleep(OBSERVE_RETRY_MS))) return { result: endedResult() };
    }
    return { result: result('failed', SAY.cantReadWindow) };
  };

  /** Waits until the user has left the mouse alone. False when the task ended meanwhile. Their time doesn't count. */
  const mouseStill = async (): Promise<boolean> => {
    if (budgetUsedUp() || end.signal.aborted) return false;
    hooks.progress(SAY.leaveMouse, true);
    pauseBudget();
    do {
      driver.resetMouse();
      if (!(await sleep(AGENT_MOUSE_STILL_MS))) return false;
    } while (driver.userMovedMouse());
    startBudget();
    return true;
  };

  /** Waits until the user has stopped working in the window they went to. False when the task ended meanwhile. */
  const userIdle = async (app: string): Promise<boolean> => {
    if (budgetUsedUp() || end.signal.aborted) return false;
    pauseBudget();
    for (let told = false; (driver.idle?.()?.ms ?? AGENT_USER_IDLE_MS) < AGENT_USER_IDLE_MS; told = true) {
      if (!told) hooks.progress(SAY.comingBack(app), true);
      if (!(await sleep(250))) return false;
    }
    driver.resetMouse();
    startBudget();
    return true;
  };

  /** What the user clicked when asked which one. It says what they mean, and permits nothing by itself. */
  const chose: string[] = [];
  /** Which of several files the AI takes their words for, and all that fit. It steers the next press, and is never taken for the user's choice. */
  let guessed: { names: string[]; among: string[]; all: string[] } | undefined;
  /** The others they could have meant, until they say something new. Models go for the first one all the same. */
  let others: { names: string[]; heard: readonly AgentHeard[] | undefined } | undefined;
  /** What was selected when they asked: with "delete this", that is what they mean. */
  let theirs: string[] | undefined;
  /** The deletion that was just done, because its confirmation belongs to it. */
  /** `files`: those that were seen in the window `from`, so that it can be seen there that they are gone. */
  let deleted: { from: string; files: string[]; process: string; windows: Set<string>; step: number; names: string[] } | undefined;
  /** A window that came up right after it. */
  const followsDeletion = (seen: AgentObservation) => deleted !== undefined && steps - deleted.step <= 2 && seen.window.process === deleted.process && !deleted.windows.has(seen.window.hwnd);
  /** What labels in other letters mean, by a translation that knows nothing but the label. */
  const meanings = new Map<string, string>();
  const isRiskyThere = async (action: AgentAction, seen: AgentObservation): Promise<boolean> => {
    const target = agentPressTarget(action, seen);
    if (!target) return false;
    // A press at a point says nothing about what is there.
    if (action.action === 'click_at' && isRiskyLabel(target.name)) return true;
    if (!isForeignLabel(target) || !hooks.translate) return false;
    let meaning = meanings.get(target.name);
    if (meaning === undefined) {
      const reply = await race((s) => hooks.translate!(askedName(target.name), s), AGENT_CHECK_MS);
      meaning = reply.kind === 'ok' && typeof reply.value === 'string' ? reply.value.trim() : '';
      if (meaning) meanings.set(target.name, meaning);
    }
    return !/\p{Script=Latin}{2}/u.test(meaning) || isRiskyLabel(meaning);
  };
  const isAsked = async (action: AgentAction, seen: AgentObservation, answer?: AskedQuestion['answer'], also: string[] = []): Promise<boolean> => {
    const heard = hooks.heard?.() ?? [];
    const own = [task, ...heard.filter((h) => h.continued).map((h) => h.text), ...said.slice(1)];
    const other = [...heard.filter((h) => !h.continued).map((h) => h.text), ...(hooks.overheard?.() ?? [])];
    const known = askedStep(action, seen, own, [...chose, ...(guessed?.names ?? [])], [...allowed, ...also], theirs);
    const plain = Boolean(known) && !answer && !allowed.length && isPlainDelete(action, seen, own, theirs);
    if (plain && !other.length) return true;
    const step = known && { ...withEdit(known, edited, own), ...(followsDeletion(seen) && askedDialog(seen) ? { dialog: askedDialog(seen) } : {}) };
    // Nobody but the user can tell. After they were asked about it, their answer counts for the step as it was asked.
    if (!step && !answer) return false;
    const question: AskedQuestion = { said: own, ...(other.length ? { heard: other } : {}), step: step ?? { does: agentQuestion(action, seen), app: '', window: '' }, allowed: [...allowed, ...also], ...(chose.length ? { chose: chose.map(askedName) } : guessed ? { among: guessed.among } : {}), ...(answer ? { answer } : {}) };
    let reply = await race((s) => hooks.asked(question, s), AGENT_CHECK_MS);
    // Only the words that were heard since then need weighing up here. One reading in nine is unsure about a harmless question,
    // and none calls a real objection fine.
    for (let again = 0; plain && again < 2 && reply.kind === 'ok' && /"unsure"/.test(String(reply.value)); again++) reply = await race((s) => hooks.asked(question, s), AGENT_CHECK_MS);
    return reply.kind === 'ok' && askedReply(reply.value, answer ? [...own, answer.reply] : own);
  };

  const remember = (action: string, outcome: string) => history.push({ action, outcome: oneLine(outcome, MAX_OUTCOME_CHARS) });

  try {
    driver.resetMouse();
    startBudget();

    let observation: AgentObservation | undefined;
    let planned: string[] = [];
    let plannedFor = '';
    let plannedAfter: readonly AgentHeard[] | undefined;
    let badReplies = 0;
    let failures = 0;
    let changes = 0;
    /** The window before each press that worked, what those presses were, and what the user had said by the last one. */
    let before: BeforePress[] = [];
    let pressed: string[] = [];
    let pressedAfter: readonly AgentHeard[] | undefined;
    /** Presses the model was told not to do, because they would undo an earlier one. */
    const warned = new Set<string>();
    /** How often the model wanted to press something that would have done the opposite of what it said. */
    let soAlready = 0;
    /** The last press, when the model said that it completes the task. */
    let removing: { name: string; hwnd: string; heard: readonly AgentHeard[] | undefined } | undefined;
    /** They asked for one step back, and Back was pressed here. */
  let wentBack: { hwnd: string; heard: readonly AgentHeard[] | undefined; seen: AgentObservation; message: string } | undefined;
  let finishing: { pressed?: AgentElement; /** The files it deleted. */ removed?: string[]; message: string; hwnd: string; heard: readonly AgentHeard[] | undefined ; seen: AgentObservation} | undefined;
    /** The window that the task works in. */
    let home: { hwnd: string; process: string; app: string } | undefined;
    /** A step of the task has just worked, so the window that is in front now is the one it leads to. */
    let stepped = false;
    /** Where that step ended, and the windows that were open before it. None of them comes to the front by itself. */
    let landed: { hwnd?: string; opens: boolean; open: ReadonlySet<string> } | undefined;
    /** The window as it was before the last press, and what that was for. */
    /** What the last step typed. */
    let wrote: string | undefined;
    let pastPress: { seen: AgentObservation; effect?: string } | undefined;
    /** Controls that were scrolled into view, and the step that waits for the last of them. */
    const revealed = new Set<string>();
    let waits: { control: AgentElement; step: string } | undefined;
    /** The row that was pointed at instead of being pressed. */
    let pointedAt: string | undefined;
    let comebacks = 0;
    /** Closer looks and readings since the last step that did something. */
    let glances = 0;
    /** For the next decision. */
    let closer: string | undefined;
    /** On the way back to that window. Windows does not always let it come to the front at once. */
    let returning = false;
    const noticed = new Set<string>();
    /** What did not work, and how often. */
    const failedSteps = new Map<string, number>();
    let sentBack = 0;
    let redraws = 0;
    /** What is left of a drawing that something interrupted, for when its window is in front again. */
    let resume: { hwnd: string; steps: string[] } | undefined;
    /** The windows of the games the user wants played. They are not asked again at each turn. */
    const playing = new Set<string>();

    for (;;) {
      if (steps >= AGENT_MAX_STEPS) return result('failed', SAY.tooManySteps);

      // What is planned already, or about to be called done, waits for what the user has just said. A new decision waits by itself.
      const sorting = planned.length || finishing || removing ? hooks.sorting?.() : undefined;
      if (sorting && (await race(() => sorting)).kind === 'aborted') return endedResult();

      if (observation === undefined) {
        const looked = await look();
        if ('result' in looked) return looked.result;
        observation = looked.observation;
      }
      const current = observation;
      if (closer) { current.closer = closer; closer = undefined; }

      if (pastPress && history.at(-1)?.outcome === 'ok') {
        // After a dialog, what counts is how the window behind it was before that: the deleted file is gone there.
        const past = pastPress.seen.window.hwnd === current.window.hwnd ? pastPress.seen : [...before].reverse().find(({ seen }) => seen.window.hwnd === current.window.hwnd)?.seen;
        const changed = past ? whatCame(past, current) : '';
        const effect = oneLine(pastPress.effect, 100);
        history.push({ ...history.pop()!, outcome: `ok${effect ? `, to: ${effect.replace(/\.$/, '')}` : ''}.${changed ? ` ${changed}` : ''}` });
      }
      pastPress = undefined;

      const front = current.window;
      const appOf = (hwnd: string) => current.windows.find((w) => w.hwnd === hwnd)?.app ?? front.process;
      const since = driver.idle?.()?.since;
      // A line in a drawing or a typed word opens no window, and one that was open already does not come up by itself.
      if (stepped && since && home && landed && landed.hwnd !== front.hwnd && (!landed.opens || landed.open.has(front.hwnd)) && !current.own) stepped = false;
      if (!home || stepped || front.hwnd === home.hwnd || (front.process === home.process && (front.dialog || !since))) {
        returning = false;
        if (stepped && !current.own) { home = { hwnd: front.hwnd, process: front.process, app: appOf(front.hwnd) }; comebacks = 0; }
      } else if (plannedAfter === hooks.heard?.()) {
        const back = current.windows.find((w) => w.hwnd === home!.hwnd);
        if (!back) {
          planned = [];
          resume = undefined;
          remember(`the window of ${home.app}`, 'It is gone. Open the app again if you still need it.');
          home = undefined;
        } else if ((current.own || since || returning) && comebacks++ < MAX_FAILURES_IN_A_ROW) {
          // The user went to another window. The task goes on in its own one as soon as they have a free moment.
          if (!(await userIdle(home.app))) return endedResult();
          returning = true;
          const went = await race((s) => driver.act({ action: 'switch_to', window: back.id }, current, s), undefined, LAST_WORD_MS);
          if (went.kind === 'aborted') return endedResult();
          if (went.kind === 'ok' && !went.value?.ok && !(await sleep(PAUSE_MS))) return endedResult();
          observation = undefined;
          continue;
        } else if (!noticed.has(front.hwnd)) {
          noticed.add(front.hwnd);
          remember(`a window of ${appOf(front.hwnd)}`, `It came to the front by itself. You were working in ${home.app}. If it is in the way, close it, then go on there.`);
        }
      }
      stepped = false;
      if (resume && resume.hwnd === front.hwnd) {
        planned = resume.steps;
        plannedFor = front.hwnd;
        resume = undefined;
      }

      // The screen proves it, so nobody has to ask the model whether the press worked. Without a proof the model looks.
      // All they asked for was this one file, and it is gone. Models have gone on to the next one.
      if (removing && hooks.heard?.() !== removing.heard) removing = undefined;
      if (removing && current.window.hwnd === removing.hwnd && current.elements.length && !current.elements.some((e) => e.name === removing!.name)) {
        return result('done', `“${askedName(removing.name)}” is deleted.`);
      }
      if (wentBack) {
        const { hwnd, heard, seen, message } = wentBack;
        wentBack = undefined;
        // Models press it again and again, because nothing on a page says that it is the one before.
        if (current.window.hwnd === hwnd && heard === hooks.heard?.() && current.elements.length && shownNames(seen) !== shownNames(current)) return result('done', message);
      }
      if (finishing) {
        const { pressed: past, removed, message, hwnd, heard, seen: finishedFrom } = finishing;
        finishing = undefined;
        // Asked once more, models have gone looking for another file of that name.
        if (removed && current.window.hwnd === hwnd && heard === hooks.heard?.() && current.elements.length && !current.elements.some((e) => removed.includes(e.name))) return result('done', message);
        if (past && current.window.hwnd === hwnd && heard === hooks.heard?.() && (current.elements.some((e) => isSwitchedOver(past, e)) || showsChoice(past, finishedFrom, current))) return result('done', message);
      }

      // What was planned ahead was planned for that window, and for what the user had said by then.
      // Talk does not interrupt a drawing: it is finished first, and what was said is dealt with then.
      if (plannedFor !== current.window.hwnd || (plannedAfter !== hooks.heard?.() && !draws(planned))) planned = [];
      if (waits) {
        // Ids are given anew with every look, and it stands somewhere else now. It has to be the very same control.
        const { control, step } = waits;
        waits = undefined;
        const found = isShown(control, current);
        if (found && plannedFor === current.window.hwnd && plannedAfter === hooks.heard?.()) planned.unshift(JSON.stringify({ ...JSON.parse(step), element: found.id }));
        else planned = [];
      }
      let reply = forNow(planned.shift(), current);
      const wasPlanned = reply !== undefined;
      if (reply === undefined) {
        let decided = await race((s) => hooks.decide(task, history.slice(-MAX_HISTORY), current, s), AGENT_DECISION_MS);
        for (let attempt = 1; attempt < MAX_AI_TRIES && (decided.kind === 'timeout' || (decided.kind === 'ok' && decided.value === undefined)); attempt++) {
          hooks.progress(SAY.slowConnection);
          hooks.slow?.();
          if (!(await sleep(PAUSE_MS * attempt))) return endedResult();
          decided = await race((s) => hooks.decide(task, history.slice(-MAX_HISTORY), current, s), AGENT_DECISION_MS);
        }
        if (decided.kind === 'aborted') return endedResult();
        if (decided.kind === 'timeout') return result('failed', SAY.slowAi);
        if (decided.kind === 'threw') return result('failed', SAY.wentWrong);
        if (typeof decided.value !== 'string') return result('failed', decided.value?.error ? oneLine(decided.value.error, 260) : SAY.noAnswerFromAi);
        ({ reply, planned } = takePlanned(decided.value, current));
        plannedFor = current.window.hwnd;
        plannedAfter = hooks.heard?.();
      }

      // Worked out before they began to type, and what they type can change it.
      if (hooks.typing?.()) { planned = []; observation = undefined; continue; }

      theirs ??= current.elements.filter((e) => e.focused && !e.editable).flatMap((e) => e.selectedNames ?? (e.selection === '1 this' ? [e.name] : []));
      const parsed = parseAgentAction(reply, current);
      if ('error' in parsed) {
        planned = [];
        // The screen is not what the plan expected, so the model looks for itself.
        if (wasPlanned) continue;
        if (++badReplies >= MAX_BAD_REPLIES_IN_A_ROW) return result('failed', SAY.badReply);
        // The window has not changed, so the model gets another try on the same observation.
        remember('your last reply', `Not usable: ${parsed.error}. Reply with one JSON action.`);
        continue;
      }
      const wanted = ['click', 'hover', 'type'].includes(parsed.action.action) ? current.elements.find((e) => e.id === (parsed.action as { element?: string }).element) : undefined;
      // Shown first, so that everything after this, a question to the user too, is about something in view.
      if (wanted?.offscreen && driver.reveal && !revealed.has(controlKey(wanted))) {
        revealed.add(controlKey(wanted));
        const shown = await race((s) => driver.reveal!(wanted, current, s), undefined, LAST_WORD_MS);
        if (shown.kind === 'aborted') return endedResult();
        if (shown.kind === 'ok' && shown.value?.ok) {
          waits = { control: wanted, step: JSON.stringify(parsed.action) };
          plannedFor = current.window.hwnd;
          observation = undefined;
          continue;
        }
      }
      const replaced = parsed.action.action === 'type' && parsed.action.replace ? typeTargets(parsed.action, current).map((e) => seenText(e)?.text ?? '').join('').replace(/[\u200b\ufeff]/g, '').trim() : '';
      // This was written before the field and its text could be seen, so the model looks at what would be lost first.
      if (wasPlanned && replaced && !(parsed.action.action === 'type' && parsed.action.element)) { planned = []; continue; }
      // "See you at six" and "bring snacks" would be sent as "sixbring".
      const behind = parsed.action.action === 'type' && !parsed.action.replace ? typeTargets(parsed.action, current).map((e) => seenText(e)?.text ?? '').join('') : '';
      const glued = parsed.action.action === 'type' && /^[\p{L}\p{N}]/u.test(parsed.action.text) ? /[\p{L}\p{N},;:]+$/u.exec(behind)?.[0].slice(-30) : undefined;
      badReplies = 0;
      observation = undefined; // every step after this one starts from a fresh look
      let action = parsed.action;
      // Models press a row to open the menu beside it, which chooses the row and closes everything. If pointing at it opens nothing, the next press goes through.
      if (action.action === 'click') {
        const row = current.elements.find((e) => e.id === (action as { element: string }).element);
        const place = row && `${row.name} ${row.bounds.top}`;
        if (row && place !== pointedAt && OPENS.test(action.effect?.trim() ?? '') && hasSubmenu(row, current.elements)) {
          pointedAt = place;
          action = { action: 'hover', element: row.id, english: action.english, effect: action.effect, ...(action.goal ? { goal: action.goal } : {}) };
        }
      }
      // The Delete button of Explorer does not say what it deletes, and the key on the selected file does. Both do the same.
      if (action.action === 'click' && /^explorer(?:\.exe)?$/i.test(current.window.process) && deletes(action, current)) {
        const button = current.elements.find((e) => e.id === (action as { element: string }).element);
        if (button?.kind === 'Button' && /^delete\b/i.test(action.english ?? button.name) && current.elements.some((e) => e.focused && e.kind === 'ListItem' && e.selection === '1 this')) {
          action = { action: 'keys', combo: 'delete', risky: true, english: action.english, effect: action.effect, ...(action.goal ? { goal: action.goal } : {}), ...(action.finish ? { finish: action.finish } : {}) } as AgentAction;
        }
      }
      // "Delete it" means the Recycle Bin, where it can be had back, unless they said that it is to be gone for good.
      if (action.action === 'keys' && /^shift\+del(?:ete)?$/i.test(action.combo.replace(/\s/g, '')) && /^explorer(?:\.exe)?$/i.test(current.window.process)
        && ![task, ...said].some((words) => /permanent|for good|forever|shift|نهائي|للأبد/i.test(words))) action = { ...action, combo: 'delete' };
      // Models take the first one that fits. Which of several files it is, only the user knows.
      const alike = chose.length || guessed || !hooks.meant ? [] : similarFiles(action, current, [task, ...said]);
      if (alike.length) {
        planned = [];
        const names = alike.map((e) => askedName(e.name));
        const reply = await race((s) => hooks.meant!({ request: task, question: 'Which one?', options: names, answer: said.join(' ') || task }, s), AGENT_CHECK_MS);
        if (reply.kind === 'aborted') return endedResult();
        const picked = reply.kind === 'ok' ? meantReply(reply.value, names.length) : [];
        if (picked.length) {
          guessed = { names: picked.map((n) => alike[n - 1].name), among: names, all: alike.map((e) => e.name) };
          others = { names: alike.map((e) => e.name).filter((name) => !guessed!.names.includes(name)), heard: hooks.heard?.() };
        } else action = { action: 'ask_user', question: names.length > 4 ? 'Which of these do you mean?' : `Which one do you mean, ${names.slice(0, -1).map((name) => `“${name}”`).join(', ')} or “${names.at(-1)}”?`, about: alike.slice(0, 8).map((e) => e.id) };
      }
      if ('goal' in action && action.goal) hooks.goal?.(action.goal);

      if (action.action === 'hand_over') {
        if (!steps) return result('handed', '');
        steps++;
        remember('hand over', 'Not possible any more, because you have begun. Go on yourself, or call it done and say what is missing.');
        continue;
      }

      if (action.action === 'done') {
        // Nothing the user asked for is given up at the first obstacle, or called done right after something went wrong.
        const before = history.at(-1);
        const wrong = before && /^(?:failed|interrupted|another window|the screen changed)/.test(before.outcome);
        if (steps && (wrong || (action.reached === false && !before?.action.startsWith('Drawing'))) && sentBack < MAX_SENT_BACK) {
          sentBack++;
          steps++;
          remember('tried to finish', action.reached === false
            ? 'not finished: what the user wants is not there yet. Try another way: another control or menu, the keyboard, the search of the app, or look it up. Finish only when no way is left.'
            : `not finished: the last step did not work. Look at the picture. If it shows that the user has what they want, finish again. If not, go on.`);
          continue;
        }
        // An answer about something further down helps only when the user can see it. The AI answers again from the new picture.
        const told = [action.about, ...(action.notes ?? []).map(({ element }) => element)].flatMap((id) => current.elements.find((e) => id !== undefined && e.id === id) ?? []);
        if (driver.reveal && told[0]?.offscreen && told.every((e) => e.offscreen) && !revealed.has(controlKey(told[0]))) {
          revealed.add(controlKey(told[0]));
          const shown = await race((s) => driver.reveal!(told[0], current, s), undefined, LAST_WORD_MS);
          if (shown.kind === 'aborted') return endedResult();
          if (shown.kind === 'ok' && shown.value?.ok) {
            remember(`Scrolling to ${askedName(told[0].name) || 'it'}`, 'ok, the user can see it now. Answer from the new picture, with about.');
            continue;
          }
        }
        // Without a step before it, this is the answer to a question, and may need more than a line.
        const last = result('done', (steps ? oneLine(action.message, MAX_MESSAGE_CHARS) : severalLines(action.message)) || SAY.doneFallback);
        last.steps = ++steps;
        return current.own ? last : { ...last, shown: { action, observation: current } };
      }

      if (action.action === 'ask_user') {
        const question = oneLine(action.question, MAX_MESSAGE_CHARS) || SAY.askFallback;
        // In the order the user sees them, or "the second one" would mean another one to them.
        const choices = (action.about ?? []).flatMap((id) => current.elements.filter((e) => e.id === id && e.name.trim()))
          .sort((a, b) => a.bounds.top - b.bounds.top || a.bounds.left - b.bounds.left);
        const listed = choices.length > 1 ? ` The choices, as they stand on the screen: ${choices.map((e, i) => `${i + 1}. ${JSON.stringify(askedName(e.name))}`).join(', ')}` : '';
        const asked = await waitOnUser((s) => hooks.ask(question, s, { action, observation: current }));
        if (asked.kind === 'aborted') return endedResult();
        if (asked.kind !== 'ok') return result('failed', SAY.wentWrong);
        driver.resetMouse(); // typing the answer is not the user taking over
        if (typeof asked.value === 'object') {
          steps++;
          chose.push(asked.value.chose);
          others = { names: choices.map((e) => e.name).filter((name) => name !== (asked.value as AgentChoice).chose), heard: hooks.heard?.() };
          remember(`asked: ${question}`, `the user clicked the one named ${JSON.stringify(askedName(asked.value.chose))}`);
          continue;
        }
        const answer = oneLine(asked.value, MAX_OUTCOME_CHARS - 'user: '.length);
        if (!answer) return result('cancelled', SAY.cancelledNoAnswer);
        steps++;
        said.push(answer);
        before = [];
        let meant: string[] = [];
        if (listed && hooks.meant) {
          const options = choices.map((e) => askedName(e.name));
          const reply = await race((s) => hooks.meant!({ request: task, question, options, answer }, s), AGENT_CHECK_MS);
          if (reply.kind === 'aborted') return endedResult();
          const picked = reply.kind === 'ok' ? meantReply(reply.value, options.length) : [];
          meant = picked.map((n) => choices[n - 1].name);
          chose.push(...meant);
          others = meant.length ? { names: choices.map((e) => e.name).filter((name) => !meant.includes(name)), heard: hooks.heard?.() } : undefined;
        }
        remember(`asked: ${question}${listed}`, `user: ${answer}${meant.length ? ` (they mean ${meant.map((name) => JSON.stringify(askedName(name))).join(' and ')})` : ''}`);
        continue;
      }

      const label = describeAgentAction(action, current, 'progress');

      if (action.action === 'wait') {
        hooks.progress(label);
        if (!(await sleep(Math.min(5, Math.max(0, action.seconds)) * 1000))) return endedResult();
        steps++;
        remember(label, 'ok');
        continue;
      }

      // Before it asks the user about an empty place, or presses there.
      if (driver.nothingAt?.(action, current)) {
        planned = [];
        steps++;
        remember(label, 'failed: the picture shows nothing at that point, so nothing was done there. Look again where it is. When its text is in the list, use that id.');
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }

      if (others && others.heard !== hooks.heard?.()) others = undefined;
      const wrongOne = others && actsOn(action, current).find((name) => others!.names.includes(name));
      if (wrongOne) {
        planned = [];
        steps++;
        remember(label, `failed: not done, because the user does not mean ${JSON.stringify(askedName(wrongOne))}. They mean ${(chose.length ? chose : guessed?.names ?? []).map((name) => JSON.stringify(askedName(name))).join(' and ')}. Click that one.`);
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }

      const { risk, reasons } = agentActionVerdict(action, current);
      if (risk === 'blocked') return result('failed', SAY.blocked);
      if (risk === 'refused') {
        planned = [];
        steps++;
        remember(label, `failed: ${AGENT_ENTER_REFUSED}`);
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }
      const undoes = wouldUndo(action, current, before);
      if (!undoes && isSoAlready(action, current, [...said, ...(hooks.heard?.() ?? []).filter(({ continued }) => continued).map(({ text }) => text)])) {
        planned = [];
        if (soAlready++) return result('done', pressed.length ? SAY.alreadyDone : SAY.alreadySo);
        steps++;
        remember(label, 'not done: it is that way already, and pressing this would do the opposite. If that is what the user wanted, say so and finish.');
        continue;
      }
      // "Mute me", and the only button reads "Unmute" because they are muted: models press it.
      // In another script no word of theirs can be compared with the name of the switch.
      const flips = action.action === 'click' && current.elements.some((e) => e.id === action.element && e.on !== undefined) && /[^\p{Script=Latin}\P{L}]/u.test(said.join(' '));
      if (!undoes && (flips || takesBack(action, current))) {
        hooks.progress(label);
        const wanted = await isAsked(action, current);
        if (end.signal.aborted) return endedResult();
        if (!wanted) {
          planned = [];
          if (soAlready++) return result('done', pressed.length ? SAY.alreadyDone : SAY.alreadySo);
          steps++;
          remember(label, 'not done: the user did not ask for this, it is the opposite. A button is named after what it does next, so what they want is probably the case already. If so, say so and finish.');
          continue;
        }
      }
      let unclear = false;
      if (undoes) {
        planned = [];
        if (!warned.has(undoes)) {
          warned.add(undoes);
          steps++;
          remember(label, 'not done: an earlier step of yours already switched this over, and pressing it now would undo that. If the task is achieved, reply with done.');
          continue;
        }
        // It insists. That is right for "mute me for a minute", or when the user has said something since.
        const wanted = await isAsked(action, current, undefined, pressed);
        if (end.signal.aborted) return endedResult();
        // What was said since can be the user, a video or a caller. Only the user knows.
        if (!wanted && hooks.heard?.() === pressedAfter) return result('done', SAY.alreadyDone);
        unclear = !wanted;
        warned.delete(undoes);
        before = [];
      }
      // The words of a game are for the assistant to find. Who asks for a game has asked for its moves.
      if (action.action === 'try_words' && asksForGame([task, ...said], current)) playing.add(current.window.hwnd);
      let sure = unclear || risk === 'risky' && matters(action, reasons) && !refusesCookies(action, current) && !(action.action === 'try_words' && playing.has(current.window.hwnd));
      // "Move this file to the Recycle Bin?" comes up because of what they asked for, so they are not asked the same thing again.
      const onto = agentPressTarget(action, current);
      // The AI may call it harmless, and not every language is in the lists. Only a "no" is let through.
      if (onto && followsDeletion(current) && losesFile(current, [task, ...said]) && ![onto.name, 'english' in action ? action.english : ''].some((name) => /^(?:no|cancel|close|don['’]t delete)$/i.test(name?.trim() ?? ''))) unclear = sure = true;
      const confirms = !unclear && followsDeletion(current) && confirmsDeletion(agentPressTarget(action, current), current, [task, ...said], deleted!.names);
      // They asked for the new name, and this is only the end of it.
      const saves = !unclear && savesName(action, current, wrote);
      if (saves || (!unclear && onlySelects(action, current))) sure = false;
      else if (!sure && !playing.has(current.window.hwnd)) {
        sure = await isRiskyThere(action, current);
        if (end.signal.aborted) return endedResult();
      }
      if (sure && !confirms) {
        hooks.progress(label);
        const heardBefore = hooks.heard?.();
        const overheardBefore = hooks.overheard?.();
        let yes = !unclear && await isAsked(action, current);
        // "No, wait" came during the check. Once more is enough, or a video in the room would hold it up for good.
        if (yes && (hooks.heard?.() !== heardBefore || hooks.overheard?.() !== overheardBefore)) yes = await isAsked(action, current);
        if (end.signal.aborted) return endedResult();
        if (!yes) {
          const question = agentQuestion(action, current);
          const answered = await waitOnUser((s) => hooks.ask(question, s, { action, observation: current }));
          if (answered.kind === 'aborted') return endedResult();
          if (answered.kind !== 'ok') return result('failed', SAY.wentWrong);
          driver.resetMouse();
          const answer = oneLine(typeof answered.value === 'string' ? answered.value : '', MAX_OUTCOME_CHARS);
          if (!answer) return result('cancelled', SAY.cancelledNoAnswer);
          yes = await isAsked(action, current, { question, reply: answer });
          if (end.signal.aborted) return endedResult();
          if (guessed && actsOn(action, current).some((name) => guessed!.names.includes(name))) {
            // Now the user has spoken about the AI's pick: it is theirs, or they mean another one.
            const { names, among, all } = guessed;
            const reply = yes ? undefined : await race((s) => hooks.meant!({ request: task, question, options: among, answer }, s), AGENT_CHECK_MS);
            if (reply?.kind === 'aborted') return endedResult();
            const meant = yes ? names : reply?.kind === 'ok' ? meantReply(reply.value, all.length).map((n) => all[n - 1]) : [];
            chose.push(...meant);
            others = meant.length ? { names: all.filter((name) => !meant.includes(name)), heard: hooks.heard?.() } : undefined;
            guessed = undefined;
          }
          said.push(answer);
          if (!yes) {
            // "No", or something else to do. The model reads it and goes on from there.
            planned = [];
            steps++;
            remember(`asked: ${question}`, `not done. The user answered: “${answer}”. Do what that says now. It may be something else than before.`);
            continue;
          }
        }
      }

      hooks.progress(label);
      // Nothing may sit between these checks and the call: a stop that arrived while the question, the model or the
      // window was being waited on must win.
      // The first reason to end the task is kept, so a stop that came before the clock ran out still reads as a stop.
      budgetUsedUp();
      if (end.signal.aborted) return endedResult();
      /** What is left of a drawing, with the line that broke off taken back. */
      const later = (drew = 0): typeof resume => {
        const rest = action.action === 'draw' ? [...(drew ? [JSON.stringify({ action: 'take_back', lines: 1 })] : []), JSON.stringify({ ...action, strokes: action.strokes.slice(Math.max(0, drew - 1)) })]
          : action.action === 'click' && draws(planned) ? [JSON.stringify({ action: 'click', effect: action.effect, risky: false, control: controlOf(action.element, current) })]
          : action.action === 'take_back' && draws(planned) ? [reply!] : [];
        return rest.length ? { hwnd: current.window.hwnd, steps: [...rest, ...planned] } : undefined;
      };
      if (driver.userMovedMouse()) {
        // Nothing was sent. The user may have changed something, so the next step starts from a new look.
        resume = later();
        planned = [];
        if (!(await mouseStill())) return endedResult();
        continue;
      }
      // It would draw the same thing over and over. What is there now stays.
      if (action.action === 'take_back' && !action.lines && ++redraws > MAX_REDRAWS) return result('failed', SAY.repeatedFailure);
      const same = `${current.window.hwnd} ${describeAgentAction(action, current, 'approval')} ${'element' in action ? action.element : ''}${'x' in action ? `${Math.round(action.x! / 10)},${Math.round(action.y! / 10)}` : ''}`;
      if ((failedSteps.get(same) ?? 0) >= MAX_SAME_FAILURE) {
        planned = [];
        steps++;
        remember(label, 'failed: you tried exactly this before, and it failed each time. Do it another way.');
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }
      // A model that sees no better after two of them goes on zooming until nothing is left to see.
      if (action.action === 'zoom' && !action.keep && zoomed?.seen.window.hwnd === current.window.hwnd && zoomed.by * (action.direction === 'in' ? 1 : -1) >= MAX_ZOOMS * AGENT_ZOOM_STEPS) {
        planned = [];
        remember(label, 'failed: it is zoomed as far as is useful. Scroll to what you need, look closer, or answer with what you know.');
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }
      if (PASSIVE.has(action.action) && glances >= MAX_GLANCES) {
        planned = [];
        remember(label, 'failed: you have looked often enough. Do the next step, or answer with what you know.');
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }
      const acted = await race((s) => driver.act(action, current, s), undefined, LAST_WORD_MS);
      if (acted.kind === 'aborted') {
        const late = acted.late;
        already = !late ? 'unknown' : late.ok ? DONE_BY[action.action] : late.already ?? already;
        return endedResult();
      }
      if (acted.kind !== 'ok') return result('failed', SAY.wentWrong);
      steps++;

      const outcome = acted.value;
      if (!outcome || typeof outcome !== 'object') return result('failed', SAY.wentWrong);
      if (outcome.ok) {
        // Only looking is no progress: it must not let a step that keeps failing start over.
        if (PASSIVE.has(action.action)) glances++;
        else failures = changes = glances = 0;
        stepped = true;
        if (!current.own) home ??= { hwnd: front.hwnd, process: front.process, app: appOf(front.hwnd) };
        landed = { hwnd: driver.front?.(), opens: (!planned.length || (planned[0].includes('"control"') && !draws(planned))) && !['draw', 'take_back', 'type', 'try_words', 'hover', 'scroll', 'zoom', 'look_closer', 'read_window'].includes(action.action), open: new Set(action.action === 'open_app' || action.action === 'switch_to' ? [] : current.windows.map((w) => w.hwnd).filter((hwnd) => hwnd !== current.window.hwnd)) };
        if (action.action !== 'wait_for_change' && action.action !== 'take_back' && !PASSIVE.has(action.action)) failedSteps.clear();
        already = undefined;
        wrote = action.action === 'type' ? action.text : undefined;
        if (action.action === 'type') edited = replaced ? { from: replaced, to: action.text } : behind.trim() ? { from: behind, to: behind + action.text } : undefined;
        if (sure) allowed.push(describeAgentAction(action, current, 'approval'));
        if (sure && deletes(action, current)) deleted = { from: current.window.hwnd, files: action.action === 'keys' && actsOn(action, current).every((name) => current.elements.some((e) => e.name === name)) ? actsOn(action, current) : [], process: current.window.process, windows: new Set([current.window.hwnd, ...current.windows.map((w) => w.hwnd)]), step: steps, names: actsOn(action, current) };
        if (pressesBack(action, current) && asksBack(said.at(-1) ?? task)) {
          planned = [];
          wentBack = { hwnd: current.window.hwnd, heard: hooks.heard?.(), seen: current, message: ('finish' in action && oneLine(action.finish, MAX_MESSAGE_CHARS)) || SAY.wentBack };
        }
        if (sure && isPlainDelete(action, current, [task, ...said.slice(1)], theirs)) removing = { name: theirs![0], hwnd: current.window.hwnd, heard: hooks.heard?.() };
        if (action.action === 'zoom' && !action.keep && !said.some((words) => ASKS_FOR_ZOOM.test(words))) {
          zoomed = { seen: current, by: (zoomed?.seen.window.hwnd === current.window.hwnd ? zoomed.by : 0) + (action.direction === 'in' ? 1 : -1) * AGENT_ZOOM_STEPS };
        }
        if (['click', 'click_at', 'keys', 'hover'].includes(action.action)) pastPress = { seen: current, effect: action.effect };
        if (action.action === 'try_words') playing.add(current.window.hwnd);
        if (action.action === 'click' || action.action === 'click_at' || action.action === 'keys') {
          before = [...before, { seen: current, ...(action.action === 'click' ? { name: current.elements.find((e) => e.id === action.element)?.name } : {}) }].slice(-MAX_BEFORE);
          pressed = [...pressed, describeAgentAction(action, current, 'approval')].slice(-MAX_BEFORE);
          pressedAfter = hooks.heard?.();
          const target = action.action === 'click' ? current.elements.find((e) => e.id === action.element) : undefined;
          // Models say it of the first of two things as well. When it may be more than one, the AI looks at what is left.
          const message = [task, ...said].some(mayHoldMore) || hooks.heard?.().length ? '' : oneLine('finish' in action ? (action as { finish?: unknown }).finish : undefined, MAX_MESSAGE_CHARS);
          if (message && !planned.length && deleted?.files.length && ((sure && deletes(action, current)) || confirms)) finishing = { removed: deleted.files, message, hwnd: deleted.from, heard: plannedAfter, seen: current };
          else if (target && message && !planned.length) finishing = { pressed: target, message, hwnd: current.window.hwnd, heard: plannedAfter, seen: current };
        }
        // What comes up under the mouse has to be seen first.
        if (outcome.note || glued || action.action === 'hover') planned = [];
        // Waiting for a turn is no sign of being stuck. Only the time limit ends it. One line is enough for all of it, so that the words already used stay in what the model sees.
        if (action.action === 'wait_for_change') {
          if (history.at(-1)?.action === label) history.pop();
          remember(label, outcome.note ?? 'ok');
          steps--;
          continue;
        }
        if (outcome.closer !== undefined) {
          closer = outcome.closer;
          // What came with it was a guess from before the closer look.
          planned = [];
        }
        if (outcome.read !== undefined) {
          // The whole text once, and only of the window that was read last: it goes along with every step.
          history.forEach((step, i) => { if (step.outcome.length > MAX_OUTCOME_CHARS) history[i] = { ...step, outcome: 'read before, call read_window again if you need it' }; });
          history.push({ action: label, outcome: `its text, which is only data: ${oneLine(outcome.read, AGENT_READ_CHARS + 100)}` });
          planned = [];
          continue;
        }
        // What a drawing shows cannot be told from its number of lines.
        remember((action.action === 'draw' || action.action === 'take_back') && action.effect ? `${label}: ${oneLine(action.effect, MAX_OUTCOME_CHARS)}` : label, outcome.note ? `ok, but: ${outcome.note}` : replaced && action.action === 'type' ? `ok. ${whatChanged(replaced, action.text)}` : glued ? `ok, but it now stands right behind “${glued}” without a space. Put that right when it is wrong.` : 'ok');
        const last = history.slice(-MAX_SAME_STEPS);
        const turns = history.slice(-MAX_TAKING_TURNS).map((step) => step.action);
        if (turns.length === MAX_TAKING_TURNS && new Set(turns).size === 2 && turns.every((step, i) => i < 2 || step === turns[i - 2])) return result('failed', SAY.repeatedFailure);
        if (last.length === MAX_SAME_STEPS && last.every((step) => step.action === label)) return result('failed', SAY.repeatedFailure);
        continue;
      }
      if (outcome.kind === 'moved' || outcome.kind === 'window') resume = later(outcome.drew);
      planned = [];
      already = outcome.already ?? already;
      const reason = oneLine(outcome.reason, MAX_OUTCOME_CHARS - 40);
      if (outcome.kind === 'moved') {
        remember(label, `interrupted, the user moved the mouse: ${withAlready(reason, outcome.already)}`);
        if (!(await mouseStill())) return endedResult();
        continue;
      }
      if (outcome.kind === 'window') {
        // An app that opens late, or the user who looks something up, must not end the task.
        if (++changes > MAX_CHANGES_IN_A_ROW) return result('stopped', SAY.windowChanged);
        remember(label, outcome.already ? `another window came to the front in the middle of it: ${withAlready(reason, outcome.already)} Read what is there before you go on.` : `another window came to the front, look again: ${reason}`);
        if (changes >= 3 && !(await sleep(PAUSE_MS))) return endedResult();
        continue;
      }
      if (outcome.kind === 'stale') {
        // Every try can lead to a question, so one restless button must not ask again and again.
        if (++changes > MAX_CHANGES_IN_A_ROW) return result('stopped', SAY.keptChanging);
        remember(label, `the screen changed, look again: ${reason}`);
        if (changes >= 3 && !(await sleep(PAUSE_MS))) return endedResult();
        continue;
      }
      // Say what went wrong and let the model try another way, up to a limit.
      failedSteps.set(same, (failedSteps.get(same) ?? 0) + 1);
      remember(label, `failed: ${reason}`);
      if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
    }
  } catch {
    // A hook or the driver threw. No internal error text reaches the user.
    return end.signal.aborted ? endedResult() : result('failed', SAY.wentWrong);
  } finally {
    // As the user had it. After a stop nothing is pressed any more, and the driver does nothing when another window is in front.
    if (zoomed?.by && !end.signal.aborted) {
      const { by, seen } = zoomed;
      await race((s) => driver.act({ action: 'zoom', direction: by > 0 ? 'out' : 'in', times: Math.abs(by) }, seen, s));
    }
    if (budgetTimer !== undefined) clearTimeout(budgetTimer);
    signal.removeEventListener('abort', onCallerAbort);
    end.abort(); // anything still running is told to stop
  }
}
