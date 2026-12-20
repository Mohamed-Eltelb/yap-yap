// The life of one agent task: the offer, the confirmation that the setting is on, the cards and questions, and the one
// place where every task ends. Nothing here imports Electron: the assistant passes in its panel, glow and driver.
import { randomUUID } from 'node:crypto';
import { runDesktopAssistantAgent, withAlready, type AgentAlready, type AgentDriver, type AgentHooks } from './desktopAssistantAgent';
import { agentActionPresses, agentEnterField, agentSelectedItem, agentStatedReason, isAgentWholeArea, isPaste, modelObservation, redactAgentValue, type AgentAction, type AgentObservation, type AgentRect } from './desktopAssistantAgentActions';
import type { AgentCard, AgentDestinations, AssistantOwnerEvent, AssistantOwnerUpdate } from './desktopAssistantProtocol';

export const AGENT_CARD_MS = 45_000;
export const AGENT_QUESTION_MS = 60_000;
/** For an answer that began within the minute: the rest of the speech and its transcript. */
export const AGENT_ANSWER_GRACE_MS = 20_000;
export const AGENT_CONFIRM_MS = 5_000;
/** The glow is for the user. A step does not wait longer than this for it. */
const GLOW_WAIT_MS = 1_000;
/** Physical pixels on each side of the spot of a click without a control. */
const SPOT = 14;

const SAY = {
  stopped: 'Stopped. Nothing else was done.',
  settingOff: 'Stopped, because using your mouse and keyboard was turned off.',
  /** The setting may have been saved all the same, so this doesn't say that it is off. */
  notConfirmed: 'I couldn’t confirm that it’s on, so I didn’t start. Nothing was sent. Check it in Settings.',
  offerDeclined: 'Okay, I left it off. Nothing was sent.',
  offerExpired: 'That timed out, so it’s still off. Nothing was sent.',
  notStarted: 'Your AI settings just changed, so I didn’t start. Nothing was sent. Ask me again.',
} as const;

export type AgentTaskHost = {
  send(event: AssistantOwnerEvent): void;
  /** The turn on the panel now. Its id changes when a question starts listening. */
  turn(): { id: string; session: string } | undefined;
  showStep(label: string, destinations: AgentDestinations): void;
  /** `answer` is called at most once, with the token flow's protection against a late or repeated press. */
  showCard(title: string, where: string, card: AgentCard, answer: (accepted: boolean) => void): void;
  closeCard(): void;
  /** Shows the question and listens for the user's reply. */
  listen(question: string): void;
  /** The task is over: shows the message and listens for the next request. `fromScreen`: the model wrote it, maybe from what it read there. */
  finish(message: string, fromScreen?: true): void;
  /** Physical pixels. Resolves true once the glow is on the screen. */
  glow(target: AgentRect, stillCurrent: () => boolean): Promise<boolean>;
  closeGlow(): void;
  /** While passive, the panel cannot take the focus from the window the task works in. */
  setPassive(passive: boolean): void;
  foreground(): string;
  createDriver(destinations: AgentDestinations): AgentDriver;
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
  /** Decided by main from the user's words and the window. Nothing the owner or the model sends can change it. */
  askBeforePressing: boolean;
  stage: 'offer' | 'confirming' | 'running';
  nonce?: string;
  timer?: ReturnType<typeof setTimeout>;
  abort: AbortController;
  /** A step is being carried out. */
  acting?: true;
  /** What an earlier step had done when it was cut short. */
  already?: AgentAlready;
  /** The task was stopped during a step. These are its last words, once the step has said what it had done. */
  lastWords?: string;
  step?: { id: string; done(text?: string): void };
  question?: { done(text?: string): void; speaking: boolean; late: boolean };
};

function destinationsFrom(value: unknown): AgentDestinations | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { text, image } = value as Partial<AgentDestinations>;
  const name = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 120;
  if (!name(text) || (image !== undefined && !name(image))) return undefined;
  return { text, ...(image !== undefined ? { image } : {}) };
}
const same = (a: AgentDestinations | undefined, b: AgentDestinations | undefined) =>
  Boolean(a && b && a.text === b.text && a.image === b.image);

const LINE_BREAKS = /\r\n|[\r\n\u000b\u000c\u0085\u2028\u2029]/g;
/** What is really in a text: line breaks and tabs as symbols, and characters that hide or reorder text by their number. */
export function visibleAgentText(text: string): string {
  return text.replace(LINE_BREAKS, '↵\n').replace(/\t/g, '⇥\t')
    // The joiners (200C, 200D) are part of normal Persian, Arabic and emoji.
    // Some blanks and fillers are no control characters, and look like nothing all the same. FE0F is part of emoji.
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, char => (/[\n\t\u200c\u200d\ufe0f]/.test(char) ? char : `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`));
}

