// The life of one agent task: its questions, and the one place where every task ends. Nothing here imports Electron: the assistant passes in its panel, glow and driver.
import type { AskedQuestion, MeantQuestion } from './desktopAssistantAgentAsked';
import { randomUUID } from 'node:crypto';
import { runDesktopAssistantAgent, withAlready, type AgentAlready, type AgentChoice, type AgentDriver, type AgentHeard, type AgentHooks, type AgentStep } from './desktopAssistantAgent';
import { modelObservation, visibleElementName, type AgentAction, type AgentElement, type AgentObservation, type AgentRect, type AgentScreenshot } from './desktopAssistantAgentActions';
import type { InstantOrder } from './desktopAssistantInstant';
import type { AgentDestinations, AssistantOwnerEvent, AssistantOwnerUpdate } from './desktopAssistantProtocol';

export const AGENT_QUESTION_MS = 60_000;
/** For an answer that began within the minute: the rest of the speech and its transcript. */
export const AGENT_ANSWER_GRACE_MS = 20_000;
/** Words that follow the request this closely are the rest of it: the user only took a breath. */
export const AGENT_CONTINUED_MS = 6_000;
const MAX_HEARD = 20;
/** After this long, words count as being about the work: a correction must not wait for a slow connection. */
export const AGENT_SORT_MS = 5_000;
/** An answer that comes later than this is about something that is long past. */
const ASIDE_ANSWER_MS = 45_000;
/** For a plain order such as "scroll down". */
const INSTANT_MS = 5_000;
const ASIDE_STEPS = 12;
const LOOKING = 'Looking at the window';
const THINKING = 'Working out the next step';
/** Physical pixels on each side of the spot of a click without a control. */
const SPOT = 14;

const SAY = {
  stopped: 'Stopped. Nothing else was done.',
  notStarted: 'Your AI settings just changed, so I didn’t start. Nothing was sent. Ask me again.',
} as const;

/** What goes on the screen, in physical pixels: blocks of text, and frames around what they are about. */
export type AgentView = {
  /** The window it is about. */
  hwnd: string;
  notes: { title?: string; text: string; near?: AgentRect }[];
  marks: { box: AgentRect; pick?: { name: string; choose(): void }; loop?: true }[];
};

export type AgentTaskHost = {
  send(event: AssistantOwnerEvent): void;
  /** The turn on the panel now. Its id changes when a question starts listening. */
  turn(): { id: string; session: string } | undefined;
  /** `goal`: the whole task in a few words. `wanted`: the label asks something of the user. */
  showStep(label: string, destinations: AgentDestinations, about?: { goal: string; wanted?: true; slow?: true }): void;
  /** `answer` is called at most once, with the token flow's protection against a late or repeated press. */
  /** Shows the question on the screen and listens for the user's reply. */
  listen(question: string, view: AgentView, goal: string): void;
  /** The task is over: shows the message and listens for the next request. `fromScreen`: the model wrote it, maybe from what it read there. */
  finish(message: string, fromScreen?: true, view?: AgentView): void;
  /** Answers a question that was asked while the task works, without touching the task. */
  tell(answer: string, question: string, view: AgentView): void;
  /** Takes all notes off the screen when that is what the words ask for. */
  clears(words: string): boolean;
  /** Takes the question, notes and frames off the screen. */
  closeView(): void;
  /** While passive, the panel cannot take the focus from the window the task works in. */
  setPassive(passive: boolean): void;
  /** The user is typing into the panel, so nothing may take the focus from it. */
  typing?(): boolean;
  /** The mouse looks like Yap Yap's while that works with it, and like the user's own at any other time. */
  showPointer(own: boolean): void;
  createDriver(destinations: AgentDestinations): AgentDriver;
  /** The window in front. */
  front(): string;
  /** The places where two pictures of a window differ, in pixels of the picture. */
  differences(before: AgentScreenshot, now: AgentScreenshot): { x: number; y: number }[];
  /** The task did nothing, and its request is answered without one. */
  /** `rest`: what the user added to their request while the task looked at the screen. */
  handBack(rest: string): void;
  pauseIdle(): void;
  resumeIdle(): void;
};

