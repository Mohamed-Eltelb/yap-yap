import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  AGENT_DECISION_MS,
  AGENT_MAX_MS,
  AGENT_MAX_STEPS,
  runDesktopAssistantAgent,
  type AgentActResult,
  type AgentDriver,
  type AgentHooks,
  type AgentResult,
  type AgentStep,
} from '../../electron/desktopAssistantAgent';
import { describeAgentAction, type AgentAction, type AgentElement, type AgentObservation } from '../../electron/desktopAssistantAgentActions';

const box = { left: 0, top: 0, right: 10, bottom: 10 };
const el = (o: Partial<AgentElement> & { id: string }): AgentElement => ({ stamp: 's', kind: 'Edit', name: '', bounds: box, ...o });
const page: AgentObservation = {
  window: { hwnd: '1', title: 'Untitled - Notepad', process: 'notepad' },
  elements: [el({ id: 'e1', kind: 'Button', name: 'Next' })],
  windows: [],
  // click_at is only valid when the model was shown a screenshot.
  screenshot: { pngDataUrl: 'data:image/png;base64,AAAA', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } },
};
const passwordPage: AgentObservation = {
  ...page,
  elements: [el({ id: 'e2', kind: 'Edit', name: 'Password', secret: true, focused: true, editable: true })],
};

const SAFE = '{"action":"click","element":"e1","risky":false,"english":"Play","effect":"Play the song"}';
const SAFE_ACTION: AgentAction = { action: 'click', element: 'e1' };
const RISKY = '{"action":"click_at","x":5,"y":6}';
const done = (message: string) => JSON.stringify({ action: 'done', message });

type Decide = string | undefined | ((signal: AbortSignal, steps: AgentStep[]) => Promise<string | undefined>);
type MockOf<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : T[K] };
type Setup = { driver?: Partial<AgentDriver>; hooks?: Partial<AgentHooks>; observation?: AgentObservation };

// Every listener the loop puts on the caller's signal must be taken off again.
const liveListeners = new Set<unknown>();

function setup(script: Decide[], o: Setup = {}) {
  const control = new AbortController();
  const signal = control.signal;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: EventListener, options?: AddEventListenerOptions) => {
    liveListeners.add(listener);
    add(type, listener, options);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: EventListener, options?: EventListenerOptions) => {
    liveListeners.delete(listener);
    remove(type, listener, options);
  }) as typeof signal.removeEventListener;

  let next = 0;
  const driver = {
    observe: vi.fn(async (_signal: AbortSignal): Promise<AgentObservation | undefined> => o.observation ?? page),
    act: vi.fn(async (_a: AgentAction, _o: AgentObservation, _s: AbortSignal): Promise<AgentActResult> => ({ ok: true })),
    userMovedMouse: vi.fn(() => false),
    resetMouse: vi.fn(() => undefined),
    ...o.driver,
  } as MockOf<AgentDriver>;
  const hooks = {
    decide: vi.fn(async (_task: string, steps: AgentStep[], _o: AgentObservation, signal: AbortSignal) => {
      const reply = script[next++];
      return typeof reply === 'function' ? reply(signal, steps) : reply;
    }),
    approve: vi.fn(async (..._args: [AgentAction, string, AgentObservation, AbortSignal]): Promise<'yes' | 'no' | 'expired'> => 'yes'),
    ask: vi.fn(async (_q: string, _s: AbortSignal): Promise<string | undefined> => undefined),
    progress: vi.fn((_label: string) => undefined),
    now: () => Date.now(),
    ...o.hooks,
  } as MockOf<AgentHooks>;
  const run = () => runDesktopAssistantAgent('do it', driver, hooks, signal);
  return { control, driver, hooks, run };
}

/** Starts the run and lets pending microtasks and timers settle, so a test can look at a task still in flight. */
async function start(t: { run: () => Promise<AgentResult> }) {
  let result: AgentResult | undefined;
  const promise = t.run().then((r) => (result = r));
  await vi.advanceTimersByTimeAsync(0);
  return { promise, settled: () => result !== undefined };
}

const STOPPED = 'Stopped. Nothing else was done.';

beforeEach(() => {
  vi.useFakeTimers();
  liveListeners.clear();
});

afterEach(() => {
  // Whatever the task did, nothing of it may keep running.
  expect(vi.getTimerCount()).toBe(0);
  expect(liveListeners.size).toBe(0);
  vi.useRealTimers();
});