/** The place a step acts on, for the glow. `forCard` also finds where a key goes; without a card, keys are too quick for a glow. */
function spotOf(action: AgentAction, observation: AgentObservation, forCard = false): AgentRect | undefined {
  if (action.action === 'click_at') {
    const shot = observation.screenshot;
    if (!shot) return undefined;
    const { left, top, right, bottom } = shot.window;
    const x = Math.round(left + (action.x * (right - left)) / shot.width);
    const y = Math.round(top + (action.y * (bottom - top)) / shot.height);
    return { left: Math.max(left, x - SPOT), top: Math.max(top, y - SPOT), right: Math.min(right, x + SPOT), bottom: Math.min(bottom, y + SPOT) };
  }
  if (forCard && action.action === 'keys') {
    const focused = observation.elements.filter(e => e.focused);
    return focused.length === 1 ? focused[0].bounds : undefined;
  }
  if (action.action !== 'click' && action.action !== 'type' && action.action !== 'scroll') return undefined;
  const found = observation.elements.filter(e => (action.element === undefined ? action.action === 'type' && e.focused : e.id === action.element));
  return found.length === 1 ? found[0].bounds : undefined;
}

/** One named control with the focus, and not just an area that holds the one that gets the key. */
function focusedControl(observation: AgentObservation): boolean {
  const focused = observation.elements.filter(e => e.focused);
  return focused.length === 1 && Boolean(focused[0].name.trim()) && (focused[0].editable === true || !isAgentWholeArea(focused[0]));
}

function cardFor(action: AgentAction, observation: AgentObservation, destinations: AgentDestinations): AgentCard {
  const notes: string[] = [];
  const target = action.action === 'click' ? observation.elements.find(e => e.id === action.element) : undefined;
  if ((action.action === 'keys' && isPaste(action.combo)) || (target && /\bpaste\b/i.test(target.name))) {
    notes.push(`What you paste will be sent to ${destinations.text}${destinations.image ? ` and ${destinations.image}` : ''}.`);
  }
  if (action.action === 'type' && action.text.search(LINE_BREAKS) >= 0) notes.push('The line break may send the message.');
  const field = agentEnterField(action, observation);
  if (field?.value === '') notes.push('The field is empty.');
  else if (field && field.value === undefined) notes.push('I can’t read what is in the field.');
  else if (field?.valueCut) notes.push('The field holds more text than is shown here.');
  if (action.action === 'keys' && agentActionPresses(action) && !field && !focusedControl(observation)) notes.push('I can’t tell which control this presses.');
  // The title names only the item with the focus.
  const selected = Number(agentSelectedItem(action, observation)?.selection);
  if (selected > 1) notes.push(`This ${agentActionPresses(action) ? 'can open' : 'acts on'} all ${selected} selected items.`);
  const reason = agentStatedReason(action, observation);
  if (reason && 'note' in reason) notes.push(reason.note);
  return {
    kind: 'step',
    notes,
    ...(field?.value ? { field: visibleAgentText(redactAgentValue(field.value)) } : {}),
    ...(reason && 'says' in reason ? { says: visibleAgentText(reason.says) } : {}),
    ...(action.action === 'type' ? { text: visibleAgentText(action.text) } : {}),
    ...(action.action === 'click_at'
      ? { says: action.say?.trim() ? visibleAgentText(action.say.trim()) : 'The AI didn’t say what is there. Look at the marked spot.' } : {}),
  };
}