type Task = {
  task: string;
  /** The turn it was asked in. */
  id: string;
  session: string;
  /** The user's own words. */
  request: string;
  destinations: AgentDestinations;
  abort: AbortController;
  /** A step is being carried out. */
  acting?: true;
  /** The task in a few words: the user's own, until the model has put it shorter. */
  goal: string;
  /** What an earlier step had done when it was cut short. */
  already?: AgentAlready;
  /** The task was stopped during a step. These are its last words, once the step has said what it had done. */
  lastWords?: string;
  step?: { id: string; done(text?: string, error?: string): void; again?(): void; /** The reply came while words were being sorted. */ held?(): void };
  /** What the microphone picked up while the task worked. */
  heard: AgentHeard[];
  /** Words that are being sorted, oldest first. */
  unsorted: Aside[];
  /** Questions and talk. They change nothing, but one that was really a correction must not be lost: the next step and the checks see them. */
  talk: string[];
  asked: string[];
  /** What was answered already, by the words. */
  answers: Map<string, string>;
  /** `unsorted` and `talk` for the checks. */
  overheard: readonly string[];
  /** Some of what was sorted already is about the work. */
  redo?: boolean;
  /** Called once nothing is unsorted. */
  sorted: Set<() => void>;
  /** What the task is doing, unless it only looks and thinks, what it did, and what it saw last. */
  doing: string;
  steps: AgentStep[];
  seen?: AgentObservation;
  /** Until when more words count as the rest of the request. */
  continuedUntil: number;
  question?: { done(text?: string): void; speaking: boolean; late: boolean };
};

type Aside = { id: string; text: string; continued: boolean; sort?: 'question' | 'change' | 'other'; timer?: ReturnType<typeof setTimeout> };

/** For this long after it was taken, a look at the screen from before the task counts as what is there. */
const LOOK_AGE_MS = 3_000;
/** A pause in a long sentence is no end, and every guess sends a picture, which holds up a slow connection. */
const MAX_GUESSES = 2;

type Ahead = {
  turn: string;
  look: string;
  driver: AgentDriver;
  abort: AbortController;
  /** Taken when the user began to speak. The first step is worked out from it. */
  first: Promise<AgentObservation | undefined>;
  /** Taken when they went quiet. The task works with this one. */
  second?: { at: number; seen: Promise<AgentObservation | undefined> };
  guessed: string[];
};

/** Whether the second look shows the same as the first one: for a press (counters and clocks may go on), or in everything. */
export function sameView(first: AgentObservation, second: AgentObservation, differences: AgentTaskHost['differences']): { press: boolean; exact: boolean } {
  const controls = (seen: AgentObservation, name = (text: string) => text) =>
    JSON.stringify([seen.window.hwnd, name(seen.window.title), ...seen.elements.map(e => [e.id, e.kind, name(e.name), e.on, e.disabled, e.focused, e.bounds])]);
  const press = controls(first, text => text.replace(/\d+/g, '#')) === controls(second, text => text.replace(/\d+/g, '#'));
  if (!press || controls(first) !== controls(second)) return { press, exact: false };
  const [before, now] = [first.screenshot, second.screenshot];
  if (!before || !now) return { press, exact: before === now };
  // The cursor blinks in the field that has the focus.
  const field = second.elements.find(e => e.focused && e.editable)?.bounds;
  const { left, top, right, bottom } = now.window;
  const [across, down] = [now.width / (right - left), now.height / (bottom - top)];
  const inField = ({ x, y }: { x: number; y: number }) => Boolean(field) && x >= (field!.left - left) * across && x <= (field!.right - left) * across && y >= (field!.top - top) * down && y <= (field!.bottom - top) * down;
  return { press, exact: differences(before, now).every(inField) };
}

function destinationsFrom(value: unknown): AgentDestinations | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { text, image, sees } = value as Partial<AgentDestinations>;
  const name = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 120;
  if (!name(text) || (image !== undefined && !name(image))) return undefined;
  return { text, ...(image !== undefined ? { image, ...(sees === true ? { sees } : {}) } : {}) };
}
const same = (a: AgentDestinations | undefined, b: AgentDestinations | undefined) =>
  Boolean(a && b && a.text === b.text && a.image === b.image && a.sees === b.sees);

/** The place a step is about, to show it with the question. */
function spotOf(action: AgentAction, observation: AgentObservation): AgentRect | undefined {
  if (action.action === 'click_at') {
    const shot = observation.screenshot;
    if (!shot) return undefined;
    const { left, top, right, bottom } = shot.window;
    const x = Math.round(left + (action.x * (right - left)) / shot.width);
    const y = Math.round(top + (action.y * (bottom - top)) / shot.height);
    return { left: Math.max(left, x - SPOT), top: Math.max(top, y - SPOT), right: Math.min(right, x + SPOT), bottom: Math.min(bottom, y + SPOT) };
  }
  if (action.action === 'keys') {
    const focused = observation.elements.filter(e => e.focused);
    return focused.length === 1 ? focused[0].bounds : undefined;
  }
  if (action.action !== 'click' && action.action !== 'type') return undefined;
  const found = observation.elements.filter(e => (action.element === undefined ? e.focused : e.id === action.element));
  return found.length === 1 ? found[0].bounds : undefined;
}

