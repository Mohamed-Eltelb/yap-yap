// The agent loop: look at the front window, ask the model for one action, judge its risk, ask the user when needed,
// act, and look again. It is plain TypeScript over an injected driver and hooks, so it never touches Electron or
// Windows and is tested with fakes. It never rejects: every ending is a result the panel can show.
import {
  AGENT_ENTER_REFUSED,
  agentActionPresses,
  agentActionRisk,
  describeAgentAction,
  parseAgentAction,
  type AgentAction,
  type AgentObservation,
} from './desktopAssistantAgentActions';

/** What had already happened when a step did not finish. */
export type AgentAlready = 'typed' | 'typed-all' | 'pressed' | 'maybe-pressed' | 'clicked' | 'maybe-clicked' | 'opened' | 'unknown';
/** `note`: it worked, but the model should know something about it. */
export type AgentActResult = { ok: true; note?: string } | { ok: false; kind: 'stale' | 'window' | 'moved' | 'failed'; reason: string; already?: AgentAlready };

export type AgentStep = { action: string; outcome: string };

export type AgentDriver = {
  /** `undefined` when nothing readable is in front (for example Yap Yap's own window). */
  observe(signal: AbortSignal): Promise<AgentObservation | undefined>;
  /** Gets the whole observation so it can check the target's and the focused element's stamps before sending input. */
  act(action: AgentAction, observation: AgentObservation, signal: AbortSignal): Promise<AgentActResult>;
  userMovedMouse(): boolean;
  resetMouse(): void;
  /** Starts whatever is slow the first time, without looking at a window or sending input. */
  warmUp?(): Promise<void>;
};

export type AgentHooks = {
  decide(task: string, steps: AgentStep[], observation: AgentObservation, signal: AbortSignal): Promise<string | undefined>;
  approve(action: AgentAction, label: string, observation: AgentObservation, signal: AbortSignal): Promise<'yes' | 'no' | 'expired'>;
  ask(question: string, signal: AbortSignal): Promise<string | undefined>;
  progress(label: string): void;
  now(): number;
};

export type AgentResult = { outcome: 'done' | 'stopped' | 'failed' | 'cancelled'; message: string; steps: number; already?: AgentAlready };

export const AGENT_MAX_STEPS = 15;
export const AGENT_MAX_MS = 180_000;
export const AGENT_DECISION_MS = 40_000;

const OBSERVE_RETRY_MS = 1_000;
/** A step that a stop cut short has this long to say what it had already done. The driver needs up to half of it to let go of a button. */
const LAST_WORD_MS = 1_000;
const MAX_FAILURES_IN_A_ROW = 3;
/** How often in a row a step may find that the window or the control is no longer the one it was decided for. */
const MAX_CHANGES_IN_A_ROW = 3;
const MAX_BAD_REPLIES_IN_A_ROW = 2;
const MAX_MESSAGE_CHARS = 300;
const MAX_OUTCOME_CHARS = 200;