describe('runDesktopAssistantAgent', () => {
  it("runs steps until done and returns the model's message", async () => {
    const t = setup([SAFE, done('Left the call.')]);
    await expect(t.run()).resolves.toEqual({ outcome: 'done', message: 'Left the call.', steps: 2 });
    expect(t.driver.act).toHaveBeenCalledTimes(1);
    const label = describeAgentAction(SAFE_ACTION, page, 'progress');
    expect(t.hooks.progress).toHaveBeenCalledWith(label);
    expect(t.hooks.progress).toHaveBeenCalledTimes(1);
    // The model is told what happened, in the same words the user saw.
    expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: label, outcome: 'ok' }]);
    expect(t.hooks.decide.mock.calls[0][0]).toBe('do it');
  });

  it('resets the mouse once before the first observation', async () => {
    const order: string[] = [];
    const t = setup([done('ok')], {
      driver: { resetMouse: vi.fn(() => void order.push('reset')), observe: vi.fn(async () => (order.push('observe'), page)) },
    });
    await t.run();
    expect(order).toEqual(['reset', 'observe']);
  });

  it('does not touch anything when already stopped', async () => {
    const t = setup([done('ok')]);
    t.control.abort();
    await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 0 });
    expect(t.driver.resetMouse).not.toHaveBeenCalled();
    expect(t.driver.observe).not.toHaveBeenCalled();
  });

  describe('risk', () => {
    it.each(['no', 'expired'] as const)('cancels the task when the card answer is %s, and never acts', async (answer) => {
      const t = setup([RISKY, done('ok')], { hooks: { approve: vi.fn(async () => answer) } });
      const result = await t.run();
      expect(result.outcome).toBe('cancelled');
      expect(result.message).toMatch(/Nothing else was done\.$/);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('treats anything but a clear yes as a no', async () => {
      const t = setup([RISKY], { hooks: { approve: vi.fn(async () => 'maybe' as unknown as 'yes') } });
      expect((await t.run()).outcome).toBe('cancelled');
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('acts after a yes, on the same action and observation that were approved', async () => {
      const t = setup([RISKY, done('ok')]);
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done', steps: 2 });
      expect(t.hooks.approve).toHaveBeenCalledTimes(1);
      expect(t.driver.act).toHaveBeenCalledTimes(1);
      const [approved, approvalLabel, approvedObservation] = t.hooks.approve.mock.calls[0];
      const [acted, actedObservation] = t.driver.act.mock.calls[0];
      expect(acted).toBe(approved);
      expect(actedObservation).toBe(approvedObservation);
      expect(actedObservation).toBe(page);
      // The card and the progress line use their own wording.
      expect(approvalLabel).toBe(describeAgentAction(approved, page, 'approval'));
      expect(t.hooks.progress).toHaveBeenCalledWith(describeAgentAction(approved, page, 'progress'));
      expect(approvalLabel).not.toBe(describeAgentAction(approved, page, 'progress'));
    });

    it('asks when the model flags a safe step as risky, but never skips a card the code asks for', async () => {
      const t = setup(['{"action":"click","element":"e1","risky":true,"english":"Play","effect":"Play the song"}', RISKY, done('ok')]);
      await t.run();
      expect(t.hooks.approve).toHaveBeenCalledTimes(2);
    });

    it('refuses Enter where typed text is run, tells the model, and lets it try another way', async () => {
      const explorer: AgentObservation = { ...page, window: { hwnd: '1', title: 'Files', process: 'explorer' }, elements: [el({ id: 'e1', name: 'Address Bar', automationId: 'TextBox', editable: true, focused: true, value: 'cmd' })] };
      const t = setup(['{"action":"keys","combo":"enter"}', done('ok')], { observation: explorer });
      expect((await t.run()).outcome).toBe('done');
      expect(t.hooks.approve).not.toHaveBeenCalled();
      expect(t.driver.act).not.toHaveBeenCalled();
      expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: 'Pressing Enter in Explorer', outcome: expect.stringMatching(/^failed: .*click it in File Explorer/) }]);
      const stubborn = setup(Array(5).fill('{"action":"keys","combo":"enter"}'), { observation: explorer });
      expect(await stubborn.run()).toMatchObject({ outcome: 'failed', steps: 3 });
    });

    it('never acts on a blocked step', async () => {
      const t = setup(['{"action":"type","text":"hunter2"}', done('ok')], { observation: passwordPage });
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).toMatch(/password/i);
      expect(result.message).toMatch(/terminal/i);
      expect(t.hooks.approve).not.toHaveBeenCalled();
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('stops at the card when a stop arrives, and sends nothing', async () => {
      const t = setup([RISKY], { hooks: { approve: vi.fn(() => new Promise<'yes'>(() => undefined)) } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped' });
      expect(t.driver.act).not.toHaveBeenCalled();
    });
  });

  describe('bad replies', () => {
    it('retries a bad reply once, then stops', async () => {
      const t = setup(['not json', 'still not json']);
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(t.hooks.decide).toHaveBeenCalledTimes(2);
      const secondSteps = t.hooks.decide.mock.calls[1][1];
      expect(secondSteps).toHaveLength(1);
      expect(secondSteps[0].outcome).toContain('The reply is not a JSON action');
      expect(secondSteps[0].outcome.length).toBeLessThanOrEqual(200);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('does not look at the window again for a bad reply', async () => {
      const t = setup(['nope', done('ok')]);
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(t.driver.observe).toHaveBeenCalledTimes(1);
    });

    it('lets a good reply in between clear the count', async () => {
      const t = setup(['nope', SAFE, 'nope', done('ok')]);
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
    });

    it('fails with a plain message when the AI gives no answer or throws', async () => {
      const none = setup([undefined]);
      expect((await none.run()).outcome).toBe('failed');
      const thrown = setup([() => Promise.reject(new Error('boom C:\\secret'))]);
      const result = await thrown.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).not.toMatch(/boom|secret/);
    });
  });

  describe('the user takes over', () => {
    it('stops when the mouse moved before a safe step', async () => {
      const t = setup([SAFE], { driver: { userMovedMouse: vi.fn(() => true) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 0 });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('stops when the mouse moved after an approved step too', async () => {
      const t = setup([RISKY], { driver: { userMovedMouse: vi.fn(() => true) } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
      expect(t.hooks.approve).toHaveBeenCalledTimes(1);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('stops when act reports that the mouse moved', async () => {
      const t = setup([SAFE, done('ok')], { driver: { act: vi.fn(async () => ({ ok: false, kind: 'moved', reason: 'The mouse moved' }) as const) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 1 });
    });

    const result = (kind: 'window' | 'stale', already?: 'typed') => ({ ok: false, kind, reason: 'Something is different', ...(already ? { already } : {}) }) as const;

    it('looks again when the window changed before anything was sent, three times in a row at most', async () => {
      const late = setup([SAFE, done('ok')], { driver: { act: vi.fn<AgentDriver['act']>().mockResolvedValueOnce(result('window')).mockResolvedValue({ ok: true }) } });
      await expect(late.run()).resolves.toMatchObject({ outcome: 'done', steps: 2 });
      expect(late.hooks.decide.mock.calls[1][1][0].outcome).toBe('another window came to the front, look again: Something is different');
      const t = setup(Array(9).fill(SAFE), { driver: { act: vi.fn(async () => result('window')) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: 'The window changed, so I stopped.', steps: 4 });
      expect(t.driver.observe).toHaveBeenCalledTimes(4);
    });

    it('gives a control that keeps changing the same limit, so it cannot ask 15 times', async () => {
      const t = setup(Array(15).fill(RISKY), { driver: { act: vi.fn(async () => result('stale')) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: 'The screen kept changing, so I stopped.', steps: 4 });
      expect(t.hooks.approve).toHaveBeenCalledTimes(4);
      // Taking turns does not get around it, and a step that worked starts the count again.
      const kinds: AgentActResult[] = [result('stale'), result('window'), result('stale'), { ok: true }, result('window'), result('stale'), result('window'), result('stale')];
      const mixed = setup(Array(15).fill(SAFE), { driver: { act: vi.fn(async () => kinds.shift()!) } });
      await expect(mixed.run()).resolves.toMatchObject({ outcome: 'stopped', steps: 8 });
    });

    it('ends when the window changed after part of a text went in', async () => {
      const t = setup([SAFE, done('ok')], { driver: { act: vi.fn(async () => result('window', 'typed')) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: 'The window changed, so I stopped. Part of the text was already typed.', steps: 1, already: 'typed' });
    });

    it('tells the model when an opened app has not come to the front', async () => {
      const t = setup(['{"action":"open_app","name":"Notepad"}', done('ok')], { driver: { act: vi.fn(async () => ({ ok: true, note: 'Not in front yet.' }) as const) } });
      await t.run();
      expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: 'Opening Notepad', outcome: 'ok, but: Not in front yet.' }]);
    });

    it('starts from Yap Yap’s own window with nothing but its name for empty', async () => {
      const own: AgentObservation = { own: true, window: { hwnd: '1', title: '', process: '' }, elements: [], windows: [{ id: 'w1', hwnd: '2', app: 'Discord' }] };
      const observe = vi.fn<AgentDriver['observe']>(async () => own);
      const t = setup([SAFE, '{"action":"open_app","name":"Discord"}', done('ok')], { driver: { observe } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done' });
      // It may only have been in front for a moment, so it looks twice. A click was no choice.
      expect(observe).toHaveBeenCalledTimes(4);
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('open_app, switch_to, ask_user, done');
      expect(t.driver.act).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'open_app' }), own, expect.anything());
      expect(t.hooks.approve).not.toHaveBeenCalled();
    });

    it('does not mistake the approval click for a takeover', async () => {
      const log: string[] = [];
      let moved = false;
      const t = setup([RISKY, done('ok')], {
        driver: {
          resetMouse: vi.fn(() => void ((moved = false), log.push('reset'))),
          userMovedMouse: vi.fn(() => (log.push('moved?'), moved)),
          act: vi.fn(async () => (log.push('act'), { ok: true }) as AgentActResult),
        },
        hooks: {
          approve: vi.fn(async () => {
            log.push('approve');
            moved = true; // the user's own click on the card
            return 'yes' as const;
          }),
        },
      });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(log).toEqual(['reset', 'approve', 'reset', 'moved?', 'act']);
    });

    it('does not mistake typing an answer for a takeover', async () => {
      const log: string[] = [];
      let moved = false;
      const t = setup(['{"action":"ask_user","question":"Which?"}', SAFE, done('ok')], {
        driver: {
          resetMouse: vi.fn(() => void ((moved = false), log.push('reset'))),
          userMovedMouse: vi.fn(() => (log.push('moved?'), moved)),
        },
        hooks: {
          ask: vi.fn(async () => {
            log.push('ask');
            moved = true;
            return 'the second one';
          }),
        },
      });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(log).toEqual(['reset', 'ask', 'reset', 'moved?']);
    });

    it('stops when the mouse moves while the progress line is shown', async () => {
      let moved = false;
      const t = setup([SAFE], { driver: { userMovedMouse: vi.fn(() => moved) }, hooks: { progress: vi.fn(() => void (moved = true)) } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('checks the stop signal and the mouse right before acting, after the last thing that could change them', async () => {
      // The progress line is the last hook before act: a stop arriving there must still win.
      let control: AbortController | undefined;
      const t = setup([SAFE], { hooks: { progress: vi.fn(() => control?.abort()) } });
      control = t.control;
      await expect(t.run()).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
      expect(t.driver.act).not.toHaveBeenCalled();
    });
  });

  describe('the clock', () => {
    // now() jumps past the 3 minutes while the model is deciding, before the timer has had a chance to fire.
    const jumping = (script: (jump: () => void) => Decide[], o: Setup = {}) => {
      let offset = 0;
      const jump = () => void (offset = 200_000);
      return setup(script(jump), { ...o, hooks: { now: () => Date.now() + offset, ...o.hooks } });
    };
    const late = (jump: () => void, reply: string): Decide => async () => (jump(), reply);

    it('does not act on a safe step once the time is used up', async () => {
      const t = jumping((jump) => [late(jump, SAFE)]);
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'failed', message: expect.stringMatching(/too long/i) });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('does not open a card once the time is used up, so nothing is acted on after a yes either', async () => {
      const t = jumping((jump) => [late(jump, RISKY)]);
      expect((await t.run()).outcome).toBe('failed');
      expect(t.hooks.approve).not.toHaveBeenCalled();
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('does not open a question once the time is used up', async () => {
      const t = jumping((jump) => [late(jump, '{"action":"ask_user","question":"Which?"}')]);
      expect((await t.run()).outcome).toBe('failed');
      expect(t.hooks.ask).not.toHaveBeenCalled();
    });

    it('never reads a clock that runs backwards as extra time', async () => {
      let now = 1_000_000;
      const t = setup([SAFE, done('ok')], { hooks: { now: () => (now -= 50_000) } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
    });

    it('lets a deadline win over a mouse move at the same moment', async () => {
      const t = jumping((jump) => [late(jump, SAFE)], { driver: { userMovedMouse: vi.fn(() => true) } });
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('lets a stop win over a mouse move, without even asking the mouse', async () => {
      let control: AbortController | undefined;
      const t = setup([SAFE], { driver: { userMovedMouse: vi.fn(() => true) }, hooks: { progress: vi.fn(() => control?.abort()) } });
      control = t.control;
      await expect(t.run()).resolves.toMatchObject({ outcome: 'stopped' });
      expect(t.driver.userMovedMouse).not.toHaveBeenCalled();
    });

    it('keeps the first reason to end: a stop before the clock ran out is not turned into a timeout', async () => {
      let control: AbortController | undefined;
      let offset = 0;
      const t = setup([SAFE], {
        hooks: {
          now: () => Date.now() + offset,
          progress: vi.fn(() => {
            control?.abort();
            offset = 200_000;
          }),
        },
      });
      control = t.control;
      await expect(t.run()).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
    });
  });

  describe('what the driver reports', () => {
    it('re-observes after a stale target, counts the step, and asks again instead of reusing the approval', async () => {
      const act = vi
        .fn<AgentDriver['act']>()
        .mockResolvedValueOnce({ ok: false, kind: 'stale', reason: 'The button changed' })
        .mockResolvedValue({ ok: true });
      const t = setup([RISKY, RISKY, done('ok')], { driver: { act } });
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'done', steps: 3 });
      expect(t.driver.observe).toHaveBeenCalledTimes(3);
      expect(t.hooks.approve).toHaveBeenCalledTimes(2);
      expect(act).toHaveBeenCalledTimes(2);
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('The button changed');
    });

    it('records a failure with its reason and ends after three in a row', async () => {
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: false, kind: 'failed', reason: 'No such field' }));
      const t = setup([SAFE, SAFE, SAFE, SAFE], { driver: { act } });
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'failed', steps: 3 });
      expect(act).toHaveBeenCalledTimes(3);
      expect(t.hooks.decide).toHaveBeenCalledTimes(3);
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('No such field');
      expect(t.hooks.decide.mock.calls[2][1]).toHaveLength(2);
    });

    it('lets a success between failures start the count again', async () => {
      const failed = (reason: string): AgentActResult => ({ ok: false, kind: 'failed', reason });
      const act = vi
        .fn<AgentDriver['act']>()
        .mockResolvedValueOnce(failed('a'))
        .mockResolvedValueOnce(failed('b'))
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValue(failed('c'));
      const t = setup(Array<Decide>(8).fill(SAFE), { driver: { act } });
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(act).toHaveBeenCalledTimes(6); // two, a success, then three in a row
    });

    it('does not let a stale result reset the failure streak', async () => {
      const failed: AgentActResult = { ok: false, kind: 'failed', reason: 'x' };
      const act = vi
        .fn<AgentDriver['act']>()
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce({ ok: false, kind: 'stale', reason: 's' })
        .mockResolvedValue(failed);
      const t = setup(Array<Decide>(8).fill(SAFE), { driver: { act } });
      expect((await t.run()).outcome).toBe('failed');
      expect(act).toHaveBeenCalledTimes(4);
    });

    it('does not claim nothing was done after text was partly typed, and tells the model', async () => {
      const reason = 'Part of the text was already typed: "Hel"';
      const already = 'typed' as const;
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: false, kind: 'failed', reason, already }));
      const t = setup([SAFE, SAFE, SAFE], { driver: { act } });
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).toBe("That didn't work after a few tries, so I stopped. Part of the text was already typed.");
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('already typed');

      const moved = setup([SAFE, done('ok')], { driver: { act: vi.fn(async () => ({ ok: false, kind: 'moved', reason, already }) as const) } });
      await expect(moved.run()).resolves.toMatchObject({ message: 'Stopped. Part of the text was already typed.' });
      // It is still true when a later step ends the task, until a step worked.
      const half = vi.fn<AgentDriver['act']>().mockResolvedValueOnce({ ok: false, kind: 'stale', reason, already });
      await expect(setup([SAFE, undefined], { driver: { act: half } }).run()).resolves.toMatchObject({ message: expect.stringMatching(/Part of the text was already typed\.$/) });
      const mended = vi.fn<AgentDriver['act']>().mockResolvedValueOnce({ ok: false, kind: 'stale', reason, already }).mockResolvedValue({ ok: true });
      await expect(setup([SAFE, SAFE, undefined], { driver: { act: mended } }).run()).resolves.toMatchObject({ message: "I couldn't get an answer from the AI, so I stopped." });
      await expect(setup([SAFE, done('Typed half of it.')], { driver: { act: vi.fn<AgentDriver['act']>().mockResolvedValue({ ok: false, kind: 'stale', reason, already }) } }).run()).resolves.toMatchObject({ message: 'Typed half of it.' });
    });

    it('keeps history outcomes to 200 characters and one line', async () => {
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: false, kind: 'failed', reason: 'long\nreason '.repeat(60) }));
      const t = setup([SAFE, done('ok')], { driver: { act } });
      await t.run();
      const outcome = t.hooks.decide.mock.calls[1][1][0].outcome;
      expect(outcome.length).toBeLessThanOrEqual(200);
      expect(outcome).not.toMatch(/\n/);
    });

    it('fails with a plain message when the driver gives an answer it cannot make sense of', async () => {
      const t = setup([SAFE], { driver: { act: vi.fn(async () => undefined as unknown as AgentActResult) } });
      expect((await t.run()).outcome).toBe('failed');
    });
  });

  describe('looking at the window', () => {
    it('retries an unreadable window once after a short wait', async () => {
      const observe = vi.fn<AgentDriver['observe']>().mockResolvedValueOnce(undefined).mockResolvedValue(page);
      const t = setup([done('ok')], { driver: { observe } });
      const run = await start(t);
      expect(observe).toHaveBeenCalledTimes(1);
      expect(run.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done' });
      expect(observe).toHaveBeenCalledTimes(2);
    });

    it('fails with a message about the window when it stays unreadable', async () => {
      const observe = vi.fn<AgentDriver['observe']>(async () => undefined);
      const t = setup([done('ok')], { driver: { observe } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(2_000);
      const result = await run.promise;
      expect(result.outcome).toBe('failed');
      expect(result.message).toMatch(/window/i);
      expect(observe).toHaveBeenCalledTimes(2);
      expect(t.hooks.decide).not.toHaveBeenCalled();
    });

    it('stops at once when a stop arrives during the retry wait', async () => {
      const observe = vi.fn<AgentDriver['observe']>(async () => undefined);
      const t = setup([done('ok')], { driver: { observe } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
      expect(observe).toHaveBeenCalledTimes(1);
    });
  });

  describe('wait, done and ask_user', () => {
    it('runs wait itself with a timer, counts it, and never calls act', async () => {
      const t = setup(['{"action":"wait","seconds":2}', done('ok')]);
      const run = await start(t);
      expect(t.hooks.progress).toHaveBeenCalledWith('Waiting 2 seconds');
      await vi.advanceTimersByTimeAsync(1_999);
      expect(t.hooks.decide).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run.promise).resolves.toEqual({ outcome: 'done', message: 'ok', steps: 2 });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('cuts a wait short when a stop arrives', async () => {
      const t = setup(['{"action":"wait","seconds":5}', done('ok')]);
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
    });

    it('never sends done or ask_user to the driver', async () => {
      const t = setup(['{"action":"ask_user","question":"Which?"}', done('ok')], { hooks: { ask: vi.fn(async () => 'first') } });
      await t.run();
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('waits for the answer and tells the model what the user said', async () => {
      const ask = vi.fn(async (_q: string, _s: AbortSignal): Promise<string | undefined> => 'the second one');
      const t = setup(['{"action":"ask_user","question":"Which one?"}', done('ok')], { hooks: { ask } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done', steps: 2 });
      expect(ask.mock.calls[0][0]).toBe('Which one?');
      expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: 'asked: Which one?', outcome: 'user: the second one' }]);
    });

    it.each([undefined, '   '])('cancels when the question gets no answer (%j)', async (answer) => {
      const t = setup(['{"action":"ask_user","question":"Which one?"}', done('ok')], { hooks: { ask: vi.fn(async () => answer) } });
      const result = await t.run();
      expect(result.outcome).toBe('cancelled');
      expect(result.message).toMatch(/Nothing else was done\.$/);
    });

    it('treats the model message and question as untrusted text', async () => {
      const long = `  first line\n\n  second line ${'x'.repeat(400)}  `;
      const t = setup([JSON.stringify({ action: 'ask_user', question: long }), JSON.stringify({ action: 'done', message: long })], {
        hooks: { ask: vi.fn(async () => 'ok') },
      });
      const result = await t.run();
      const question = t.hooks.ask.mock.calls[0][0];
      for (const text of [question, result.message]) {
        expect(text).not.toMatch(/[\r\n]/);
        expect(text.length).toBeLessThanOrEqual(300);
        expect(text).toBe(text.trim());
        expect(text.startsWith('first line second line')).toBe(true);
      }
    });

    it('keeps joiners inside real text', async () => {
      const text = 'a\u200Db \u{1F468}\u200D\u{1F469}';
      const result = await setup([JSON.stringify({ action: 'done', message: text })]).run();
      expect(result.message).toBe(text);
    });

    it('does not cut a character in half', async () => {
      const text = 'a'.repeat(298) + '😀'.repeat(100); // a cut at 299 UTF-16 units would leave half an emoji
      const result = await setup([JSON.stringify({ action: 'done', message: text })]).run();
      expect([...result.message].length).toBeLessThanOrEqual(300);
      expect(result.message).toBe(`${'a'.repeat(298)}😀…`);
    });

    it('falls back to plain text when the model says nothing readable', async () => {
      const silent = '\u202E\n\u2066\u200B\u200D'; // only invisible controls, a joiner and a line break
      const finished = await setup([JSON.stringify({ action: 'done', message: silent })]).run();
      expect(finished.outcome).toBe('done');
      expect(finished.message).toBe('Done.');

      const t = setup([JSON.stringify({ action: 'ask_user', question: silent })], { hooks: { ask: vi.fn(async () => 'x') } });
      await t.run();
      expect(t.hooks.ask.mock.calls[0][0]).toMatch(/more information/);
    });
  });

  describe('limits', () => {
    it('stops after 15 acts even when the model never says done', async () => {
      const t = setup(Array<Decide>(16).fill(SAFE));
      const result = await t.run();
      expect(AGENT_MAX_STEPS).toBe(15);
      expect(result).toMatchObject({ outcome: 'failed', steps: 15 });
      expect(t.driver.act).toHaveBeenCalledTimes(15);
    });

    it('does not count time spent waiting on a card', async () => {
      const approve = vi.fn(() => new Promise<'yes'>((resolve) => setTimeout(() => resolve('yes'), 200_000)));
      const t = setup([RISKY, done('ok')], { hooks: { approve } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(200_000);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done' });
    });

    it('does not count time spent waiting on a question', async () => {
      const ask = vi.fn(() => new Promise<string>((resolve) => setTimeout(() => resolve('first'), 200_000)));
      const t = setup(['{"action":"ask_user","question":"Which?"}', done('ok')], { hooks: { ask } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(200_000);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done' });
    });

    it('ends after 3 minutes of work and aborts the step still running', async () => {
      let actSignal: AbortSignal | undefined;
      const act = vi.fn((_a: AgentAction, _o: AgentObservation, signal: AbortSignal) => {
        actSignal = signal;
        return new Promise<AgentActResult>((resolve) => setTimeout(() => resolve({ ok: true }), 50_000));
      });
      const t = setup(Array<Decide>(10).fill(SAFE), { driver: { act } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(AGENT_MAX_MS - 1);
      expect(run.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(actSignal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000); // for the step to say what it had done
      const result = await run.promise;
      expect(result.outcome).toBe('failed');
      expect(result.message).toMatch(/too long/i);
      expect(actSignal?.aborted).toBe(true);
      expect(act).toHaveBeenCalledTimes(4);
      await vi.runAllTimersAsync(); // the fake step's own timer, which a real driver would drop on abort
    });

    it('adds up work before and after a wait on the user', async () => {
      const act = vi.fn(() => new Promise<AgentActResult>((resolve) => setTimeout(() => resolve({ ok: true }), 100_000)));
      const approve = vi.fn(() => new Promise<'yes'>((resolve) => setTimeout(() => resolve('yes'), 200_000)));
      const t = setup([SAFE, RISKY, done('ok')], { driver: { act }, hooks: { approve } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(300_000 + 79_999); // 100 s of work, 200 s on the card, 80 s of work
      expect(run.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1_001);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'failed' });
      await vi.runAllTimersAsync();
    });

    it('gives up on a stalled decision after 40 seconds, and ignores a reply that arrives later', async () => {
      let decideSignal: AbortSignal | undefined;
      let late: ((reply: string) => void) | undefined;
      const t = setup([
        (signal) => {
          decideSignal = signal;
          return new Promise((resolve) => (late = resolve));
        },
      ]);
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(AGENT_DECISION_MS - 1);
      expect(run.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run.promise).resolves.toEqual({ outcome: 'failed', message: 'The AI took too long, so I stopped.', steps: 0 });
      expect(decideSignal?.aborted).toBe(true);
      late?.(SAFE);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.driver.act).not.toHaveBeenCalled();
    });
  });

  describe('stopping', () => {
    it('stops at once during observe, even when the driver ignores its signal', async () => {
      const t = setup([done('ok')], { driver: { observe: vi.fn(() => new Promise<AgentObservation>(() => undefined)) } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 0 });
    });

    it('stops at once during decide, even when the hook ignores its signal', async () => {
      let decideSignal: AbortSignal | undefined;
      const t = setup([
        (signal) => {
          decideSignal = signal;
          return new Promise(() => undefined);
        },
      ]);
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 0 });
      expect(decideSignal?.aborted).toBe(true);
    });

    it('stops at once during approve, and a yes arriving later does nothing', async () => {
      let answer: ((value: 'yes') => void) | undefined;
      const approve = vi.fn(() => new Promise<'yes'>((resolve) => (answer = resolve)));
      const t = setup([RISKY], { hooks: { approve } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 0 });
      answer?.('yes');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('stops at once during ask', async () => {
      const t = setup(['{"action":"ask_user","question":"Which?"}'], { hooks: { ask: vi.fn(() => new Promise<string>(() => undefined)) } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
    });

    it('stops at once during act, even when the driver ignores its signal', async () => {
      let actSignal: AbortSignal | undefined;
      const act = vi.fn((_a: AgentAction, _o: AgentObservation, signal: AbortSignal) => {
        actSignal = signal;
        return new Promise<AgentActResult>(() => undefined);
      });
      const t = setup([SAFE, SAFE], { driver: { act } });
      const run = await start(t);
      t.control.abort();
      expect(actSignal?.aborted).toBe(true);
      // It gets a moment to say what it had already done, and not more.
      await vi.advanceTimersByTimeAsync(999);
      expect(run.settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run.promise).resolves.toEqual({ outcome: 'stopped', message: 'Stopped. The last step may already have happened.', steps: 0, already: 'unknown' });
      expect(act).toHaveBeenCalledTimes(1);
    });

    it.each<[string, string, AgentActResult, string]>([
      ['a click that went through', SAFE, { ok: true }, 'Stopped. The click had already happened.'],
      ['a click that was cut off after the button went up', SAFE, { ok: false, kind: 'failed', reason: 'Stopped.', already: 'clicked' }, 'Stopped. The click had already happened.'],
      ['a click that may have happened', SAFE, { ok: false, kind: 'failed', reason: 'Stopped.', already: 'maybe-clicked' }, 'Stopped. The click may already have happened.'],
      ['a click that did not happen', SAFE, { ok: false, kind: 'failed', reason: 'Stopped.' }, STOPPED],
      ['a key', '{"action":"keys","combo":"tab"}', { ok: true }, 'Stopped. The key was already pressed.'],
      ['a whole text', '{"action":"type","element":"e2","text":"hi"}', { ok: true }, 'Stopped. The text was already typed.'],
      ['half a text', '{"action":"type","element":"e2","text":"hi"}', { ok: false, kind: 'failed', reason: 'Stopped.', already: 'typed' }, 'Stopped. Part of the text was already typed.'],
      ['an app that opened', '{"action":"open_app","name":"Paint"}', { ok: true }, 'Stopped. The app was already opened.'],
      ['an app whose window was still being waited for', '{"action":"open_app","name":"Paint"}', { ok: false, kind: 'failed', reason: 'Stopped.', already: 'opened' }, 'Stopped. The app was already opened.'],
      ['scrolling', '{"action":"scroll","direction":"down"}', { ok: true }, STOPPED],
    ])('says truthfully what a stop came too late for: %s', async (_name, reply, late, message) => {
      const act = vi.fn((_a: AgentAction, _o: AgentObservation, signal: AbortSignal) => new Promise<AgentActResult>((resolve) => signal.addEventListener('abort', () => setTimeout(() => resolve(late), 60))));
      const t = setup([reply, SAFE], { driver: { act }, observation: { ...page, elements: [...page.elements, el({ id: 'e2', name: 'Notes', editable: true, focused: true })] } });
      const run = await start(t);
      t.control.abort();
      await vi.advanceTimersByTimeAsync(60);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped', message });
      expect(act).toHaveBeenCalledTimes(1);
    });

    it('ignores a hook that rejects after the task has ended', async () => {
      let fail: ((error: Error) => void) | undefined;
      const t = setup([() => new Promise<string | undefined>((_, reject) => (fail = reject))]);
      const run = await start(t);
      t.control.abort();
      await run.promise;
      fail?.(new Error('late'));
      await vi.advanceTimersByTimeAsync(0); // an unhandled rejection would fail the run here
    });
  });

  describe('errors', () => {
    const secret = () => new Error('C:\\Users\\someone\\secret.txt blew up');
    const cases: [string, Decide[], Setup][] = [
      ['observe throws', [done('ok')], { driver: { observe: vi.fn(() => Promise.reject(secret())) } }],
      ['observe throws synchronously', [done('ok')], { driver: { observe: vi.fn(() => { throw secret(); }) } }],
      ['act rejects', [SAFE], { driver: { act: vi.fn(() => Promise.reject(secret())) } }],
      ['act throws synchronously', [SAFE], { driver: { act: vi.fn(() => { throw secret(); }) } }],
      ['resetMouse throws', [done('ok')], { driver: { resetMouse: vi.fn(() => { throw secret(); }) } }],
      ['userMovedMouse throws', [SAFE], { driver: { userMovedMouse: vi.fn(() => { throw secret(); }) } }],
      ['decide throws synchronously', [], { hooks: { decide: vi.fn(() => { throw secret(); }) } }],
      ['approve rejects', [RISKY], { hooks: { approve: vi.fn(() => Promise.reject(secret())) } }],
      ['ask rejects', ['{"action":"ask_user","question":"Which?"}'], { hooks: { ask: vi.fn(() => Promise.reject(secret())) } }],
      ['progress throws', [SAFE], { hooks: { progress: vi.fn(() => { throw secret(); }) } }],
    ];

    it.each(cases)('ends as failed with a plain message when %s', async (_name, script, o) => {
      const t = setup(script, o);
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).not.toMatch(/secret|blew|Users|Error/);
      expect(result.message.length).toBeLessThan(120);
    });
  });

  describe('cleanup', () => {
    it('leaves no timer or listener behind after any ending', async () => {
      // The afterEach above checks this for every test; this one runs several endings in a row.
      for (const script of [[SAFE, done('ok')], [RISKY], ['nope', 'nope'], ['{"action":"wait","seconds":1}', done('ok')]]) {
        const t = setup(script);
        const run = await start(t);
        await vi.advanceTimersByTimeAsync(2_000);
        await run.promise;
        expect(vi.getTimerCount()).toBe(0);
        expect(liveListeners.size).toBe(0);
      }
      const stopped = setup([RISKY], { hooks: { approve: vi.fn(() => new Promise<'yes'>(() => undefined)) } });
      const run = await start(stopped);
      stopped.control.abort();
      await run.promise;
      expect(vi.getTimerCount()).toBe(0);
      expect(liveListeners.size).toBe(0);
    });
  });
});