export function createDesktopAssistantAgentTask(host: AgentTaskHost) {
  /** Undefined until the owner has said anything. Only the owner's word that the setting is on lets a task start. */
  let setting: { on: boolean; destinations?: AgentDestinations } | undefined;
  let current: Task | undefined;
  let warmed = false;
  const waiting = new Set<() => void>();

  /** The only way a task ends. A second call, or one for an older task, does nothing. */
  function end(task: Task, message?: string, { fromScreen, declined }: { fromScreen?: true; declined?: true } = {}) {
    if (current !== task) return;
    current = undefined;
    clearTimeout(task.timer);
    task.abort.abort();
    host.closeCard();
    host.closeGlow();
    host.send({ kind: 'agent-end', task: task.task, ...(declined ? { declined } : {}) });
    host.setPassive(false);
    host.resumeIdle();
    if (message !== undefined) { if (fromScreen) host.finish(message, fromScreen); else host.finish(message); }
    for (const over of waiting) over();
    waiting.clear();
  }

  async function glow(task: Task, target: AgentRect, hwnd: string, signal: AbortSignal): Promise<boolean> {
    const shown = await host.glow(target, () => current === task && !signal.aborted && host.foreground() === hwnd).catch(() => false);
    return shown && !signal.aborted;
  }

  async function run(task: Task) {
    task.stage = 'running';
    clearTimeout(task.timer);
    const show = (label: string) => { if (current === task && task.lastWords === undefined) host.showStep(label, task.destinations); };
    show('Looking at the window');
    /** The card's glow stays on through the step it was for. */
    let lit = false;

    const hooks: AgentHooks = {
      now: () => performance.now(),
      progress: show,
      decide: (request, steps, observation, signal) => new Promise(resolve => {
        const turn = host.turn();
        if (current !== task || signal.aborted || !turn || turn.session !== task.session) return resolve(undefined);
        const id = randomUUID();
        const done = (text?: string) => {
          if (task.step?.id === id) task.step = undefined;
          resolve(text);
        };
        task.step = { id, done };
        signal.addEventListener('abort', () => done(), { once: true });
        show('Working out the next step');
        // A picture only goes where the user was told pictures go.
        const { screenshot, ...withoutPicture } = observation;
        const picture = task.destinations.image ? screenshot : undefined;
        host.send({
          kind: 'agent-step', id: turn.id, session: task.session, task: task.task, step: id, request,
          steps: steps.map(({ action, outcome }) => ({ action, outcome })),
          observation: modelObservation(picture ? observation : withoutPicture),
          ...(picture ? { pngDataUrl: picture.pngDataUrl } : {}),
        });
      }),
      approve: async (action, label, observation, signal) => {
        const spot = spotOf(action, observation, true);
        const pointed = spot ? glow(task, spot, observation.window.hwnd, signal) : Promise.resolve(false);
        // The card for a bare spot means nothing without the glow that shows where it is.
        if (action.action === 'click_at' && !(await pointed)) throw new Error('The spot could not be shown');
        if (signal.aborted || current !== task) return 'no';
        lit = Boolean(spot);
        return new Promise(resolve => {
          const done = (answer: 'yes' | 'no' | 'expired') => {
            clearTimeout(timer);
            signal.removeEventListener('abort', aborted);
            if (current === task) host.closeCard();
            resolve(answer);
          };
          const aborted = () => done('no');
          const timer = setTimeout(() => done('expired'), AGENT_CARD_MS);
          signal.addEventListener('abort', aborted, { once: true });
          host.showCard(label, observation.window.title, cardFor(action, observation, task.destinations), accepted => done(accepted ? 'yes' : 'no'));
        });
      },
      ask: (question, signal) => new Promise(resolve => {
        const done = (text?: string) => {
          if (task.question !== open) return;
          task.question = undefined;
          clearTimeout(timer);
          // The panel still shows the question, and the next look at the window takes a moment.
          if (text !== undefined) show('Looking at the window');
          resolve(text);
        };
        const open = { done, speaking: false, late: false };
        // The minute is for silence, so an answer that has begun may still finish.
        let timer = setTimeout(() => {
          if (!open.speaking) { done(); return; }
          open.late = true;
          timer = setTimeout(() => done(), AGENT_ANSWER_GRACE_MS);
        }, AGENT_QUESTION_MS);
        task.question = open;
        signal.addEventListener('abort', () => done(), { once: true });
        host.listen(question);
      }),
    };

    let message: string;
    let fromScreen: true | undefined;
    try {
      const driver = host.createDriver(task.destinations);
      const withGlow: AgentDriver = {
        observe: signal => driver.observe(signal),
        userMovedMouse: () => driver.userMovedMouse(),
        resetMouse: () => driver.resetMouse(),
        act: async (action, observation, signal) => {
          const spot = lit ? undefined : spotOf(action, observation);
          lit = false;
          task.acting = true;
          try {
            if (spot) {
              let timer: ReturnType<typeof setTimeout> | undefined;
              await Promise.race([
                glow(task, spot, observation.window.hwnd, signal),
                new Promise(resolve => { timer = setTimeout(resolve, GLOW_WAIT_MS); }),
                new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }); }),
              ]);
              clearTimeout(timer);
            }
            if (signal.aborted || current !== task) return { ok: false, kind: 'failed', reason: 'Stopped.' };
            const result = await driver.act(action, observation, signal);
            task.already = result.ok ? undefined : result.already ?? task.already;
            return result;
          } finally {
            task.acting = undefined;
            if (current === task) host.closeGlow();
          }
        },
      };
      const result = await runDesktopAssistantAgent(task.request, withGlow, hooks, task.abort.signal, task.askBeforePressing);
      message = task.lastWords === undefined ? result.message : withAlready(task.lastWords, result.already);
      if (result.outcome === 'done' && task.lastWords === undefined) fromScreen = true;
    } catch {
      message = 'Something went wrong, so I stopped.';
    }
    end(task, message, { fromScreen });
  }

  function offer(task: Task) {
    task.timer = setTimeout(() => end(task, SAY.offerExpired), AGENT_CARD_MS);
    host.showCard('Let Yap Yap use your mouse and keyboard?', '', { kind: 'offer', notes: [], destinations: task.destinations }, accepted => {
      if (current !== task || task.stage !== 'offer') return;
      const turn = host.turn();
      if (!accepted || !turn) { end(task, SAY.offerDeclined, { declined: true }); return; }
      // Pressing "Turn on" starts nothing. The owner's word that the setting is saved does.
      task.stage = 'confirming';
      task.nonce = randomUUID();
      clearTimeout(task.timer);
      task.timer = setTimeout(() => end(task, SAY.notConfirmed), AGENT_CONFIRM_MS);
      host.showStep('Turning it on', task.destinations);
      host.send({ kind: 'enable-agent', id: turn.id, session: task.session, task: task.task, nonce: task.nonce });
    });
  }

  function stop(reason: 'user' | 'setting-off' = 'user'): boolean {
    const task = current;
    if (!task) return false;
    if (task.lastWords !== undefined) return true;
    const message = reason === 'setting-off' ? SAY.settingOff : SAY.stopped;
    if (!task.acting) { end(task, withAlready(message, task.already)); return true; }
    // The step is told to stop now. The message waits a moment, because a click or some text may have gone through.
    task.lastWords = message;
    task.abort.abort();
    host.closeGlow();
    host.showStep('Stopping', task.destinations);
    return true;
  }

  return {
    /** A task is offered, being turned on, working or waiting for the user. */
    active: () => current !== undefined,
    asking: () => current?.question !== undefined,
    /** Whether the owner has said anything about the setting. Until it does, agent mode does not exist. */
    known: () => setting !== undefined,
    stop,
    /** Resolves once no task is left, which after a stop can take a moment. */
    settled: () => new Promise<void>(resolve => { if (current) waiting.add(resolve); else resolve(); }),
    /** Ends a task without a word, because the session itself is over. */
    drop() { if (current) end(current); },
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
      const wasOn = setting?.on === true;
      const destinations = destinationsFrom(msg.destinations);
      setting = msg.on === true ? { on: true, destinations } : { on: false };
      const task = current;
      if (!task) return;
      // While an offer is open the setting is off already, so only a change to off ends it.
      if (!setting.on) { if (wasOn || task.stage !== 'offer') stop('setting-off'); return; }
      if (task.stage !== 'confirming' || msg.confirms === undefined) return;
      if (msg.confirms === task.nonce && same(destinations, task.destinations) 
        && host.turn()?.session === task.session && host.turn()?.id === task.id) void run(task);
      else end(task, SAY.notConfirmed);
    },
    propose(msg: Extract<AssistantOwnerUpdate, { phase: 'propose-task' | 'task-offer' }>, request: string, askBeforePressing = false) {
      const turn = host.turn();
      const destinations = destinationsFrom(msg.destinations);
      if (current || !turn || typeof msg.task !== 'string' || !msg.task || msg.task.length > 100) return;
      const wanted = msg.phase === 'propose-task' ? setting?.on && same(destinations, setting.destinations) : setting && !setting.on;
      if (!destinations || !wanted) {
        host.send({ kind: 'agent-end', task: msg.task });
        host.finish(SAY.notStarted);
        return;
      }
      const task: Task = { task: msg.task, id: turn.id, session: turn.session, request, destinations, askBeforePressing, stage: 'offer', abort: new AbortController() };
      current = task;
      host.pauseIdle();
      // Pressing a card must not itself move the focus away from the window the task is about.
      host.setPassive(true);
      if (msg.phase === 'propose-task') void run(task);
      else offer(task);
    },
    reply(msg: Extract<AssistantOwnerUpdate, { phase: 'agent-reply' }>) {
      if (!current || msg.task !== current.task || !current.step || msg.step !== current.step.id) return;
      current.step.done(typeof msg.text === 'string' ? msg.text : undefined);
    },
    /** The user began to answer the question. */
    speech() { if (current?.question) current.question.speaking = true; },
    /** The answer is being transcribed. */
    transcribing() { if (current?.question) host.showStep('Working out what you said', current.destinations); },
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