// What the user reads. None of these carries error text from the machine.
const SAY = {
  stopped: 'Stopped. Nothing else was done.',
  windowChanged: 'The window changed, so I stopped.',
  keptChanging: 'The screen kept changing, so I stopped.',
  cancelledNo: 'Okay, I cancelled. Nothing else was done.',
  cancelledExpired: 'That timed out, so I cancelled. Nothing else was done.',
  cancelledNoAnswer: "I didn't get an answer, so I cancelled. Nothing else was done.",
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
const DONE_BY: Partial<Record<AgentAction['action'], AgentAlready>> = { click: 'clicked', click_at: 'clicked', keys: 'pressed', type: 'typed-all', open_app: 'opened' };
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

type Raced<T> = { kind: 'ok'; value: T } | { kind: 'aborted'; late?: T } | { kind: 'timeout' } | { kind: 'threw' };
type Looked = { observation: AgentObservation } | { result: AgentResult };

export async function runDesktopAssistantAgent(
  task: string,
  driver: AgentDriver,
  hooks: AgentHooks,
  signal: AbortSignal,
  /** The task came from a click that was refused as risky or could not be checked, so nothing is pressed without a card. */
  askBeforePressing = false,
): Promise<AgentResult> {
  const history: AgentStep[] = [];
  let steps = 0;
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

  // The 3 minutes: a timer that is switched off while the user is deciding.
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

  /** The user's turn: their time does not count towards the 3 minutes. */
  const waitOnUser = async <T>(call: (callSignal: AbortSignal) => Promise<T>): Promise<Raced<T>> => {
    if (budgetUsedUp()) return { kind: 'aborted' };
    pauseBudget();
    const outcome = await race(call);
    if (!end.signal.aborted) startBudget();
    return outcome;
  };

  const look = async (): Promise<Looked> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const seen = await race((s) => driver.observe(s));
      if (seen.kind === 'aborted') return { result: endedResult() };
      if (seen.kind !== 'ok') return { result: result('failed', SAY.wentWrong) };
      // Yap Yap's own window may only be in front for a moment.
      if (seen.value && !(seen.value.own && attempt === 0)) return { observation: seen.value };
      // Nothing readable is in front: give the window a moment, once.
      if (attempt === 0 && !(await sleep(OBSERVE_RETRY_MS))) return { result: endedResult() };
    }
    return { result: result('failed', SAY.cantReadWindow) };
  };

  const remember = (action: string, outcome: string) => history.push({ action, outcome: oneLine(outcome, MAX_OUTCOME_CHARS) });

  try {
    driver.resetMouse();
    startBudget();

    let observation: AgentObservation | undefined;
    let badReplies = 0;
    let failures = 0;
    let changes = 0;

    for (;;) {
      if (steps >= AGENT_MAX_STEPS) return result('failed', SAY.tooManySteps);

      if (observation === undefined) {
        const looked = await look();
        if ('result' in looked) return looked.result;
        observation = looked.observation;
      }
      const current = observation;

      const decided = await race((s) => hooks.decide(task, history.slice(), current, s), AGENT_DECISION_MS);
      if (decided.kind === 'aborted') return endedResult();
      if (decided.kind === 'timeout') return result('failed', SAY.slowAi);
      if (decided.kind === 'threw') return result('failed', SAY.wentWrong);
      if (typeof decided.value !== 'string') return result('failed', SAY.noAnswerFromAi);

      const parsed = parseAgentAction(decided.value, current);
      if ('error' in parsed) {
        if (++badReplies >= MAX_BAD_REPLIES_IN_A_ROW) return result('failed', SAY.badReply);
        // The window has not changed, so the model gets another try on the same observation.
        remember('your last reply', `Not usable: ${parsed.error}. Reply with one JSON action.`);
        continue;
      }
      badReplies = 0;
      observation = undefined; // every step after this one starts from a fresh look
      const action = parsed.action;

      if (action.action === 'done') {
        steps++;
        return result('done', oneLine(action.message, MAX_MESSAGE_CHARS) || SAY.doneFallback);
      }

      if (action.action === 'ask_user') {
        const question = oneLine(action.question, MAX_MESSAGE_CHARS) || SAY.askFallback;
        const asked = await waitOnUser((s) => hooks.ask(question, s));
        if (asked.kind === 'aborted') return endedResult();
        if (asked.kind !== 'ok') return result('failed', SAY.wentWrong);
        driver.resetMouse(); // typing the answer is not the user taking over
        const answer = oneLine(asked.value, MAX_OUTCOME_CHARS - 'user: '.length);
        if (!answer) return result('cancelled', SAY.cancelledNoAnswer);
        steps++;
        remember(`asked: ${question}`, `user: ${answer}`);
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

      const risk = agentActionRisk(action, current);
      if (risk === 'blocked') return result('failed', SAY.blocked);
      if (risk === 'refused') {
        steps++;
        remember(label, `failed: ${AGENT_ENTER_REFUSED}`);
        if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
        continue;
      }
      if (risk === 'risky' || (askBeforePressing && agentActionPresses(action))) {
        const approvalLabel = describeAgentAction(action, current, 'approval');
        const answer = await waitOnUser((s) => hooks.approve(action, approvalLabel, current, s));
        if (answer.kind === 'aborted') return endedResult();
        if (answer.kind !== 'ok') return result('failed', SAY.wentWrong);
        // Only a clear yes goes ahead.
        if (answer.value !== 'yes') return result('cancelled', answer.value === 'expired' ? SAY.cancelledExpired : SAY.cancelledNo);
        driver.resetMouse(); // the click on the card is not the user taking over
      }

      hooks.progress(label);
      // Nothing may sit between these checks and the call: a stop that arrived while the card, the model or the
      // window was being waited on must win.
      // The first reason to end the task is kept, so a stop that came before the clock ran out still reads as a stop.
      budgetUsedUp();
      if (end.signal.aborted) return endedResult();
      if (driver.userMovedMouse()) return result('stopped', SAY.stopped);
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
        failures = changes = 0;
        already = undefined;
        remember(label, outcome.note ? `ok, but: ${outcome.note}` : 'ok');
        continue;
      }
      already = outcome.already ?? already;
      const reason = oneLine(outcome.reason, MAX_OUTCOME_CHARS - 40);
      if (outcome.kind === 'moved') {
        remember(label, `stopped, the user moved the mouse: ${reason}`);
        return result('stopped', SAY.stopped);
      }
      if (outcome.kind === 'window') {
        // An app that opens late must not end the task, but text that went half into one window must.
        if (outcome.already || ++changes > MAX_CHANGES_IN_A_ROW) return result('stopped', SAY.windowChanged);
        remember(label, `another window came to the front, look again: ${reason}`);
        continue;
      }
      if (outcome.kind === 'stale') {
        // Every try can show a card, so one restless button must not ask again and again.
        if (++changes > MAX_CHANGES_IN_A_ROW) return result('stopped', SAY.keptChanging);
        remember(label, `the screen changed, look again: ${reason}`);
        continue;
      }
      // Say what went wrong and let the model try another way, up to a limit.
      remember(label, `failed: ${reason}`);
      if (++failures >= MAX_FAILURES_IN_A_ROW) return result('failed', SAY.repeatedFailure);
    }
  } catch {
    // A hook or the driver threw. No internal error text reaches the user.
    return end.signal.aborted ? endedResult() : result('failed', SAY.wentWrong);
  } finally {
    if (budgetTimer !== undefined) clearTimeout(budgetTimer);
    signal.removeEventListener('abort', onCallerAbort);
    end.abort(); // anything still running is told to stop
  }
}