const sameBox = (a: AgentRect, b: AgentRect) => a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

const PLACE_KINDS = /^(?:Pane|Window|Document|Group|List|Tree|Table|DataGrid|Menu|MenuBar|ToolBar|TitleBar|StatusBar|Tab|ScrollBar)$/;
/** The one thing on the screen that an answer names, such as "Active" in "Windows is Active". Undefined when it names none, or several equally. */
export function elementNamed(message: string, { elements, window }: AgentObservation): AgentElement | undefined {
  const plain = (text: string) => ` ${text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
  const said = plain(message);
  const title = plain(window.title);
  const named = elements.filter(e => !e.secret && !PLACE_KINDS.test(e.kind)).map(e => ({ e, name: plain(e.name) }))
    .filter(({ name }) => name.trim().length > 2 && said.includes(name) && !title.includes(name));
  const longest = Math.max(0, ...named.map(({ name }) => name.length));
  const best = named.filter(({ name }) => name.length === longest);
  return best.length === 1 ? best[0].e : undefined;
}

/** The last words of a task, next to what they are about. `asked`: they answer a question, so what they name is circled. */
export function answerView(message: string, action: AgentAction, observation: AgentObservation, asked: boolean): AgentView {
  const { hwnd, notes, marks } = agentView(action, observation);
  const about = action.action === 'done' ? observation.elements.find(e => e.id === action.about) : undefined;
  const said = marks.length ? undefined : about ?? elementNamed(message, observation);
  // Nothing can be put next to what is not on the screen.
  const named = said?.offscreen ? undefined : said;
  const near = marks[0]?.box ?? named?.bounds;
  return { hwnd, notes: [{ text: message, ...(near ? { near } : {}) }, ...notes.filter(({ text }) => text !== message)],
    marks: [...marks, ...(named && asked ? [{ box: named.bounds }] : [])].map(({ box }) => ({ box, loop: true as const })) };
}

/** A question or the last words of a task as they go on the screen. */
export function agentView(action: AgentAction, observation: AgentObservation, question?: string, choose?: (element: AgentElement) => void): AgentView {
  const find = (id?: string) => observation.elements.find(e => id !== undefined && e.id === id);
  const about = action.action === 'ask_user' ? (action.about ?? []).flatMap(id => find(id) ?? []) : [];
  const names = about.map(visibleElementName);
  // Two that are called the same can't be told apart by the answer, so then the user has to say which.
  const choice = choose && about.length > 1 && names.every(name => name) && new Set(names).size === names.length;
  const spot = spotOf(action, observation);
  const boxes = spot ? [spot] : about.map(e => e.bounds);
  const near = boxes.length ? {
    left: Math.min(...boxes.map(b => b.left)), top: Math.min(...boxes.map(b => b.top)),
    right: Math.max(...boxes.map(b => b.right)), bottom: Math.max(...boxes.map(b => b.bottom)),
  } : undefined;
  const notes = (action.action === 'ask_user' || action.action === 'done' ? action.notes ?? [] : []).map(({ text, element }) => {
    const at = find(element)?.bounds;
    return { text, ...(at ? { near: at } : {}) };
  });
  return {
    hwnd: observation.window.hwnd,
    notes: [...(question ? [{ ...(action.action === 'ask_user' && action.title ? { title: action.title } : {}), text: question, ...(near ? { near } : {}) }] : []), ...notes],
    marks: action.action === 'done'
      ? (action.notes ?? []).flatMap(({ element }) => find(element)?.bounds ?? []).map(box => ({ box }))
      : boxes.map((box, i) => ({ box, ...(choice ? { pick: { name: names[i], choose: () => choose(about[i]) } } : {}) })),
  };
}

/** The whole utterance is an order to stop, so it needs no AI. Longer sentences and other languages go to the model. */
const STOP = /^(?:(?:please|ok|okay|hey|no|yap yap)\s+)*(?:stop|wait|cancel|abort|enough|hold on|never ?mind|stopp|halt|warte|arr[eê]te|attends|para|espera|dur|bekle|توقف|وقف|اوقف|أوقف|استن[ىي]|كفاية|خلاص|بس)(?:\s+(?:it|that|now|please|working|the task|stop|wait))*$/iu;
const plainWords = (text: string) => text.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
export const isAgentStopWord = (text: string) => STOP.test(plainWords(text));

/** Nothing but a yes, so "yes, but only the first one" is none. A command runs on it. */
const YES = /^(?=.*[^\s])(?:(?:yes|yeah|yep|yup|sure|ok|okay|alright|go ahead|go for it|do it|do that|run it|run that|run the command|allow|allow it|approve|approve it|of course|definitely|absolutely|please do|that s fine|sounds good|ja|jawohl|mach das|mach es|natürlich|oui|d accord|vas y|bien sûr|sí|si|claro|dale|hazlo|vale|sim|pode|evet|olur|tamam|yap|да|давай|نعم|ايوه|ايوة|أيوه|أيوة|اه|آه|تمام|ماشي|موافق|اعملها|شغله|شغلها|يلا)(?: |$)(?:(?:please|bitte|por favor|lütfen|من فضلك|لو سمحت)(?: |$))?)+$/iu;
const NO = /^(?:(?:no|nope|nah|not now|don t|don t do it|don t do that|don t run it|do not|do not run it|no thanks|no thank you|please don t|skip it|leave it|forget it|nein|nicht|lass es|non|não|não faz|hayır|yapma|нет|لا|لأ|متعملش|متشغلوش|متشغلهاش|مش دلوقتي|سيبه|سيبها)(?: |$))+$/iu;
export const isSpokenYes = (text: string) => YES.test(plainWords(text));
/** A question back, or a yes with a condition such as "but wait until I close Discord". Models let some of those pass for a yes. */
export const hasCondition = (text: string) => /[?؟？]/u.test(text)
  || /(?<!\p{L})(?:but|once|when|if|later|minutes?|hours?|only|except|unless|until|till|after|before|wait|stop|instead|not|don t|aber|nur|erst|mais|pero|solo|mas|ama|sadece|но|только|بس|لكن|لما|استن[ىي])(?!\p{L})/iu.test(plainWords(text).replace(/\bwhy not\b/gi, ''));
export const isSpokenNo = (text: string) => NO.test(plainWords(text));

/**
 * An order to take the blocks off the screen. `asking`: the words can also answer the question, as in "Shall I clear the
 * list?", so then only the ones that can't.
 */
export function isClearWord(text: string, asking = false): boolean {
  const words = plainWords(text);
  if (/^(?:please )?(?:clear|clear (?:the |my )?(?:screen|notes)|(?:remove|hide) (?:the |your )?notes|امسح الشاشة|نظف الشاشة|ekranı temizle|limpia la pantalla|efface l écran)(?: please)?$/iu.test(words)) return true;
  return !asking && /^(?:please )?(?:clear (?:it|all|that|them|everything|all of (?:it|them))|hide (?:it|that|them|everything))(?: please)?$/iu.test(words);
}

export function createDesktopAssistantAgentTask(host: AgentTaskHost) {
  /** Undefined until the owner has said anything. Only the owner's word lets a task start, and only with the models it named. */
  let setting: { on: boolean; destinations?: AgentDestinations } | undefined;
  let current: Task | undefined;
  let warmed = false;
  /** What was done for a request that is still being spoken. */
  let ahead: Ahead | undefined;

  function dropAhead() {
    ahead?.abort.abort();
    ahead = undefined;
  }
  const waiting = new Set<() => void>();
  /** Questions that are being answered. They outlive the task they were asked during, but not a stop. */
  const asides = new Map<string, { task: Task; text: string; at: number; seen?: AgentObservation }>();

  /** Applies what is known by now, in the order it was said. */
  function applySorted(task: Task) {
    let changed = false;
    while (task.unsorted[0]?.sort) {
      const { sort, text, continued } = task.unsorted[0];
      task.unsorted = task.unsorted.slice(1);
      // The rest of a request is easily taken for talk, and it may not be lost.
      if (sort === 'change' || (sort === 'other' && continued)) {
        task.heard = [...task.heard, { text, continued }].slice(-MAX_HEARD);
        changed = true;
        continue;
      }
      task.talk = [...task.talk, text].slice(-MAX_HEARD);
      if (sort === 'question') task.asked = [...task.asked, text].slice(-MAX_HEARD);
    }
    noteOverheard(task);
    if (task.unsorted.length) { task.redo ||= changed; return; }
    changed ||= Boolean(task.redo);
    task.redo = undefined;
    for (const done of task.sorted) done();
    task.sorted.clear();
    const { step } = task;
    if (changed && step?.again) { step.held = undefined; step.again(); } else step?.held?.();
  }
  /** So that the model does not end the work to say it. */
  const withAnswer = (task: Task, text: string) => (task.answers.has(text) || task.asked.includes(text) ? `${text} (you have answered this${task.answers.has(text) ? `: ${task.answers.get(text)}` : ''})` : text);
  function noteOverheard(task: Task) {
    const now = [...task.talk, ...task.unsorted.map(({ text }) => text)];
    if (now.length !== task.overheard.length || now.some((text, i) => text !== task.overheard[i])) task.overheard = now;
  }

  /** The only way a task ends. A second call, or one for an older task, does nothing. */
  function end(task: Task, message?: string, { fromScreen, view }: { fromScreen?: true; view?: AgentView } = {}) {
    if (current !== task) return;
    current = undefined;
    task.abort.abort();
    for (const { timer } of task.unsorted) clearTimeout(timer);
    for (const done of task.sorted) done();
    host.showPointer(false);
    host.closeView();
    host.send({ kind: 'agent-end', task: task.task });
    host.setPassive(false);
    host.resumeIdle();
    if (message !== undefined) { if (view) host.finish(message, fromScreen, view); else if (fromScreen) host.finish(message, fromScreen); else host.finish(message); }
    for (const over of waiting) over();
    waiting.clear();
  }

  async function run(task: Task) {
    const show = (label: string, wanted?: true) => {
      if (current !== task || task.lastWords !== undefined) return;
      // The user has to do something, so the mouse is theirs.
      if (wanted) host.showPointer(false);
      if (label !== LOOKING && label !== THINKING) task.doing = label;
      host.showStep(label, task.destinations, { goal: task.goal, ...(wanted ? { wanted } : {}) });
    };
    show(LOOKING);

    const early = ahead?.turn === task.id ? ahead : undefined;
    ahead = undefined;
    if (early) task.abort.signal.addEventListener('abort', () => early.abort.abort(), { once: true });
    /** The look from before the task, when it still counts, and how much of it is as it was when the first step was worked out. */
    let from: { observation: AgentObservation; press: boolean; exact: boolean } | undefined;
    const lookedAhead = async (): Promise<AgentObservation | undefined> => {
      if (!early?.second) return undefined;
      const [first, second] = await Promise.all([early.first, early.second.seen]);
      if (!second || second.own || host.front() !== second.window.hwnd || performance.now() - early.second.at > LOOK_AGE_MS) return undefined;
      from = { observation: second, ...(first ? sameView(first, second, host.differences) : { press: false, exact: false }) };
      return second;
    };
    let looked = false;

    let driver: AgentDriver | undefined;
    /** One short question for the AI about the step that is waiting. */
    const ask = (what: { kind: 'agent-check'; question: AskedQuestion } | { kind: 'agent-meant'; question: MeantQuestion } | { kind: 'agent-label'; label: string }, signal: AbortSignal) => new Promise<string | undefined>(resolve => {
      const turn = host.turn();
      if (current !== task || signal.aborted || !turn || turn.session !== task.session) return resolve(undefined);
      const id = randomUUID();
      const done = (text?: string) => {
        if (task.step?.id === id) task.step = undefined;
        resolve(text);
      };
      task.step = { id, done };
      signal.addEventListener('abort', () => done(), { once: true });
      host.send({ ...what, id: turn.id, session: task.session, task: task.task, step: id });
    });
    const hooks: AgentHooks = {
      now: () => performance.now(),
      progress: show,
      slow: () => { if (current === task && task.lastWords === undefined) host.showStep(THINKING, task.destinations, { goal: task.goal, slow: true }); },
      goal: goal => { task.goal = goal; },
      typing: () => host.typing?.() === true,
      heard: () => task.heard,
      overheard: () => task.overheard,
      sorting: () => (task.unsorted.length ? new Promise<void>(resolve => { task.sorted.add(resolve); }) : undefined),
      asked: (question, signal) => ask({ kind: 'agent-check', question }, signal),
      meant: (question, signal) => ask({ kind: 'agent-meant', question }, signal),
      translate: (label, signal) => ask({ kind: 'agent-label', label }, signal),
      decide: (request, steps, observation, signal) => new Promise(resolve => {
        const turn = host.turn();
        if (current !== task || signal.aborted || !turn || turn.session !== task.session) return resolve(undefined);
        const id = randomUUID();
        const finish = (text?: string, error?: string) => {
          if (task.step?.id === id) task.step = undefined;
          resolve(text ?? (error ? { error } : undefined));
        };
        // Whether the reply still counts depends on what the user has just said.
        const done = (text?: string, error?: string) => {
          if (task.unsorted.length && task.step?.id === id) task.step.held = () => finish(text, error);
          else finish(text, error);
        };
        signal.addEventListener('abort', () => finish(), { once: true });
        task.steps = steps.slice(-ASIDE_STEPS);
        show(THINKING);
        // A picture only goes where the user was told pictures go.
        const { screenshot, ...withoutPicture } = observation;
        const picture = task.destinations.image ? screenshot : undefined;
        const planned = early?.guessed.length && from?.press && from.observation === observation && !steps.length && !task.heard.length ? { look: early.look, exact: from.exact } : undefined;
        const ask = () => host.send({
          kind: 'agent-step', id: turn.id, session: task.session, task: task.task, step: id, request,
          steps: steps.map(({ action, outcome }) => ({ action, outcome })),
          observation: modelObservation(picture ? observation : withoutPicture),
          ...(picture ? { pngDataUrl: picture.pngDataUrl, ...(observation.closer ? { closerPngDataUrl: observation.closer } : {}) } : {}),
          ...(planned && !task.heard.length ? { ahead: planned } : {}),
          ...(task.heard.length ? { heard: task.heard.map(({ text }) => withAnswer(task, text)) } : {}),
          ...(task.asked.length ? { asked: task.asked.map(text => withAnswer(task, text)) } : {}),
        });
        // New words make the answer that is on its way out of date. Once only, or a video in the room would hold up every step.
        task.step = { id, done, again: () => { if (task.step?.id === id) task.step.again = undefined; ask(); } };
        ask();
      }),
      ask: (question, signal, about) => new Promise(resolve => {
        const done = (answer?: string | AgentChoice) => {
          if (task.question !== open) return;
          task.question = undefined;
          if (current === task) host.closeView();
          clearTimeout(timer);
          // The panel still shows the question, and the next look at the window takes a moment.
          if (answer !== undefined) show(LOOKING);
          resolve(answer);
        };
        const open = { done, speaking: false, late: false };
        // The minute is for silence, so an answer that has begun may still finish.
        let timer = setTimeout(() => {
          if (!open.speaking) { done(); return; }
          open.late = true;
          timer = setTimeout(() => done(), AGENT_ANSWER_GRACE_MS);
        }, AGENT_QUESTION_MS);
        task.question = open;
        host.showPointer(false);
        signal.addEventListener('abort', () => done(), { once: true });
        const put = (observation: AgentObservation, action: AgentAction) =>
          host.listen(question, agentView(action, observation, question, element => void choose(element, observation, action)), task.goal);
        /** The list may have scrolled under the frame, so the click counts only if the same thing is still in it. */
        const choose = async (element: AgentElement, observation: AgentObservation, action: AgentAction) => {
          if (task.question !== open) return;
          show(LOOKING);
          const now = await driver?.observe(signal).catch(() => undefined);
          if (task.question !== open || signal.aborted) return;
          const here = now?.window.hwnd === observation.window.hwnd ? now : undefined;
          const again = (e: AgentElement) => {
            const same = here?.elements.filter(other => other.name === e.name && other.kind === e.kind) ?? [];
            return same.length === 1 ? same[0] : undefined;
          };
          const found = again(element);
          if (found && sameBox(found.bounds, element.bounds)) { done({ chose: element.name }); return; }
          // Asked once more, with the frames where the things are now. What can't be seen any more gets none.
          if (action.action !== 'ask_user') return;
          const about = (action.about ?? []).flatMap(id => observation.elements.filter(e => e.id === id)).flatMap(e => again(e)?.id ?? []);
          put(here ?? { ...observation, elements: [] }, { ...action, about, notes: undefined });
        };
        if (about) put(about.observation, about.action);
        else host.listen(question, { hwnd: '', notes: [{ text: question }], marks: [] }, task.goal);
      }),
    };

    let message: string;
    let fromScreen: true | undefined;
    let view: AgentView | undefined;
    try {
      const used = driver = host.createDriver(task.destinations);
      const watched: AgentDriver = {
        // All that the driver can do. Named one by one, what was added later was missing here, and only here.
        ...used,
        observe: async signal => {
          const seen = looked ? await used.observe(signal) : (looked = true, await lookedAhead() ?? await used.observe(signal));
          if (seen && !seen.own) task.seen = seen;
          return seen;
        },
        act: async (action, observation, signal) => {
          if (signal.aborted || current !== task) return { ok: false, kind: 'failed', reason: 'Stopped.' };
          task.acting = true;
          host.showPointer(true);
          try {
            const result = await used.act(action, observation, signal);
            task.already = result.ok ? undefined : result.already ?? task.already;
            return result;
          } finally {
            task.acting = undefined;
          }
        },
      };
      const result = await runDesktopAssistantAgent(task.request, watched, hooks, task.abort.signal);
      if (result.outcome === 'handed' && task.lastWords === undefined && current === task) {
        const rest = [...task.heard, ...task.unsorted].filter(({ continued }) => continued).map(({ text }) => text);
        // They go along with the request now.
        for (const { id, continued } of task.unsorted) if (continued) asides.delete(id);
        end(task);
        host.handBack(rest.join(' '));
        return;
      }
      message = task.lastWords === undefined ? result.message : withAlready(task.lastWords, result.already);
      if (result.outcome === 'done' && task.lastWords === undefined) {
        fromScreen = true;
        if (result.shown) view = answerView(result.message, result.shown.action, result.shown.observation, result.steps <= 1);
      }
    } catch {
      message = 'Something went wrong, so I stopped.';
    }
    end(task, message, { fromScreen, view });
  }

  function stop(): boolean {
    const task = current;
    if (!task) return false;
    if (task.lastWords !== undefined) return true;
    asides.clear();
    if (!task.acting) { end(task, withAlready(SAY.stopped, task.already)); return true; }
    // The step is told to stop now. The message waits a moment, because a click or some text may have gone through.
    task.lastWords = SAY.stopped;
    task.abort.abort();
    host.closeView();
    host.showStep('Stopping', task.destinations, { goal: task.goal, wanted: true });
    return true;
  }

  return {
    /** A task is working or waiting for the user. */
    active: () => current !== undefined,
    asking: () => current?.question !== undefined,
    /** Whether requests begin with a look at the screen: there is a model that sees. */
    sees: () => setting?.on === true && Boolean(setting.destinations?.image),
    /** Whether the owner has said anything about tasks. Until it does, and off Windows, there are none. */
    known: () => setting !== undefined,
    /** Does a plain order at once. False when it did not happen, and then it is a request like any other. */
    async instant(order: InstantOrder): Promise<boolean> {
      if (current || !setting?.on) return false;
      const driver = host.createDriver(setting.destinations ?? { text: '' });
      return (await driver.instant?.(order, AbortSignal.timeout(INSTANT_MS)).catch(() => undefined))?.ok === true;
    },
    stop,
    /** Resolves once no task is left, which after a stop can take a moment. */
    settled: () => new Promise<void>(resolve => { if (current) waiting.add(resolve); else resolve(); }),
    /** Ends a task without a word, because the session itself is over. */
    drop() { dropAhead(); asides.clear(); if (current) end(current); },
    dropAhead,
    /** The owner page is gone, and what it said with it. */
    forgetOwner() {
      setting = undefined;
      stop();
    },
    sessionStarted() {
      if (!setting?.on || warmed) return;
      warmed = true;
      void host.createDriver(setting.destinations ?? { text: '' }).warmUp?.();
    },
    ownerSetting(msg: Extract<AssistantOwnerUpdate, { phase: 'agent-setting' }>) {
      setting = msg.on === true ? { on: true, destinations: destinationsFrom(msg.destinations) } : { on: false };
      if (!setting.on) stop();
    },
    propose(msg: Extract<AssistantOwnerUpdate, { phase: 'propose-task' }>, request: string) {
      const turn = host.turn();
      const destinations = destinationsFrom(msg.destinations);
      if (current || !turn || typeof msg.task !== 'string' || !msg.task || msg.task.length > 100) return;
      if (!destinations || !setting?.on || !same(destinations, setting.destinations)) {
        host.send({ kind: 'agent-end', task: msg.task });
        host.finish(SAY.notStarted);
        return;
      }
      const task: Task = { task: msg.task, id: turn.id, session: turn.session, request, goal: request, destinations, abort: new AbortController(), heard: [], unsorted: [], talk: [], asked: [], answers: new Map(), overheard: [], sorted: new Set(), doing: '', steps: [], continuedUntil: performance.now() + AGENT_CONTINUED_MS };
      current = task;
      host.pauseIdle();
      // The panel must not itself move the focus away from the window the task is about.
      host.setPassive(true);
      void run(task);
    },
    reply(msg: Extract<AssistantOwnerUpdate, { phase: 'agent-reply' }>) {
      if (!current || msg.task !== current.task || !current.step || msg.step !== current.step.id) return;
      current.step.done(typeof msg.text === 'string' ? msg.text : undefined, typeof msg.error === 'string' ? msg.error : undefined);
    },
    /**
     * Words that were picked up while the task works. A question is answered while the work goes on. Only what is about the
     * work itself makes it think again, and an order to stop needs no AI.
     */
    heard(msg: Extract<AssistantOwnerUpdate, { phase: 'task-heard' }>) {
      const task = current;
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      if (!task || msg.task !== task.task || task.question || !text || text.length > 1000) return;
      if (isAgentStopWord(text)) { stop(); return; }
      if (host.clears(text)) return;
      const now = performance.now();
      const continued = now <= task.continuedUntil;
      if (continued) task.continuedUntil = now + AGENT_CONTINUED_MS;
      const aside: Aside = { id: randomUUID(), text, continued };
      aside.timer = setTimeout(() => { aside.sort ??= 'change'; if (current === task) applySorted(task); }, AGENT_SORT_MS);
      task.unsorted = [...task.unsorted, aside].slice(-MAX_HEARD);
      noteOverheard(task);
      for (const [id, { at }] of asides) if (now - at > ASIDE_ANSWER_MS) asides.delete(id);
      asides.set(aside.id, { task, text, at: now, ...(task.seen ? { seen: task.seen } : {}) });
      const { screenshot, ...seen } = task.seen ?? {} as Partial<AgentObservation>;
      host.send({
        kind: 'agent-aside', task: task.task, aside: aside.id, words: text, request: task.request, goal: task.goal, doing: task.doing,
        steps: task.steps.map(({ action, outcome }) => ({ action, outcome })),
        ...(task.seen ? { observation: modelObservation(seen as AgentObservation) } : {}),
        ...(screenshot && task.destinations.image ? { pngDataUrl: screenshot.pngDataUrl } : {}),
      });
    },
    /** The same for words that the user typed. */
    typed(text: string) { if (current) this.heard({ phase: 'task-heard', id: '', task: current.task, text }); },
    /** What the words turned out to be. */
    sorted(msg: Extract<AssistantOwnerUpdate, { phase: 'aside-sorted' }>) {
      const about = asides.get(msg.aside);
      if (!about || !['question', 'change', 'other'].includes(msg.sort)) return;
      const { task } = about;
      const aside = task.unsorted.find(({ id }) => id === msg.aside);
      if (current !== task || !aside || aside.sort) return;
      clearTimeout(aside.timer);
      aside.sort = msg.sort;
      applySorted(task);
    },
    /** The answer to a question from the middle of the work. It counts when the work is over by now, too. */
    answered(msg: Extract<AssistantOwnerUpdate, { phase: 'aside-answered' }>) {
      const asked = asides.get(msg.aside);
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      asides.delete(msg.aside);
      if (!asked || !text || text.length > 2_000 || performance.now() - asked.at > ASIDE_ANSWER_MS) return;
      const { seen } = asked.task;
      asked.task.answers.set(asked.text, text.slice(0, 200));
      const meant = typeof msg.about === 'string' ? asked.seen?.elements.find(({ id }) => id === msg.about) : undefined;
      // The work went on meanwhile, so it has to be where it was.
      const element = meant && seen?.window.hwnd === asked.seen?.window.hwnd ? seen?.elements.find((e) => e.name === meant.name && e.kind === meant.kind && sameBox(e.bounds, meant.bounds)) : undefined;
      host.tell(text, asked.text, { hwnd: seen?.window.hwnd ?? '', notes: [{ text, ...(element ? { near: element.bounds } : {}) }], marks: [] });
    },
    /** The user began to speak. By the time they are done, the screen has been looked at. */
    lookAhead(turn: string) {
      if (current || !setting?.on || !setting.destinations?.image || ahead?.turn === turn) return;
      dropAhead();
      const driver = host.createDriver(setting.destinations);
      const abort = new AbortController();
      ahead = { turn, look: randomUUID(), driver, abort, first: driver.observe(abort.signal).catch(() => undefined), guessed: [] };
    },
    /** They paused. If that was the end, the task needs to know what is on the screen now. */
    quiet(turn: string) {
      const mine = ahead;
      if (mine?.turn !== turn) return;
      // One look at a time: a third one waits for the second.
      const before = mine.second?.seen ?? mine.first;
      const second: NonNullable<Ahead['second']> = { at: Infinity, seen: before.then(() => {
        if (mine.abort.signal.aborted) return undefined;
        second.at = performance.now();
        return mine.driver.observe(mine.abort.signal);
      }).catch(() => undefined) };
      mine.second = second;
    },
    /** What they seem to have said. The first step is worked out for it, and nothing is done. */
    async guess(turn: string, session: string, text: string) {
      const mine = ahead;
      if (mine?.turn !== turn || mine.guessed.includes(text) || mine.guessed.length >= MAX_GUESSES) return;
      mine.guessed.push(text);
      const seen = await mine.first;
      // The task may have begun meanwhile. It asks for itself then.
      if (ahead !== mine || mine.guessed.at(-1) !== text || !seen || seen.own) return;
      const { screenshot, ...withoutPicture } = seen;
      host.send({ kind: 'think-ahead', id: turn, session, look: mine.look, request: text, observation: modelObservation(screenshot ? seen : withoutPicture), ...(screenshot ? { pngDataUrl: screenshot.pngDataUrl } : {}) });
    },
    /** The user began to answer the question. */
    speech() { if (current?.question) current.question.speaking = true; },
    /** The answer is being transcribed. */
    transcribing() { if (current?.question) host.showStep('Working out what you said', current.destinations, { goal: current.goal }); },
    /** There were no usable words. False when there is no time left to ask again, which ends the task. */
    heardNothing(): boolean {
      const question = current?.question;
      if (!question) return false;
      question.speaking = false;
      if (question.late) question.done();
      return !question.late;
    },
    answer(text: string) { current?.question?.done(text); },
  };
}
