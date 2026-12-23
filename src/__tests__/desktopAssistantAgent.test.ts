import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  AGENT_DECISION_MS,
  AGENT_MAX_MS,
  AGENT_MAX_STEPS,
  runDesktopAssistantAgent, whatCame, whatChanged,
  type AgentActResult,
  type AgentDriver,
  type AgentHeard,
  type AgentHooks,
  type AgentResult,
  type AgentStep,
} from '../../electron/desktopAssistantAgent';
import type { AskedQuestion } from '../../electron/desktopAssistantAgentAsked';
import { describeAgentAction, parseAgentAction, type AgentAction, type AgentElement, type AgentObservation } from '../../electron/desktopAssistantAgentActions';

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
/** The user's request in these tests is "do it", so this quotes them. */
const ASKED = '{"verdict":"asked","words":"do it"}';
const NOT_ASKED = '{"verdict":"not_asked","words":""}';
const done = (message: string) => JSON.stringify({ action: 'done', message });

type Decide = string | undefined | ((signal: AbortSignal, steps: AgentStep[]) => Promise<string | undefined>);
type MockOf<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : T[K] };
type Setup = { task?: string; driver?: Partial<AgentDriver>; hooks?: Partial<AgentHooks>; observation?: AgentObservation };

// Every listener the loop puts on the caller's signal must be taken off again.
const liveListeners = new Set<unknown>();

const SILENCE: readonly AgentHeard[] = [];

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
      // A task that is sent back to look again says the same once more.
      const last = script.at(-1);
      const reply = next < script.length || typeof last !== 'string' || !last.includes('"done"') ? script[next++] : last;
      return typeof reply === 'function' ? reply(signal, steps) : reply;
    }),
    asked: vi.fn(async (_question: AskedQuestion, _s: AbortSignal): Promise<string | undefined> => ASKED),
    ask: vi.fn(async (..._args: Parameters<AgentHooks['ask']>): Promise<string | undefined> => undefined),
    heard: vi.fn((): readonly AgentHeard[] => SILENCE),
    progress: vi.fn((_label: string) => undefined),
    now: () => Date.now(),
    ...o.hooks,
  } as MockOf<Required<AgentHooks>>;
  const begin = () => runDesktopAssistantAgent(o.task ?? 'do it', driver, hooks, signal);
  /** Until the end, with the clock going on during its pauses. */
  const run = async () => {
    let ended = false;
    const promise = begin().finally(() => { ended = true; });
    for (let i = 0; i < 2000 && !ended; i++) await vi.advanceTimersByTimeAsync(i < 50 ? 0 : 250);
    return promise;
  };
  return { control, driver, hooks, run, begin };
}

/** Starts the run and lets pending microtasks and timers settle, so a test can look at a task still in flight. */
async function start(t: { begin: () => Promise<AgentResult> }) {
  let result: AgentResult | undefined;
  const promise = t.begin().then((r) => (result = r));
  await vi.advanceTimersByTimeAsync(0);
  return { promise, settled: () => result !== undefined };
}

const STOPPED = 'Stopped. Nothing else was done.';

it('moves files to the Recycle Bin, and deletes them for good only when that was asked for', async () => {
  const files: AgentObservation = { ...page, window: { hwnd: '1', title: 'Desktop', process: 'explorer' }, elements: [el({ id: 'e1', kind: 'ListItem', name: 'List.txt', focused: true, selection: '1 this' })] };
  const combo = async (task: string) => {
    const t = setup([JSON.stringify({ action: 'keys', combo: 'shift+delete', risky: true, english: 'File', effect: 'Delete it' }), done('ok')], { observation: files, task, hooks: { ask: vi.fn(async () => 'yes'), asked: vi.fn(async () => JSON.stringify({ verdict: 'asked', words: task })) } });
    await t.run();
    return t.driver.act.mock.calls[0][0];
  };
  expect(await combo('delete this file')).toMatchObject({ combo: 'delete' });
  expect(await combo('permanently delete this file')).toMatchObject({ combo: 'shift+delete' });
});

it.each([['a.txt', 'explorer', 0], ['delete me.txt', 'explorer', 0], ['a.txt', 'mail', 1]])('does not ask before it selects a file, even when the AI calls that risky: %s in %s', async (name, process, asks) => {
  const seen: AgentObservation = { ...page, window: { hwnd: '1', title: 'Files', process, ...(process === 'explorer' ? { className: 'CabinetWClass' } : {}) }, elements: [el({ id: 'e1', kind: 'ListItem', name })] };
  const t = setup([JSON.stringify({ action: 'click', element: 'e1', risky: true, english: name, effect: 'Select the file' }), done('ok')], { task: 'look', driver: { observe: vi.fn(async () => seen) }, hooks: { asked: vi.fn(async () => JSON.stringify({ verdict: 'not_asked', words: '' })), ask: vi.fn(async () => 'yes') } });
  await t.run();
  expect(t.hooks.ask).toHaveBeenCalledTimes(asks);
});

describe('one step back', () => {
  const shows = (name: string, hwnd = '1'): AgentObservation => ({ ...page, window: { hwnd, title: 'XBOX', process: 'XboxPcAppCE' }, elements: [el({ id: 'e1', kind: 'Button', name: 'Back' }), el({ id: 'e2', kind: 'Text', name })] });
  const press = JSON.stringify({ action: 'click', element: 'e1', risky: false, english: 'Back', effect: 'Go back' });
  const run = async (task: string, ...looks: AgentObservation[]) => {
    let i = 0;
    const t = setup([press, press, done('ok')], { task, driver: { observe: vi.fn(async () => looks[Math.min(i++, looks.length - 1)]) } });
    const { message } = await t.run();
    return [t.driver.act.mock.calls.length, message];
  };

  it.each(['turn back', 'Go back.', 'ارجع'])('presses Back once for "%s"', async (task) => {
    expect(await run(task, shows('Store'), shows('Game Pass'), shows('Home'))).toEqual([1, 'I went back.']);
  });

  it('leaves it to the AI when nothing changed, or when they want something else as well', async () => {
    expect(await run('turn back', shows('Store'), shows('Store'), shows('Game Pass'))).toEqual([2, 'I went back.']);
    expect(await run('go back twice', shows('Store'), shows('Game Pass'), shows('Home'))).toEqual([2, 'ok']);
    expect(await run('turn back', shows('5 online'), shows('6 online'), shows('6 online'))).toEqual([2, 'ok']);
  });
});

describe('a deletion that the AI says completes the task', () => {
  const files = (...names: string[]): AgentObservation => ({ ...page, window: { hwnd: '1', title: 'Files', process: 'explorer' }, elements: [...names.map((name, i) => el({ id: `e${i + 1}`, kind: 'ListItem', name, ...(name === 'rimraf.js' ? { focused: true, selection: '1 this' } : {}) })), el({ id: 'e9', kind: 'Button', name: 'Delete' })] });
  const dialog: AgentObservation = { ...page, window: { hwnd: '2', title: 'Delete File', process: 'explorer', dialog: true }, elements: [el({ id: 'e1', kind: 'Text', name: 'Are you sure you want to move rimraf.js to the Recycle Bin?' }), el({ id: 'e2', kind: 'Button', name: 'Yes' })] };
  const del = JSON.stringify({ action: 'click', element: 'e9', risky: true, english: 'Delete', effect: 'Delete the file', finish: 'It is deleted.' });
  const yes = JSON.stringify({ action: 'click', element: 'e2', risky: true, english: 'Yes', effect: 'Confirm the deletion', finish: 'It is deleted.' });
  /** A line that begins with # is what they asked for. */
  const run = async (lines: string[], ...looks: AgentObservation[]) => {
    let i = 0;
    const script = lines.filter((line) => !line.startsWith('#'));
    const task = lines.find((line) => line.startsWith('#'))?.slice(1) ?? 'delete the rimraf file';
    const t = setup([...script, done('asked again')], { task, driver: { observe: vi.fn(async () => looks[Math.min(i++, looks.length - 1)]) }, hooks: { asked: vi.fn(async () => JSON.stringify({ verdict: 'asked', words: task })) } });
    return (await t.run()).message;
  };

  it('ends it once the file is gone, so that no other one is looked for', async () => {
    expect(await run([del], files('rimraf.js', 'a.txt'), files('a.txt'))).toBe('It is deleted.');
    expect(await run([del, yes], files('rimraf.js', 'a.txt'), dialog, files('a.txt'))).toBe('It is deleted.');
  });

  it('goes on when they may have asked for more', async () => {
    for (const task of ['delete the rimraf file and rename a to b', 'delete the rimraf file, rename a to b', 'امسح ملف rimraf وغير اسم a', 'supprime rimraf et renomme a']) {
      expect(await run([del, '#' + task], files('rimraf.js', 'a.txt'), files('a.txt'))).toBe('asked again');
    }
  });

  it('does not take it for done while the file is there, or in another window', async () => {
    expect(await run([del], files('rimraf.js', 'a.txt'))).toBe('asked again');
    expect(await run([del], files('rimraf.js', 'a.txt'), { ...files('a.txt'), window: { hwnd: '3', title: 'Other', process: 'explorer' } })).toBe('asked again');
  });
});

it('tells the AI what is gone in the window behind a dialog once that is closed', async () => {
  const files: AgentObservation = { ...page, window: { hwnd: '1', title: 'Files', process: 'app' }, elements: [el({ id: 'e1', kind: 'Button', name: 'Remove' }), el({ id: 'e2', kind: 'ListItem', name: 'List.txt' })] };
  const dialog: AgentObservation = { ...page, window: { hwnd: '2', title: 'Sure?', process: 'app', dialog: true }, elements: [el({ id: 'e1', kind: 'Button', name: 'OK' })] };
  const looks = [files, dialog, { ...files, elements: files.elements.slice(0, 1) }];
  let i = 0;
  const t = setup([SAFE, SAFE, done('ok')], { driver: { observe: vi.fn(async () => looks[Math.min(i++, 2)]) } });
  await t.run();
  expect(t.hooks.decide.mock.calls[2][1].at(-1)!.outcome).toContain('Gone: “List.txt”');
});

it('does nothing while the user types, so the focus stays with them, and thinks again after it', async () => {
  let typing = false;
  const t = setup([async () => { typing = true; return SAFE; }, SAFE, done('ok')], { hooks: { typing: () => typing } });
  const running = t.run();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(t.driver.act).not.toHaveBeenCalled();
  expect(t.driver.observe).toHaveBeenCalledTimes(1);
  typing = false;
  await vi.advanceTimersByTimeAsync(5_000);
  await running;
  expect(t.driver.act).toHaveBeenCalledTimes(1);
  expect(t.driver.observe.mock.calls.length).toBeGreaterThan(1);
});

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

describe('keeping at it', () => {
  const windows = [{ id: 'w1', hwnd: '1', app: 'Paint' }, { id: 'w2', hwnd: '2', app: 'Chrome' }];
  const at = (hwnd: string, more: Partial<AgentObservation> = {}): AgentObservation => ({ ...page, window: { hwnd, title: '', process: hwnd === '1' ? 'mspaint' : 'chrome' }, windows, ...more });
  const paint = { elements: ['Pencil', 'Black'].map((name, i) => el({ id: `e${i + 1}`, name })), screenshot: { pngDataUrl: '', width: 800, height: 600, window: { left: 0, top: 0, right: 800, bottom: 600 } } };
  const acts = (t: { driver: { act: { mock: { calls: [AgentAction, ...unknown[]][] } } } }) => t.driver.act.mock.calls.map(([action]) => action.action === 'switch_to' ? `to ${action.window}` : action.action === 'draw' ? `draw ${action.strokes.length}` : action.action === 'take_back' ? `back ${action.lines}` : action.action);

  it('goes back to its own window when the user went to another one, once they have a free moment', async () => {
    let front = '1';
    let idle = 0;
    const act = vi.fn<AgentDriver['act']>(async (action) => { if (action.action === 'switch_to') front = '1'; return { ok: true }; });
    const observe = vi.fn(async () => { if (observe.mock.calls.length === 3) front = '2'; return at(front); });
    const t = setup([SAFE, SAFE, SAFE, done('ok')], { driver: { act, observe, idle: () => ({ ms: (idle += 100), since: true }), front: () => '1' } });
    await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
    expect(acts(t)).toEqual(['click', 'click', 'to w1', 'click']);
    expect(t.hooks.progress).toHaveBeenCalledWith(expect.stringContaining('go back to Paint'), true);
    // The model is never shown the user's other window.
    expect(t.hooks.decide.mock.calls.every(([, , seen]) => seen.window.hwnd === '1')).toBe(true);
  });

  it('puts a zoom back before it answers, unless the user wanted it', async () => {
    const zooms = async (...steps: string[]) => {
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: true }));
      await setup([...steps, done('ok')], { driver: { act, observe: vi.fn(async () => at('1')) } }).run();
      return act.mock.calls.map(([action]) => action).slice(steps.length);
    };
    expect(await zooms('{"action":"zoom","direction":"in"}', '{"action":"zoom","direction":"in"}')).toEqual([{ action: 'zoom', direction: 'out', times: 6 }]);
    expect(await zooms('{"action":"zoom","direction":"in"}', '{"action":"zoom","direction":"out"}')).toEqual([]);
    expect(await zooms('{"action":"zoom","direction":"in","keep":true}')).toEqual([]);
    const act = vi.fn<AgentDriver['act']>(async () => ({ ok: true }));
    const zoom = '{"action":"zoom","direction":"in"}';
    const run = async (task: string, ...steps: string[]) => { act.mockClear(); await setup([...steps, done('ok')], { task, driver: { act, observe: vi.fn(async () => at('1')) } }).run(); return act.mock.calls.length; };
    expect(await run('zoom in on this', zoom)).toBe(1);
    // Two are enough. The third is refused, and all of it is put back.
    expect(await run('read this', zoom, zoom, zoom)).toBe(3);
  });

  describe('a control that is out of view', () => {
    const below = (more: Partial<AgentElement> = {}) => ({ ...page, elements: [el({ id: 'e2', stamp: '7,1|0,900,10,910|x', kind: 'Button', name: 'Next', offscreen: true, ...more })] });
    const step = '{"action":"click","element":"e2","english":"Next","effect":"Go on","risky":false}';
    const go = async (after: AgentObservation, revealed: AgentActResult = { ok: true }) => {
      const reveal = vi.fn(async (): Promise<AgentActResult> => revealed);
      const observe = vi.fn(async () => (reveal.mock.calls.length && revealed.ok ? after : below()));
      const t = setup([step, done('ok')], { driver: { observe, reveal } });
      await t.run();
      return { t, reveal };
    };

    it('is scrolled into view and then pressed, without asking the AI again', async () => {
      const { t, reveal } = await go(below({ id: 'e9', stamp: '7,1|0,100,10,110|y', offscreen: undefined }));
      expect(reveal).toHaveBeenCalledTimes(1);
      expect(t.driver.act.mock.calls[0][0]).toMatchObject({ action: 'click', element: 'e9' });
      expect(t.hooks.decide).toHaveBeenCalledTimes(2);
    });

    it.each([[1, 'e9'], [2, undefined]])('is found by its name when it was a file out of view and %d has it now', async (count, element) => {
      const unseen = below({ stamp: 'unseen|Next' });
      const after = { ...page, elements: Array.from({ length: count }, (_, i) => el({ id: `e${9 + i}`, stamp: `7,${i}|0,100,10,110|y`, kind: 'Button', name: 'Next' })) };
      const reveal = vi.fn(async (): Promise<AgentActResult> => ({ ok: true }));
      const t = setup([step, done('ok')], { driver: { reveal, observe: vi.fn(async () => (reveal.mock.calls.length ? after : unseen)) } });
      await t.run();
      expect(t.driver.act.mock.calls.map(([a]) => 'element' in a && a.element)[0]).toBe(element);
    });

    it('is scrolled to before an answer about it, and the AI answers from what the user sees then', async () => {
      const reveal = vi.fn(async (): Promise<AgentActResult> => ({ ok: true }));
      const shown = below({ id: 'e9', stamp: '7,1|0,100,10,110|y', offscreen: undefined });
      const t = setup([JSON.stringify({ action: 'done', message: 'Further down.', reached: true, about: 'e2' }), JSON.stringify({ action: 'done', message: 'Here it is.', reached: true, about: 'e9' })],
        { driver: { reveal, observe: vi.fn(async () => (reveal.mock.calls.length ? shown : below())) } });
      expect(await t.run()).toMatchObject({ outcome: 'done', message: 'Here it is.', steps: 1, shown: { observation: { elements: [{ id: 'e9' }] } } });
      expect(reveal).toHaveBeenCalledTimes(1);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('is answered about all the same when the app cannot scroll to it', async () => {
      const reveal = vi.fn(async (): Promise<AgentActResult> => ({ ok: false, kind: 'failed', reason: 'x' }));
      const t = setup([JSON.stringify({ action: 'done', message: 'Further down.', reached: true, about: 'e2' })], { driver: { reveal, observe: vi.fn(async () => below()) } });
      expect((await t.run()).message).toBe('Further down.');
    });

    it('is not replaced by another one of the same name', async () => {
      const { t } = await go(below({ stamp: '7,2|0,100,10,110|y', offscreen: undefined }));
      // The AI looks again instead.
      expect(t.hooks.decide.mock.calls.length).toBeGreaterThan(1);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('is tried as before when the app cannot scroll to it', async () => {
      const { t, reveal } = await go(below(), { ok: false, kind: 'failed', reason: 'x' });
      expect(reveal).toHaveBeenCalledTimes(1);
      expect(t.driver.act.mock.calls[0][0]).toMatchObject({ action: 'click', element: 'e2' });
    });
  });

  it('shows the closer picture to the next decision only', async () => {
    const act = vi.fn<AgentDriver['act']>(async (action) => (action.action === 'look_closer' ? { ok: true, closer: 'near' } : { ok: true }));
    const observe = vi.fn(async () => ({ ...at('1'), screenshot: { pngDataUrl: 'p', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } } }));
    const t = setup(['{"action":"look_closer","x":5,"y":5}', SAFE, done('ok')], { driver: { act, observe } });
    await t.run();
    expect(t.hooks.decide.mock.calls.map(([, , seen]) => seen.closer)).toEqual([undefined, 'near', undefined]);
  });

  it('asks nothing about the moves of a game it was asked to play, or about refusing cookies', async () => {
    const words = '{"action":"try_words","words":["sound"],"x":5,"y":5}';
    const refuse = '{"action":"click","element":"e1","english":"Reject all","effect":"Refuse the cookies","risky":true}';
    const seen = (more: object) => vi.fn(async () => ({ ...at('1'), screenshot: { pngDataUrl: 'p', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } }, ...more }));
    const button = (context: string) => ({ elements: [{ ...at('1').elements[0], id: 'e1', kind: 'Button', name: 'Reject all', context }] });
    const asks = async (task: string, step: string, more = {}) => { const t = setup([step, done('ok')], { task, driver: { observe: seen(more) } }); await t.run(); return t.hooks.asked.mock.calls.length + t.hooks.ask.mock.calls.length; };
    expect(await asks('Play this for me', words)).toBe(0);
    expect(await asks('Write something nice', words)).toBeGreaterThan(0);
    expect(await asks('Tell Ana about the game', words)).toBeGreaterThan(0);
    expect(await asks('Play this for me', words, { elements: [{ ...at('1').elements[0], id: 'e1', kind: 'Edit', name: 'Message #general', focused: true, editable: true }] })).toBeGreaterThan(0);
    expect(await asks('Find a mug', refuse, button('We use cookies'))).toBe(0);
    expect(await asks('Find a mug', refuse, button('Changes by the assistant'))).toBeGreaterThan(0);
  });

  it('does not let looking hide that nothing gets done', async () => {
    const read = '{"action":"read_window"}';
    const act = vi.fn<AgentDriver['act']>(async (action) => (action.action === 'read_window' ? { ok: true, read: 'text' } : { ok: false, kind: 'failed', reason: 'x' }));
    const t = setup([SAFE, read, SAFE, read, SAFE, read, SAFE, done('ok')], { driver: { act } });
    await t.run();
    expect(acts(t).filter((step) => step === 'click')).toHaveLength(2);
  });

  it('looks closer three times at most, and forgets what was planned before it saw', async () => {
    const picture = { screenshot: { pngDataUrl: 'p', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } } };
    const act = vi.fn<AgentDriver['act']>(async () => ({ ok: true, closer: 'near' }));
    const look = (x: number) => JSON.stringify({ action: 'look_closer', x, y: 5, next: [{ action: 'keys', combo: 'tab' }] });
    const t = setup(Array.from({ length: 40 }, (_, i) => look(i + 1)), { driver: { act, observe: vi.fn(async () => ({ ...at('1'), ...picture })) } });
    expect((await t.run()).outcome).toBe('failed');
    expect(acts(t)).toEqual(['look_closer', 'look_closer', 'look_closer']);
  });

  it('gives the model the text of a window once', async () => {
    const text = 'word '.repeat(500);
    const act = vi.fn<AgentDriver['act']>(async (action) => (action.action === 'read_window' ? { ok: true, read: text } : { ok: true }));
    const t = setup(['{"action":"read_window"}', SAFE, '{"action":"read_window"}', done('ok')], { driver: { act } });
    await t.run();
    const steps = t.hooks.decide.mock.calls.map(([, history]) => history.map(({ outcome }) => outcome.length));
    expect(steps[2][0]).toBeGreaterThan(2_400);
    expect(steps[3][0]).toBeLessThan(200);
    expect(steps[3][2]).toBeGreaterThan(2_400);
  });

  it('tries again when Windows does not let it back at once', async () => {
    let front = '1';
    let left = 3;
    let since = true;
    const act = vi.fn<AgentDriver['act']>(async (action) => { since = false; if (action.action !== 'switch_to') return { ok: true }; if (--left) return { ok: false, kind: 'failed', reason: 'x' }; front = '1'; return { ok: true }; });
    const observe = vi.fn(async () => { if (observe.mock.calls.length === 2) { front = '2'; since = true; } return at(front); });
    const t = setup([SAFE, SAFE, done('ok')], { driver: { act, observe, idle: () => ({ ms: 9_000, since }), front: () => '1' } });
    await t.run();
    expect(acts(t)).toEqual(['click', 'to w1', 'to w1', 'to w1', 'click']);
  });

  it('stays with a window that its own step opened, or that came up by itself, and says so', async () => {
    const own = setup([SAFE, SAFE, done('ok')], { driver: { observe: vi.fn<AgentDriver['observe']>().mockResolvedValueOnce(at('1')).mockResolvedValue(at('2')), front: () => '2', idle: () => ({ ms: 0, since: true }) } });
    await own.run();
    expect(acts(own)).toEqual(['click', 'click']);
    const popup = setup([SAFE, '{"action":"wait","seconds":1}', SAFE, done('ok')], { driver: { observe: vi.fn<AgentDriver['observe']>().mockResolvedValueOnce(at('1')).mockResolvedValueOnce(at('1')).mockResolvedValue(at('2')), idle: () => ({ ms: 0, since: false }) } });
    await popup.run();
    expect(acts(popup)).toEqual(['click', 'click']);
    expect(popup.hooks.decide.mock.calls[2][1].at(-1)).toMatchObject({ action: 'a window of Chrome', outcome: expect.stringContaining('You were working in Paint') });
  });

  it('goes on with a drawing where it was interrupted', async () => {
    const line = (x: number) => [[x, 10], [x, 90]];
    const plan = JSON.stringify({ action: 'click', element: 'e1', next: [{ action: 'draw', strokes: [1, 2, 3, 4].map(line) }, { action: 'click', element: 'e2' }, { action: 'draw', strokes: [line(5)] }] });
    let front = '1';
    const act = vi.fn<AgentDriver['act']>(async (action) => {
      if (action.action === 'switch_to') front = '1';
      if (action.action !== 'draw' || action.strokes.length !== 4) return { ok: true };
      front = '2';
      return { ok: false, kind: 'window', reason: 'x', already: 'clicked', drew: 3 };
    });
    let heard: AgentHeard[] = [];
    const t = setup([plan, done('ok')], { driver: { act, observe: vi.fn(async () => at(front, paint)), idle: () => ({ ms: 9_000, since: true }) }, hooks: { heard: vi.fn(() => heard) } });
    void Promise.resolve().then(() => { heard = []; });
    await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
    // The third line may be cut short, so it is taken back and drawn again.
    expect(acts(t)).toEqual(['click', 'draw 4', 'to w1', 'back 1', 'draw 2', 'click', 'draw 1']);
  });

  it('does not call it done, or give up, right after something went wrong', async () => {
    const act = vi.fn<AgentDriver['act']>().mockResolvedValueOnce({ ok: false, kind: 'failed', reason: 'covered' }).mockResolvedValue({ ok: true });
    const t = setup([SAFE, done('ok'), SAFE, done('ok')], { driver: { act } });
    await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
    expect(act).toHaveBeenCalledTimes(2);
    expect(t.hooks.decide.mock.calls[2][1].at(-1)!.outcome).toContain('the last step did not work');
    const lost = setup([SAFE, '{"action":"done","message":"I cannot find it","reached":false}', SAFE, done('ok')]);
    await expect(lost.run()).resolves.toMatchObject({ outcome: 'done', message: 'ok' });
    // Not for ever, and an answer without a step stands.
    const never = setup([SAFE, ...Array<Decide>(5).fill('{"action":"done","message":"It is not there.","reached":false}')]);
    await expect(never.run()).resolves.toMatchObject({ message: 'It is not there.' });
    expect(never.hooks.decide).toHaveBeenCalledTimes(4);
    const answer = setup(['{"action":"done","message":"No idea.","reached":false}']);
    await expect(answer.run()).resolves.toMatchObject({ message: 'No idea.', steps: 1 });
  });
});

describe('a press that would undo an earlier one', () => {
  // Discord has two: one keeps the name "Mute" and is a switch, the other turns into "Unmute".
  const place = (top: number) => ({ left: 0, top, right: 40, bottom: top + 40 });
  const call = (muted: boolean): AgentObservation => ({ window: { hwnd: '1', title: 'Garden club - Discord', process: 'Discord' }, windows: [], elements: [
    el({ id: 'e1', kind: 'Button', name: 'Mute', on: muted, bounds: place(0) }), el({ id: 'e2', kind: 'Button', name: muted ? 'Unmute' : 'Mute', bounds: place(50) }),
    el({ id: 'e3', kind: 'Button', name: 'Deafen', on: false, bounds: place(100) })] });
  const press = (element: string, english = 'Mute') => JSON.stringify({ action: 'click', element, english, effect: 'Switch the microphone', risky: false });
  const discord = (script: Decide[], hooks: Partial<AgentHooks> = {}) => {
    let muted = false;
    const presses: string[] = [];
    const t = setup(script, { hooks, driver: {
      observe: vi.fn(async () => call(muted)),
      act: vi.fn(async (a: AgentAction): Promise<AgentActResult> => { if (a.action === 'click') { presses.push(a.element); if (a.element !== 'e3') muted = !muted; } return { ok: true }; }),
    } });
    return { ...t, presses, muted: () => muted };
  };

  it.each([['e1', 'e2'], ['e2', 'e1'], ['e1', 'e1'], ['e2', 'e2']])('mutes once, however often the model goes on: %s, then %s', async (first, second) => {
    const t = discord([press(first), ...Array.from({ length: 30 }, (_, i): Decide => press(i % 2 ? first : second))], { asked: vi.fn(async () => NOT_ASKED) });
    expect(await t.run()).toMatchObject({ outcome: 'done' });
    expect(t.presses).toEqual([first]);
    expect(t.muted()).toBe(true);
    expect(t.hooks.ask).not.toHaveBeenCalled();
  });

  const finishing = (element: string) => JSON.stringify({ action: 'click', element, english: 'Mute', effect: 'Mute the microphone', risky: false, finish: 'You are muted now.' });
  it.each(['e1', 'e2'])('is done as soon as the screen shows that %s was switched over, without asking the model again', async (element) => {
    const t = discord([finishing(element)]);
    expect(await t.run()).toMatchObject({ outcome: 'done', message: 'You are muted now.', steps: 1 });
    expect(t.hooks.decide).toHaveBeenCalledOnce();
    expect(t.presses).toEqual([element]);
  });

  it('does not say so when nothing changed, or when the user has said something since', async () => {
    const still = setup([finishing('e1'), done('It did not work.')], { observation: call(false) });
    expect(await still.run()).toMatchObject({ message: 'It did not work.' });
    let heard: readonly AgentHeard[] = SILENCE;
    let muted = false;
    const t = setup([finishing('e1'), done('And deafened.')], { hooks: { heard: () => heard }, driver: { observe: vi.fn(async () => call(muted)),
      act: vi.fn(async (): Promise<AgentActResult> => { muted = true; heard = [{ text: 'and deafen me', continued: true }]; return { ok: true }; }) } });
    expect(await t.run()).toMatchObject({ message: 'And deafened.' });
  });

  it('never claims that it pressed nothing after a press', async () => {
    const t = discord([press('e1'), ...Array<Decide>(5).fill(JSON.stringify({ action: 'click', element: 'e2', english: 'Unmute', effect: 'Mute the microphone', risky: false }))], { asked: vi.fn(async () => NOT_ASKED) });
    expect(await t.run()).toMatchObject({ outcome: 'done', message: 'That’s done.' });
    expect(t.presses).toEqual(['e1']);
  });

  it('does not unmute someone who is muted and asks to be muted', async () => {
    const act = vi.fn(async (): Promise<AgentActResult> => ({ ok: true }));
    const unmute = JSON.stringify({ action: 'click', element: 'e2', english: 'Unmute', effect: 'Unmute the microphone', risky: false });
    const t = setup([unmute, done('You are muted already.')], { observation: call(true), driver: { act }, hooks: { asked: vi.fn(async () => NOT_ASKED) } });
    expect(await t.run()).toMatchObject({ message: 'You are muted already.' });
    expect(act).not.toHaveBeenCalled();
    expect(t.hooks.ask).not.toHaveBeenCalled();
  });

  it('tells the model why, so that it can end the task itself', async () => {
    const t = discord([press('e1'), press('e2'), done('You are muted.')]);
    expect(await t.run()).toMatchObject({ outcome: 'done', message: 'You are muted.' });
    expect(t.hooks.decide.mock.calls[2][1].at(-1)!.outcome).toContain('would undo that');
    expect(t.muted()).toBe(true);
  });

  it('switches back when the user asked for that too, as in "mute me for a minute"', async () => {
    const asked = vi.fn(async (_question: AskedQuestion, _s: AbortSignal) => ASKED);
    const t = discord([press('e1'), press('e1', 'Unmute'), press('e1', 'Unmute'), done('ok')], { asked });
    await t.run();
    expect(t.presses).toEqual(['e1', 'e1']);
    // The check is told of the first press, so that "mute me" alone is no yes to a second one.
    expect(asked.mock.calls[0][0].allowed).toHaveLength(1);
  });

  it('switches back when the user says so meanwhile', async () => {
    let heard: readonly AgentHeard[] = SILENCE;
    const run = async (answer: string | undefined) => {
      heard = SILENCE;
      const ask = vi.fn(async () => answer);
      const t = discord([press('e1'), async () => { heard = [{ text: 'no, unmute me', continued: false }]; return press('e2', 'Unmute'); }, press('e2', 'Unmute'), done('ok')], { heard: () => heard, ask, asked: vi.fn(async (q: AskedQuestion) => (q.answer ? JSON.stringify({ verdict: 'asked', words: 'yes' }) : NOT_ASKED)) });
      await t.run();
      expect(ask).toHaveBeenCalledTimes(1);
      return t.presses;
    };
    expect(await run('yes')).toEqual(['e1', 'e2']);
    // It can as well have been a video in the room.
    expect(await run(undefined)).toEqual(['e1']);
  });

  it.each([['e1', 'Mute the microphone'], ['e2', 'Mute the microphone'], ['e2', 'Mutes the microphone']])('presses nothing to mute someone who is muted: %s', async (element, effect) => {
    const act = vi.fn(async (): Promise<AgentActResult> => ({ ok: true }));
    const t = setup(Array<Decide>(5).fill(JSON.stringify({ action: 'click', element, english: 'Mute', effect, risky: false })), { observation: call(true), driver: { act } });
    expect(await t.run()).toMatchObject({ outcome: 'done', message: 'It’s that way already, so I pressed nothing.' });
    expect(act).not.toHaveBeenCalled();
  });

  it.each(['Mute the microphone', 'Unmute the microphone', 'Unmuting the microphone', 'Muting the microphone'])('never mutes someone who asked to be unmuted and is: “%s”', async (effect) => {
    for (const element of ['e1', 'e2']) for (const task of ['Unmute me.', 'Can you unmute it again?']) {
      const act = vi.fn(async (): Promise<AgentActResult> => ({ ok: true }));
      const t = setup(Array<Decide>(5).fill(JSON.stringify({ action: 'click', element, english: 'Mute', effect, risky: false, finish: 'You are unmuted now.' })), { task, observation: call(false), driver: { act } });
      expect(await t.run()).toMatchObject({ outcome: 'done', message: 'It’s that way already, so I pressed nothing.' });
      expect(act).not.toHaveBeenCalled();
    }
  });

  it.each([['e1', true, 'Unmute the microphone'], ['e2', true, 'Unmute the microphone'], ['e1', false, 'Mute the microphone'], ['e2', false, 'Mute the microphone'], ['e3', false, 'Deafen yourself'], ['e2', true, 'Turn the microphone on']])(
    'presses %s (muted: %s) to %s', async (element, muted, effect) => {
      const t = setup([JSON.stringify({ action: 'click', element, english: 'Mute', effect, risky: false }), done('ok')], { observation: call(muted) });
      await t.run();
      expect(t.driver.act).toHaveBeenCalledOnce();
    });

  it('asks a model which way a switch should go when the user speaks another script', async () => {
    for (const [verdict, presses] of [[NOT_ASKED, 0], ['{"verdict":"asked","words":"افتح المايك في Discord"}', 1]] as const) {
      const asked = vi.fn(async (_question: AskedQuestion) => verdict);
      const t = setup([...Array<Decide>(presses || 2).fill(JSON.stringify({ action: 'click', element: 'e1', english: 'Mute', effect: 'Mute the microphone', risky: false })), done('ok')], { task: 'افتح المايك في Discord', observation: call(false), hooks: { asked } });
      await t.run();
      expect(t.driver.act).toHaveBeenCalledTimes(presses);
      expect(asked.mock.calls[0][0].step.does).toContain('turns “Mute” on');
    }
  });

  it('leaves another switch alone', async () => {
    const t = discord([press('e1'), press('e3', 'Deafen'), done('ok')]);
    await t.run();
    expect(t.presses).toEqual(['e1', 'e3']);
  });

  it('presses on through a wizard and a list that counts', async () => {
    const names = ['Next', 'Install', 'Finish'];
    let at = 0;
    const t = setup([press('e1'), press('e1'), press('e1'), done('ok')], { driver: {
      observe: vi.fn(async () => ({ ...page, elements: [el({ id: 'e1', kind: 'Button', name: `${names[Math.min(at, 2)]}` })] })),
      act: vi.fn(async (): Promise<AgentActResult> => { at++; return { ok: true }; }) } });
    await t.run();
    expect(at).toBe(3);
  });
});

describe('menus', () => {
  const at = (top: number, left = 0) => ({ left, top, right: left + 100, bottom: top + 20 });
  const chip = (level: string) => el({ id: 'e1', kind: 'Button', name: `Model: Helium ${level}`, bounds: at(300) });
  const row = el({ id: 'e2', kind: 'MenuItem', name: 'Helium Medium', submenu: true, bounds: at(100) });
  const high = el({ id: 'e3', kind: 'RadioButton', name: 'High', bounds: at(100, 120) });
  const menu = { ...page, elements: [chip('Medium'), row] };
  const open = { ...page, elements: [chip('Medium'), row, high] };
  const closed = { ...page, elements: [chip('High')] };
  const press = (element: string, effect: string, more = {}) => JSON.stringify({ action: 'click', element, risky: false, english: 'Row', effect, ...more });
  const looks = (...seen: AgentObservation[]) => { let i = 0; return { observe: vi.fn(async () => seen[Math.min(i++, seen.length - 1)]) }; };

  it('points at a row whose own menu is wanted instead of choosing it, and ends when the screen shows the choice', async () => {
    const t = setup([press('e2', 'Open the levels of Helium'), press('e3', 'Set the level to High', { then_say: undefined, finish: 'It is on High now.' })], { driver: looks(menu, open, closed) });
    await expect(t.run()).resolves.toMatchObject({ outcome: 'done', message: 'It is on High now.', steps: 2 });
    expect(t.driver.act.mock.calls.map(([action]) => [action.action, (action as { element?: string }).element])).toEqual([['hover', 'e2'], ['click', 'e3']]);
    expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('Now there: “High”');
    expect(t.hooks.ask).not.toHaveBeenCalled();
  });

  it('presses the row when that is what is wanted, or when pointing at it opened nothing', async () => {
    const chosen = setup([press('e2', 'Choose the model Helium'), done('Done.')], { observation: menu });
    await chosen.run();
    expect(chosen.driver.act.mock.calls.map(([action]) => action.action)).toEqual(['click']);
    const opened = press('e2', 'Open the levels of Helium');
    const again = setup([opened, opened, done('Done.')], { observation: menu });
    await again.run();
    expect(again.driver.act.mock.calls.map(([action]) => action.action)).toEqual(['hover', 'click']);
  });

  it('neither presses nor asks about a point where nothing is', async () => {
    const t = setup([RISKY, done('Not there.'), done('Not there.')], { driver: { nothingAt: (action) => action.action === 'click_at' } });
    await t.run();
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.hooks.ask).not.toHaveBeenCalled();
    expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('nothing at that point');
  });

  it('tells what came and went, without private fields', () => {
    expect(whatCame(menu, closed)).toBe('Now there: “Model: Helium High”. Gone: “Model: Helium Medium”, “Helium Medium”.');
    expect(whatCame(menu, menu)).toBe('');
    expect(whatCame(menu, { ...closed, window: { ...page.window, hwnd: '2' } })).toBe('');
    expect(whatCame(page, { ...page, elements: [...page.elements, el({ id: 'e9', name: 'My PIN', secret: true })] })).toBe('');
  });
});

describe('deleting one of several', () => {
  const row = (id: string, name: string, top: number, more: Partial<AgentElement> = {}) => el({ id, kind: 'ListItem', name, bounds: { left: 0, top, right: 100, bottom: top + 10 }, ...more });
  const explorer = (elements: AgentElement[], more: Partial<AgentObservation> = {}): AgentObservation => ({ ...page, window: { hwnd: '1', title: 'Desktop', process: 'explorer' }, elements, ...more });
  const list = explorer([row('e1', 'Hard.txt', 40), row('e2', 'Hard 2.txt', 20), row('e3', 'icons.js', 60)]);
  const picked = (name: string) => explorer([row('e1', name, 40, { focused: true, selection: '1 this' })]);
  const dialog = (text: string): AgentObservation => ({ ...page, window: { hwnd: '7', title: 'Delete File', process: 'explorer' }, elements: [el({ id: 'e1', kind: 'Text', name: text }), el({ id: 'e2', kind: 'Button', name: 'Yes' })] });
  const which = JSON.stringify({ action: 'ask_user', question: 'Which file?', about: ['e1', 'e2'] });
  const click = (element: string) => JSON.stringify({ action: 'click', element, risky: false, english: 'File', effect: 'Select the file' });
  const del = JSON.stringify({ action: 'keys', combo: 'delete', risky: true, english: 'File', effect: 'Delete the file' });
  const yes = JSON.stringify({ action: 'click', element: 'e2', risky: true, english: 'Yes', effect: 'Confirm the deletion' });
  const looks = (...seen: AgentObservation[]) => { let i = 0; return vi.fn(async () => seen[Math.min(i++, seen.length - 1)]); };
  const second = { ask: vi.fn(async () => 'The second one.'), meant: vi.fn(async () => '{"numbers":[2]}') };

  it('counts the choices as the user sees them, and refuses the other one', async () => {
    const t = setup([which, click('e2'), click('e1'), done('ok')], { task: 'Delete the hard file', driver: { observe: looks(list) }, hooks: second });
    await t.run();
    expect(second.meant.mock.calls.at(-1)).toEqual([{ request: 'Delete the hard file', question: 'Which file?', options: ['Hard 2.txt', 'Hard.txt'], answer: 'The second one.' }, expect.anything()]);
    expect(t.driver.act.mock.calls.map(([action]) => action)).toMatchObject([{ action: 'click', element: 'e1' }]);
    const steps = t.hooks.decide.mock.calls.at(-1)![1];
    expect(steps[0]).toEqual({ action: 'asked: Which file? The choices, as they stand on the screen: 1. "Hard 2.txt", 2. "Hard.txt"', outcome: 'user: The second one. (they mean "Hard.txt")' });
    expect(steps[1].outcome).toContain('They mean "Hard.txt"');
  });

  it('deletes it and confirms it without asking', async () => {
    const t = setup([which, click('e1'), del, yes, done('Deleted.')], { task: 'Delete the hard file', driver: { observe: looks(list, list, picked('Hard.txt'), dialog('Move this file to the Recycle Bin? Hard.txt'), list) }, hooks: { ...second, ask: vi.fn(async () => 'The second one.'), asked: vi.fn(async (_question: AskedQuestion) => JSON.stringify({ verdict: 'asked', words: 'delete the hard file' })) } });
    await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
    expect(t.driver.act.mock.calls.map(([action]) => action.action)).toEqual(['click', 'keys', 'click']);
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
    expect(t.hooks.asked).toHaveBeenCalledTimes(1);
    expect(t.hooks.asked.mock.calls[0][0]).toMatchObject({ chose: ['Hard.txt'] });
  });

  it.each(['Permanently delete this file?', 'Delete these 3 items?'])('still checks “%s”', async (text) => {
    const t = setup([del, yes, done('ok')], { task: 'Delete this file', driver: { observe: looks(picked('Hard.txt'), dialog(text)) }, hooks: { asked: vi.fn(async (q: AskedQuestion) => (q.allowed.length ? NOT_ASKED : JSON.stringify({ verdict: 'asked', words: 'delete this file' }))) } });
    await t.run();
    expect(t.driver.act.mock.calls.map(([action]) => action.action)).toEqual(['keys']);
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
  });

  it('does not take a window that was there before for the confirmation', async () => {
    {
      const windows = [{ id: 'w1', hwnd: '7', app: 'explorer' }];
      const t = setup([del, yes, done('ok')], { task: 'Delete this file', driver: { observe: looks({ ...picked('Hard.txt'), windows }, dialog('Sure?')) }, hooks: { asked: vi.fn(async (q: AskedQuestion) => (q.allowed.length ? NOT_ASKED : JSON.stringify({ verdict: 'asked', words: 'delete this file' }))) } });
      await t.run();
      expect(t.hooks.ask).toHaveBeenCalledTimes(1);
    }
  });

  it('asks which one before it touches either, and names both', async () => {
    const t = setup([click('e1'), click('e1'), done('ok')], { task: 'Delete the hard file', driver: { observe: looks(list) }, hooks: { ask: vi.fn(async () => 'The second one.'), meant: vi.fn(async (q) => (q.answer === 'The second one.' ? '{"numbers":[2]}' : '{"numbers":[]}')) } });
    await t.run();
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
    expect(t.hooks.ask.mock.calls[0][0]).toBe('Which one do you mean, “Hard 2.txt” or “Hard.txt”?');
    expect((t.hooks.ask.mock.calls[0][2]!.action as { about?: string[] }).about).toEqual(['e2', 'e1']);
    expect(t.driver.act).toHaveBeenCalledTimes(1);
  });

  it('keeps off the other one, also when the request itself said which', async () => {
    const t = setup([click('e1'), click('e1'), done('ok')], { task: 'Delete the first hard file', driver: { observe: looks(list) }, hooks: { meant: vi.fn(async () => '{"numbers":[1]}') } });
    await t.run();
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.hooks.decide.mock.calls.at(-1)![1][0].outcome).toContain('They mean "Hard 2.txt"');
  });

  it('gives the other one no new name either', async () => {
    const rename = JSON.stringify({ action: 'type', element: 'e1', text: 'Notes', replace: true });
    const t = setup([rename, rename, done('ok')], { task: 'Rename the first hard file to Notes', driver: { observe: looks(list) }, hooks: { meant: vi.fn(async () => '{"numbers":[1]}') } });
    await t.run();
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.hooks.decide.mock.calls.at(-1)![1][0].outcome).toContain('They mean "Hard 2.txt"');
  });

  it('finishes a new name without a question, and asks about any other text there', async () => {
    const rename = JSON.stringify({ action: 'type', element: 'e3', text: 'Notes', replace: true });
    const enter = JSON.stringify({ action: 'keys', combo: 'enter', risky: true, english: 'Enter', effect: 'Rename the file' });
    for (const [value, asks] of [['Notes.js', 0], ['Other.js', 1]] as const) {
      const open = { ...list, elements: [el({ id: 'e9', kind: 'Edit', name: value, value, valueMark: '1:a', editable: true, focused: true })] };
      const t = setup([rename, enter, done('ok')], { task: 'Rename icons to Notes', driver: { observe: looks(list, open) } });
      await t.run();
      expect(t.hooks.ask).toHaveBeenCalledTimes(asks);
    }
  });

  it.each([['Delete the first hard file', '{"numbers":[1]}', 'e2'], ['Delete hard.txt', '', 'e1'], ['Delete icons', '', 'e3']])('does not ask for “%s”', async (task, reply, id) => {
    const meant = vi.fn(async () => reply);
    const t = setup([click(id), done('ok')], { task, driver: { observe: looks(list) }, hooks: { meant } });
    await t.run();
    expect(t.hooks.ask).not.toHaveBeenCalled();
    expect(meant).toHaveBeenCalledTimes(reply ? 1 : 0);
    expect(t.driver.act).toHaveBeenCalledTimes(1);
  });

  it('presses Delete on the file instead of a button that does not say what it deletes', async () => {
    const button = el({ id: 'e9', kind: 'Button', name: 'Löschen' });
    const press = JSON.stringify({ action: 'click', element: 'e9', risky: true, english: 'Delete', effect: 'Delete the file' });
    const run = async (seen: AgentObservation) => { const t = setup([press, done('ok')], { task: 'Delete icons', driver: { observe: looks(seen) }, hooks: { asked: vi.fn(async () => JSON.stringify({ verdict: 'asked', words: 'delete icons' })) } }); await t.run(); return t.driver.act.mock.calls.map(([action]) => action.action); };
    const seen = picked('icons.js');
    expect(await run({ ...seen, elements: [...seen.elements, button] })).toEqual(['keys']);
    // In another app the key can mean something else.
    expect(await run({ ...seen, window: { ...seen.window, process: 'chrome' }, elements: [...seen.elements, button] })).toEqual(['click']);
  });

  it('says so when a file would be gone for good, but not for OneDrive, which has its own recycle bin', async () => {
    const run = async (text: string) => { const t = setup([del, yes, done('ok')], { task: 'Delete this file', driver: { observe: looks(picked('Hard.txt'), dialog(text)) }, hooks: { asked: vi.fn(async (q: AskedQuestion) => (q.allowed.length ? NOT_ASKED : JSON.stringify({ verdict: 'asked', words: 'delete this file' }))) } }); await t.run(); return t.hooks.ask.mock.calls.map(([question]) => question); };
    expect(await run('Are you sure you want to permanently delete this file?')).toEqual(['This deletes it for good. Shall I go on?']);
    expect(await run('It will be permanently deleted from this PC. You can restore it from the OneDrive recycle bin.')).toEqual([]);
  });

  const judge = () => vi.fn(async (q: AskedQuestion) => (q.allowed.length ? NOT_ASKED : JSON.stringify({ verdict: 'asked', words: 'delete this message' })));
  it.each([['chat', 'Get Pro for $49', 'Pay now'], ['chat', 'Post this to everyone', 'Publish'], ['explorer', 'Buy space for the Recycle Bin, Hello', 'Pay now'], ['explorer', 'Move "Other.txt" to the Recycle Bin?', 'Yes'],
    ['explorer', 'Bạn có chắc chắn muốn xóa vĩnh viễn tệp này không? Hello', 'Có'], ['explorer', 'Czy na pewno chcesz trwale usunąć plik Hello?', 'Tak'], ['explorer', 'このファイルを完全に削除しますか? Hello', 'はい']])('checks what comes up after a deletion in %s: %s', async (process, text, name) => {
    const seen = { ...picked('Hello'), window: { hwnd: '1', title: 'x', process } };
    const up: AgentObservation = { ...page, window: { hwnd: '7', title: 'x', process }, elements: [el({ id: 'e1', kind: 'Text', name: text }), el({ id: 'e2', kind: 'Button', name })] };
    const t = setup([del, yes, done('ok')], { task: 'Delete this message', driver: { observe: looks(seen, up) }, hooks: { asked: judge() } });
    await t.run();
    expect(t.driver.act).toHaveBeenCalledTimes(1);
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
    // The check is told what the window says.
    if (t.hooks.asked.mock.calls.length > 1) expect(t.hooks.asked.mock.calls.at(-1)![0].step.dialog).toContain(text);
    // Gone for good instead of in the Recycle Bin: that is for the user to say, and no AI is asked.
    else expect(t.hooks.ask.mock.calls[0][0]).toContain('for good');
  });

  it('tells the check that the AI chose the file, never that the user did', async () => {
    const asked = vi.fn(async (_question: AskedQuestion) => JSON.stringify({ verdict: 'unsure', words: '' }));
    const t = setup([click('e2'), del, done('ok')], { task: 'Delete the hard file', driver: { observe: looks(list, picked('Hard 2.txt')) }, hooks: { meant: vi.fn(async () => '{"numbers":[1]}'), asked } });
    await t.run();
    expect(asked.mock.calls[0][0]).toMatchObject({ among: ['Hard 2.txt', 'Hard.txt'] });
    expect(asked.mock.calls[0][0].chose).toBeUndefined();
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
    expect(t.driver.act).toHaveBeenCalledTimes(1);
  });

  it.each([['No, the other one.', '{"numbers":[2]}', 'Hard.txt'], ['Yes.', '{"numbers":[]}', 'Hard 2.txt']])('takes the answer about a guessed file for the choice: %s', async (answer, meant, name) => {
    const asked = vi.fn(async (q: AskedQuestion) => JSON.stringify(q.answer ? { verdict: answer === 'Yes.' ? 'asked' : 'not_asked', words: 'yes' } : { verdict: q.chose?.[0] === name ? 'asked' : 'unsure', words: 'delete the hard file' }));
    const other = answer !== 'Yes.';
    const t = setup([del, del, del, done('ok')].slice(other ? 0 : 1), { task: 'Delete the hard file', driver: { observe: looks(list, picked('Hard 2.txt'), ...(other ? [picked('Hard.txt')] : [])) },
      hooks: { meant: vi.fn(async (q) => (q.answer.includes('other') && q.answer === answer ? meant : '{"numbers":[1]}')), asked, ask: vi.fn(async () => answer) } });
    t.hooks.decide.mockReset().mockResolvedValueOnce(click('e2')).mockResolvedValueOnce(del).mockResolvedValueOnce(other ? del : done('ok')).mockResolvedValue(done('ok'));
    await t.run();
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
    expect(t.driver.act).toHaveBeenCalledTimes(2);
    if (other) expect(asked.mock.calls.at(-1)![0].chose).toEqual(['Hard.txt']);
  });

  it.each([['Delete this file.', 1, 0], ['Please delete it', 1, 0], ['امسح الملف ده', 1, 0], ['Delete this file but not yet', 0, 1], ['Do not delete this file', 0, 1], ['Delete Hard', 0, 1]])('needs no opinion of the AI for a plain "%s"', async (task, acts, asks) => {
    const t = setup([del, done('ok')], { task, driver: { observe: looks(picked('List.txt')) }, hooks: { asked: vi.fn(async () => NOT_ASKED) } });
    await t.run();
    expect([t.driver.act.mock.calls.length, t.hooks.ask.mock.calls.length]).toEqual([acts, asks]);
  });

  it('stops once the one file they meant is gone, without asking the AI what is next', async () => {
    const t = setup([del, click('e1'), del, done('ok')], { task: 'Delete this file', driver: { observe: looks(picked('List.txt'), picked('List.txt'), picked('Hard.txt')) }, hooks: { asked: vi.fn(async () => NOT_ASKED) } });
    t.hooks.decide.mockReset().mockResolvedValueOnce(del).mockResolvedValue(JSON.stringify({ action: 'wait', seconds: 0 }));
    expect(await t.run()).toMatchObject({ outcome: 'done', message: '“List.txt” is deleted.' });
    expect(t.driver.act.mock.calls.filter(([a]) => a.action === 'keys')).toHaveLength(1);
  });

  it('still checks a plain “delete this” when another file is selected by then', async () => {
    const t = setup([click('e2'), del, done('ok')], { task: 'Delete this file', driver: { observe: looks(picked('List.txt'), picked('Hard.txt')) }, hooks: { asked: vi.fn(async () => NOT_ASKED) } });
    t.hooks.decide.mockReset().mockResolvedValueOnce(JSON.stringify({ action: 'wait', seconds: 0 })).mockResolvedValueOnce(del).mockResolvedValue(done('ok'));
    await t.run();
    expect(t.hooks.ask).toHaveBeenCalledTimes(1);
  });

  it('never loses a file for good because the AI calls the press harmless', async () => {
    const run = async (name: string, english: string) => {
      const up: AgentObservation = { ...page, window: { hwnd: '7', title: 'Usuń plik', process: 'explorer', dialog: true }, elements: [el({ id: 'e1', kind: 'Text', name: 'Czy na pewno chcesz trwale usunąć ten plik? Hello' }), el({ id: 'e2', kind: 'Button', name })] };
      const t = setup([del, JSON.stringify({ action: 'click', element: 'e2', risky: false, english, effect: 'Close the window' }), done('ok')], { task: 'Delete this file', driver: { observe: looks(picked('Hello'), up) }, hooks: { asked: vi.fn(async () => JSON.stringify({ verdict: 'asked', words: 'Delete this file' })) } });
      await t.run();
      return [t.driver.act.mock.calls.length, t.hooks.ask.mock.calls.length];
    };
    expect(await run('Tak', 'Yes')).toEqual([1, 1]);
    expect(await run('Nie', 'No')).toEqual([2, 0]);
  });

  it('asks about a button in other letters only when its translation is risky', async () => {
    const run = async (name: string, meaning: string | undefined, action: object = { action: 'click', element: 'e2' }) => {
      const translate = vi.fn(async () => meaning);
      const seen: AgentObservation = { ...page, elements: [el({ id: 'e2', kind: 'Button', name, bounds: { left: 100, top: 100, right: 200, bottom: 130 } })], screenshot: { pngDataUrl: '', width: 800, height: 600, window: { left: 0, top: 0, right: 800, bottom: 600 } } };
      const t = setup([JSON.stringify({ ...action, risky: false, english: 'Open', effect: 'Open it' }), done('ok')], { task: 'open it', driver: { observe: looks(seen) }, hooks: { translate, asked: vi.fn(async () => NOT_ASKED) } });
      await t.run();
      return [t.driver.act.mock.calls.length, t.hooks.ask.mock.calls.length, translate.mock.calls.length];
    };
    expect(await run('حذف الحساب', 'Delete account')).toEqual([0, 1, 1]);
    expect(await run('الإعدادات', 'Settings')).toEqual([1, 0, 1]);
    expect(await run('حذف الحساب', undefined)).toEqual([0, 1, 1]);
    expect(await run('Settings', undefined)).toEqual([1, 0, 0]);
    const point = { action: 'click_at', x: 150, y: 115 };
    expect(await run('حذف الحساب', 'Delete account', point)).toEqual([0, 1, 1]);
    expect(await run('Delete account', undefined, point)).toEqual([0, 1, 0]);
    expect(await run('Settings', undefined, point)).toEqual([1, 0, 0]);
  });

  it('says why the AI gave no answer, without trying again, when that cannot help', async () => {
    const t = setup([], { hooks: { decide: vi.fn(async () => ({ error: 'Groq couldn’t answer: no credits left' })) } });
    expect(await t.run()).toMatchObject({ outcome: 'failed', message: 'Groq couldn’t answer: no credits left' });
    expect(t.hooks.decide).toHaveBeenCalledTimes(1);
  });

  it('speaks of deleting for good only when something is deleted', async () => {
    const subscribe = JSON.stringify({ action: 'click', element: 'e2', risky: true, english: 'Subscribe', effect: 'Subscribe' });
    const seen: AgentObservation = { ...page, elements: [el({ id: 'e1', kind: 'Text', name: 'This permanently changes your plan to $49 a month' }), el({ id: 'e2', kind: 'Button', name: 'Subscribe' })] };
    const t = setup([subscribe, done('ok')], { task: 'hi', driver: { observe: looks(seen) }, hooks: { asked: vi.fn(async () => NOT_ASKED) } });
    await t.run();
    expect(t.hooks.ask.mock.calls[0][0]).toContain('Subscribe');
  });

  it.each([
    ['asks the AI again when it is only unsure about a question that was heard', ['unsure', 'unsure', 'asked'], 3, 0],
    ['asks the user when the AI stays unsure', ['unsure', 'unsure', 'unsure'], 3, 1],
    ['asks the user at once when the AI takes what was heard for an objection', ['not_asked'], 1, 1],
  ] as const)('%s', async (_name, verdicts, checks, questions) => {
    const replies: string[] = [...verdicts];
    const asked = vi.fn(async () => { const verdict = replies.shift() ?? 'not_asked'; return JSON.stringify({ verdict, words: verdict === 'asked' ? 'Delete this file' : '' }); });
    const heard = ['What are you doing?'];
    const t = setup([JSON.stringify({ action: 'keys', combo: 'delete', risky: true, english: 'Delete', effect: 'Delete the file' }), done('ok')],
      { task: 'Delete this file', driver: { observe: looks(picked('Hard.txt')) }, hooks: { asked, overheard: () => heard, ask: vi.fn(async () => '') } });
    await t.run();
    expect(asked).toHaveBeenCalledTimes(checks);
    expect(t.hooks.ask).toHaveBeenCalledTimes(questions);
  });

  it('deletes “this file” with a long name when the user had selected it', async () => {
    const t = setup([del, done('ok')], { task: 'Delete this file', driver: { observe: looks(picked('New Text Document (4).txt')) }, hooks: { asked: vi.fn(async () => JSON.stringify({ verdict: 'asked', words: 'delete this file' })) } });
    await t.run();
    expect(t.hooks.ask).not.toHaveBeenCalled();
    expect(t.driver.act).toHaveBeenCalledTimes(1);
  });
});

describe('runDesktopAssistantAgent', () => {
  it("runs steps until done and returns the model's message", async () => {
    const t = setup([SAFE, done('Left the call.')]);
    await expect(t.run()).resolves.toMatchObject({ outcome: 'done', message: 'Left the call.', steps: 2 });
    expect(t.driver.act).toHaveBeenCalledTimes(1);
    const label = describeAgentAction(SAFE_ACTION, page, 'progress');
    expect(t.hooks.progress).toHaveBeenCalledWith(label);
    expect(t.hooks.progress).toHaveBeenCalledTimes(1);
    // The model is told what happened, in the same words the user saw.
    expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: label, outcome: 'ok, to: Play the song.' }]);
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
    const asks = (answers: (string | undefined)[], checks: string[] = []) => ({
      asked: vi.fn(async () => checks.shift() ?? NOT_ASKED), ask: vi.fn(async () => answers.shift()),
    });

    it('does what the user asked for without a question, on the action and window that were checked', async () => {
      const t = setup([RISKY, done('ok')]);
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done', steps: 2 });
      expect(t.hooks.asked).toHaveBeenCalledOnce();
      expect(t.hooks.asked.mock.calls[0][0]).toMatchObject({ said: ['do it'], allowed: [] });
      expect(t.hooks.ask).not.toHaveBeenCalled();
      expect(t.driver.act).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'click_at' }), page, expect.anything());
    });

    it('tells the next check what was already done because of the same words', async () => {
      const t = setup([RISKY, RISKY, done('ok')]);
      await t.run();
      expect(t.hooks.asked.mock.calls[1][0].allowed).toEqual([describeAgentAction({ action: 'click_at', x: 5, y: 6 }, page, 'approval')]);
    });

    it.each(['not json', undefined, '{"verdict":"asked","words":"something nobody said"}'])('asks when the check says %j', async (reply) => {
      const t = setup([RISKY], { hooks: { asked: vi.fn(async () => reply) } });
      expect((await t.run()).outcome).toBe('cancelled');
      expect(t.hooks.ask).toHaveBeenCalledOnce();
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('asks in words what the user did not ask for, and acts after a yes', async () => {
      const hooks = asks(['yeah go on'], [NOT_ASKED, '{"verdict":"asked","words":"yeah go on"}']);
      const t = setup(['{"action":"click_at","x":5,"y":6,"risky":true,"english":"Pay","effect":"Pay for the order"}', done('ok')], { hooks });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(t.hooks.ask).toHaveBeenCalledExactlyOnceWith('Shall I pay for the order?', expect.anything(), { action: expect.objectContaining({ x: 5 }), observation: page });
      expect(t.hooks.asked.mock.calls[1][0].answer).toEqual({ question: 'Shall I pay for the order?', reply: 'yeah go on' });
      expect(t.driver.act).toHaveBeenCalledOnce();
    });

    it('does not act on any other answer, and lets the model go on with it', async () => {
      const t = setup([RISKY, done('ok')], { hooks: asks(['no, the other one']) });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(t.driver.act).not.toHaveBeenCalled();
      expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: expect.stringMatching(/^asked: Shall I /), outcome: expect.stringMatching(/^not done\. The user answered: “no, the other one”\. Do what that says now\./) }]);
    });

    it('cancels when nobody answers', async () => {
      const t = setup([RISKY], { hooks: asks([undefined]) });
      expect(await t.run()).toMatchObject({ outcome: 'cancelled', message: "I didn't get an answer, so I cancelled. Nothing else was done." });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it.each<[string, string]>([
      ['opening an app', '{"action":"open_app","name":"Paint"}'],
      ['a control nobody can name', '{"action":"click_at","x":5,"y":6,"risky":false,"english":"Channel","effect":"Open the channel"}'],
      ['pasting', '{"action":"keys","combo":"ctrl+v"}'],
      ['a shortcut', '{"action":"keys","combo":"ctrl+shift+k"}'],
    ])('neither checks nor asks for %s', async (_name, reply) => {
      const t = setup([reply, done('ok')], { observation: { ...page, elements: [el({ id: 'e1', name: 'Notes', editable: true, focused: true, value: 'x' })] } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(t.hooks.asked).not.toHaveBeenCalled();
      expect(t.hooks.ask).not.toHaveBeenCalled();
      expect(t.driver.act).toHaveBeenCalledOnce();
    });

    it('checks when the model flags a safe step as risky', async () => {
      const t = setup(['{"action":"click","element":"e1","risky":true,"english":"Play","effect":"Play the song"}', done('ok')]);
      await t.run();
      expect(t.hooks.asked).toHaveBeenCalledOnce();
    });

    it('refuses Enter where typed text is run, tells the model, and lets it try another way', async () => {
      const explorer: AgentObservation = { ...page, window: { hwnd: '1', title: 'Files', process: 'explorer' }, elements: [el({ id: 'e1', name: 'Address Bar', automationId: 'TextBox', editable: true, focused: true, value: 'cmd' })] };
      const t = setup(['{"action":"keys","combo":"enter"}', done('ok')], { observation: explorer });
      expect((await t.run()).outcome).toBe('done');
      expect(t.hooks.ask).not.toHaveBeenCalled();
      expect(t.driver.act).not.toHaveBeenCalled();
      expect(t.hooks.decide.mock.calls[1][1]).toEqual([{ action: 'Pressing Enter in Explorer', outcome: expect.stringMatching(/^failed: .*click it in File Explorer/) }]);
      const stubborn = setup(Array(15).fill('{"action":"keys","combo":"enter"}'), { observation: explorer });
      expect(await stubborn.run()).toMatchObject({ outcome: 'failed', steps: 8 });
    });

    it('never acts on a blocked step', async () => {
      const t = setup(['{"action":"type","text":"hunter2"}', done('ok')], { observation: passwordPage });
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).toMatch(/password/i);
      expect(result.message).toMatch(/terminal/i);
      expect(t.hooks.ask).not.toHaveBeenCalled();
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('stops at the check when a stop arrives, and sends nothing', async () => {
      const t = setup([RISKY], { hooks: { asked: vi.fn(() => new Promise<string>(() => undefined)) } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped' });
      expect(t.driver.act).not.toHaveBeenCalled();
    });
  });

  describe('what is heard while it works', () => {
    it('counts the rest of the request as permission, and anything later only as something to weigh', async () => {
      const heard = [{ text: 'and send it', continued: true }, { text: 'buy it now', continued: false }];
      const t = setup([RISKY, done('ok')], { hooks: { heard: vi.fn(() => heard) } });
      await t.run();
      expect(t.hooks.asked.mock.calls[0][0]).toMatchObject({ said: ['do it', 'and send it'], heard: ['buy it now'] });
    });

    it('checks once more when something was said during the check', async () => {
      let heard: AgentHeard[] = [];
      const asked = vi.fn(async () => {
        if (heard.length) return NOT_ASKED;
        heard = [{ text: 'no wait, not that one', continued: false }];
        return ASKED;
      });
      const t = setup([RISKY], { hooks: { asked, heard: vi.fn(() => heard) } });
      expect((await t.run()).outcome).toBe('cancelled');
      expect(asked).toHaveBeenCalledTimes(2);
      expect(t.driver.act).not.toHaveBeenCalled();
    });
  });

  it('closes no window that nobody asked to close', async () => {
    const t = setup([JSON.stringify({ action: 'keys', combo: 'alt+f4', effect: 'Close the page', risky: false }), done('ok')], { hooks: { asked: vi.fn(async () => NOT_ASKED), ask: vi.fn(async () => 'no') } });
    expect(await t.run()).toMatchObject({ outcome: 'done' });
    expect(t.hooks.ask).toHaveBeenCalledOnce();
    expect(t.driver.act).not.toHaveBeenCalled();
  });

  describe('playing a word game', () => {
    const board = (hwnd = '1'): AgentObservation => ({ windows: [], window: { hwnd, title: 'Word game', process: 'chrome' }, elements: [el({ id: 'e1', name: 'Word', editable: true, focused: true, value: '' })],
      screenshot: { pngDataUrl: '', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } } });
    const tryWords = (...words: string[]) => JSON.stringify({ action: 'try_words', words, x: 5, y: 5 });
    const watch = JSON.stringify({ action: 'wait_for_change', seconds: 30 });

    it('is checked with the user’s words once, not at every turn, and waits as often as it takes', async () => {
      const t = setup([tryWords('train'), ...Array<string>(50).fill(watch), tryWords('trade'), done('ok')], { observation: board() });
      expect(await t.run()).toMatchObject({ outcome: 'done', message: 'ok', steps: 3 });
      expect(t.hooks.asked).toHaveBeenCalledOnce();
      expect(t.driver.act).toHaveBeenCalledTimes(52);
      // The words already used are still in what the model sees.
      expect(t.hooks.decide.mock.lastCall![1].map((step) => step.action)).toEqual([expect.stringContaining('train'), expect.stringContaining('Waiting'), expect.stringContaining('trade')]);
    });

    it('types nothing but single words', () => {
      const parsed = (...words: unknown[]) => parseAgentAction(JSON.stringify({ action: 'try_words', words, x: 5, y: 5 }), board());
      expect(parsed('train', ' trade ', 'train')).toMatchObject({ action: { words: ['train', 'trade'] } });
      const holding = (letters: unknown, ...words: string[]) => parseAgentAction(JSON.stringify({ action: 'try_words', letters, words, x: 5, y: 5 }), board());
      expect(holding('OUN', 'mouse', 'Round')).toMatchObject({ action: { words: ['Round'] } });
      expect(holding('OUN', 'mouse')).toHaveProperty('error');
      expect(holding(null, 'mouse')).toMatchObject({ action: { words: ['mouse'] } });
      for (const words of [[], ['two words'], ['a\nb'], ['x.com'], ['/kick'], [7], ['a'.repeat(41)]]) expect(parsed(...words)).toHaveProperty('error');
    });
  });

  describe('a drawing planned as a whole', () => {
    const paint = (first = 1): AgentObservation => ({ windows: [], window: { hwnd: '1', title: 'Paint', process: 'mspaint' }, elements: [...['Pencil', 'Fill', 'Black'].map((name, i) => el({ id: `e${first + i}`, kind: 'Button', name }))],
      screenshot: { pngDataUrl: '', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } } });
    const pick = (element: string, name: string) => ({ action: 'click', element, english: name, effect: `Choose ${name} for the drawing`, risky: false });
    const line = { action: 'draw', strokes: [[[1, 1], [9, 9]]], english: 'Canvas', effect: 'Draw a line', risky: false };
    const picture = JSON.stringify({ ...pick('e1', 'Pencil'), next: [line, pick('e2', 'Fill'), pick('e3', 'Black'), line, line] });

    it('is drawn without asking the model again, with the tools found by name in every look', async () => {
      let looks = 0;
      // The ids are different in every look.
      const t = setup([picture, done('ok')], { driver: { observe: vi.fn(async () => paint(1 + 10 * looks++)) } });
      expect(await t.run()).toMatchObject({ outcome: 'done', message: 'ok' });
      expect(t.hooks.decide).toHaveBeenCalledTimes(2);
      expect(t.driver.act.mock.calls.map(([a]) => (a.action === 'click' ? a.element : a.action))).toEqual(['e1', 'draw', 'e22', 'e33', 'draw', 'draw']);
      expect(t.hooks.ask).not.toHaveBeenCalled();
    });

    it.each([['gone', () => paint().elements.slice(0, 1)], ['there twice', () => [...paint().elements, el({ id: 'e9', kind: 'Button', name: 'Fill' })]]])('goes back to the model when a tool is %s', async (_, elements) => {
      let looks = 0;
      const t = setup([picture, done('ok')], { driver: { observe: vi.fn(async () => (looks++ ? { ...paint(), elements: elements() } : paint())) } });
      expect(await t.run()).toMatchObject({ outcome: 'done' });
      expect(t.driver.act).toHaveBeenCalledTimes(2);
      expect(t.hooks.decide).toHaveBeenCalledTimes(2);
    });
  });

  describe('steps planned ahead', () => {
    const field: AgentObservation = { ...page, elements: [el({ id: 'e1', name: 'Notes', editable: true, focused: true, value: 'x' })] };
    const plan = (next: object[]) => JSON.stringify({ action: 'type', element: 'e1', text: ' a', replace: false, next });

    it('carries them out without asking the AI again, each after a new look', async () => {
      const t = setup([plan([{ action: 'keys', combo: 'tab' }, { action: 'type', text: ' b', replace: false }]), done('ok')], { observation: field });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done', steps: 4 });
      expect(t.hooks.decide).toHaveBeenCalledTimes(2);
      expect(t.driver.observe).toHaveBeenCalledTimes(4);
      expect(t.driver.act).toHaveBeenCalledTimes(3);
    });

    it('says which words of a long text changed', () => {
      expect(whatChanged('Please anser when you have time', 'Please answer when you have time')).toBe('“anser” became “answer”, and the rest is as it was');
      expect(whatChanged('Lazy Gamers', 'Gamers')).toBe('“Lazy” is gone, and the rest is as it was');
      expect(whatChanged('See you', 'See you soon')).toBe('“soon” is new, and the rest is as it was');
      expect(whatChanged('a a', 'a')).toBe('“a” is gone, and the rest is as it was');
      expect(whatChanged('same', 'same')).toBe('The text is the same as before');
    });

    it('sends nothing that stands right behind the old text without a space', async () => {
      const add = (text: string) => setup([JSON.stringify({ action: 'type', element: 'e1', text, replace: false, next: [{ action: 'keys', combo: 'tab' }] }), done('ok')], { observation: field });
      const glued = add('bring snacks');
      await glued.run();
      expect(glued.driver.act).toHaveBeenCalledOnce();
      expect(glued.hooks.decide.mock.calls[1][1][0].outcome).toContain('right behind “x” without a space');
      const spaced = add(', bring snacks');
      await spaced.run();
      expect(spaced.driver.act).toHaveBeenCalledTimes(2);
    });

    it('shows the check what a name was before it was changed', async () => {
      const asked = vi.fn<NonNullable<AgentHooks['asked']>>(async () => JSON.stringify({ verdict: 'not_asked', words: '' }));
      let value = 'Lazy Gamers';
      const named = (): AgentObservation => ({ ...page, elements: [el({ id: 'e1', kind: 'Edit', name: 'Group Name', editable: true, focused: true, value }), el({ id: 'e2', kind: 'Button', name: 'Save' })] });
      const t = setup([JSON.stringify({ action: 'type', element: 'e1', text: 'Gamers', replace: true }), JSON.stringify({ action: 'click', element: 'e2', effect: 'Save the name', risky: true }), done('ok')], {
        driver: { observe: vi.fn(async () => named()), act: vi.fn(async (a: AgentAction) => { if (a.action === 'type') value = a.text; return { ok: true } as const; }) }, hooks: { asked } });
      await t.run();
      expect(asked.mock.calls[0][0].step.fields).toEqual([{ name: 'Group Name', text: 'Gamers', before: 'Lazy Gamers', focused: true }]);
    });

    it('never replaces text that the model had not seen when it planned to', async () => {
      const t = setup([JSON.stringify({ action: 'keys', combo: 'tab', next: [{ action: 'type', text: 'b', replace: true }, { action: 'keys', combo: 'enter' }] }), done('ok')], { observation: field });
      await t.run();
      expect(t.driver.act.mock.calls.map(([a]) => a.action)).toEqual(['keys']);
      expect(t.hooks.decide).toHaveBeenCalledTimes(2);
    });

    it('presses no Enter when the old text stayed, and remembers what was replaced', async () => {
      const edit = JSON.stringify({ action: 'type', element: 'e1', text: 'Unemployed', replace: true, next: [{ action: 'keys', combo: 'enter' }] });
      const kept = setup([edit, done('ok')], { observation: field, driver: { act: vi.fn(async () => ({ ok: false, kind: 'failed', reason: 'The old text is still in the field' }) as const) } });
      await kept.run();
      expect(kept.driver.act.mock.calls.map(([a]) => a.action)).not.toContain('keys');
      const worked = setup([edit, done('ok')], { observation: field });
      await worked.run();
      expect(worked.hooks.decide.mock.calls[1][1][0]).toEqual({ action: 'Replacing the text in Notes with "Unemployed" in Notepad', outcome: 'ok. Its text before was “x”' });
    });

    it.each<[string, object]>([
      ['a click on nothing', { action: 'click', element: 'e9' }], ['a point', { action: 'click_at', x: 1, y: 1 }], ['a control made up', { action: 'click', control: { kind: 'Button', name: 'Next' } }], ['more plans', { action: 'keys', combo: 'tab', next: [] }],
    ])('drops a plan with %s in it', async (_name, step) => {
      const t = setup([plan([step]), done('ok')], { observation: field });
      await t.run();
      expect(t.driver.act).toHaveBeenCalledOnce();
    });

    describe('that name a control', () => {
      const form = (...els: AgentElement[]): AgentObservation => ({ ...page, elements: els });
      const button = (id: string, name: string, more: Partial<AgentElement> = {}) => el({ id, kind: 'Button', name, ...more });
      const field = (id: string, name: string, value = '') => el({ id, name, editable: true, value });
      const click = (element: string, more = {}) => ({ action: 'click', element, risky: false, english: 'Button', effect: 'Press it', ...more });
      const several = (first: object, ...next: object[]) => JSON.stringify({ ...first, next });
      const seen = (...looks: AgentObservation[]) => { let i = 0; return { observe: vi.fn(async () => looks[Math.min(i++, looks.length - 1)]) }; };
      const pressed = (t: { driver: { act: { mock: { calls: [AgentAction, AgentObservation, ...unknown[]][] } } } }) => t.driver.act.mock.calls.map(([action, o]) => o.elements.find(e => 'element' in action && e.id === action.element)?.name);

      it('finds each again in the window as it is by then, without asking the AI', async () => {
        const t = setup([several(click('e1'), click('e2'), click('e3')), done('ok')], { driver: seen(
          form(button('e1', 'Bold'), button('e2', 'Italic'), button('e3', 'OK')), form(button('e1', 'OK'), button('e2', 'Bold'), button('e3', 'Italic')), form(button('e1', 'OK'), button('e2', 'Bold'), button('e3', 'Italic'))) });
        await t.run();
        expect(pressed(t)).toEqual(['Bold', 'Italic', 'OK']);
        expect(t.hooks.decide).toHaveBeenCalledTimes(2);
      });

      it.each<[string, AgentObservation]>([
        ['is gone', form(button('e1', 'Bold'))],
        ['is there twice', form(button('e2', 'Italic'), button('e3', 'Italic'))],
        ['is another one with that name', form(button('e1', 'Bold'), button('e2', 'Italic', { automationId: 'other' }))],
        ['is there, but a menu or a dialog came up in the window', form(button('e1', 'Bold'), button('e2', 'Italic'), button('e3', 'Discard'))],
        ['is in another window', { ...form(button('e1', 'Bold'), button('e2', 'Italic')), window: { ...page.window, hwnd: '2' } }],
      ])('looks again when the next one %s', async (_name, after) => {
        const t = setup([several(click('e1'), click('e2')), done('ok')], { driver: seen(form(button('e1', 'Bold'), button('e2', 'Italic')), after) });
        await t.run();
        expect(pressed(t)).toEqual(['Bold']);
        expect(t.hooks.decide).toHaveBeenCalledTimes(2);
      });

      it('leaves out what could not be told apart to begin with', async () => {
        const t = setup([several(click('e1'), click('e2')), done('ok')], { observation: form(button('e1', 'Bold'), button('e2', 'More'), button('e3', 'More')) });
        await t.run();
        expect(pressed(t)).toEqual(['Bold']);
      });

      it('fills in several fields, and replaces only the text it has seen', async () => {
        const type = (element: string, text: string) => ({ action: 'type', element, text, replace: true });
        const run = async (city: string) => {
          const t = setup([several(type('e1', 'Ana'), type('e2', 'Lisbon')), done('ok')], { driver: seen(form(field('e1', 'Name'), field('e2', 'City', 'Rome')), form(field('e1', 'Name', 'Ana'), field('e2', 'City', city))) });
          await t.run();
          return pressed(t);
        };
        expect(await run('Rome')).toEqual(['Name', 'City']);
        expect(await run('Paris')).toEqual(['Name']);
      });

      it('asks about a planned step that matters, like about any other', async () => {
        const t = setup([several(click('e1'), click('e2', { risky: true, english: 'Send', effect: 'Send the message' })), done('ok')], {
          observation: form(button('e1', 'Bold'), button('e2', 'Send')), hooks: { asked: vi.fn(async () => NOT_ASKED) } });
        await t.run();
        expect(t.hooks.ask).toHaveBeenCalledOnce();
        expect(pressed(t)).toEqual(['Bold']);
      });
    });

    it('drops them when a step failed, another window is in front, or the user said something', async () => {
      const next = [{ action: 'keys', combo: 'tab' }];
      const failed = setup([plan(next), done('ok')], { observation: field, driver: { act: vi.fn(async () => ({ ok: false, kind: 'failed', reason: 'x' }) as const) } });
      await failed.run();
      expect(failed.driver.act).toHaveBeenCalledOnce();
      const other = { ...field, window: { ...field.window, hwnd: '2' } };
      const changed = setup([plan(next), done('ok')], { driver: { observe: vi.fn<AgentDriver['observe']>().mockResolvedValueOnce(field).mockResolvedValue(other) } });
      await changed.run();
      expect(changed.driver.act).toHaveBeenCalledOnce();
      let heard: AgentHeard[] = [];
      const spoken = setup([plan(next), done('ok')], { observation: field, driver: { act: vi.fn(async () => { heard = [{ text: 'use the other one', continued: false }]; return { ok: true } as const; }) }, hooks: { heard: vi.fn(() => heard) } });
      await spoken.run();
      expect(spoken.driver.act).toHaveBeenCalledOnce();
    });
  });

  describe('bad replies', () => {
    it('retries a bad reply a few times, then stops', async () => {
      const t = setup(Array(9).fill('not json'));
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(t.hooks.decide).toHaveBeenCalledTimes(4);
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
    /** The mouse is moved until `still` is called. */
    const moving = () => {
      let moved = true;
      return { still: () => { moved = false; }, userMovedMouse: vi.fn(() => moved) };
    };

    it('asks for the mouse, waits until it is left alone, looks again and goes on', async () => {
      const mouse = moving();
      const t = setup([SAFE, SAFE, done('ok')], { driver: { userMovedMouse: mouse.userMovedMouse } });
      const run = await start(t);
      expect(t.hooks.progress).toHaveBeenLastCalledWith('Please leave the mouse still so I can work', true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(t.driver.act).not.toHaveBeenCalled();
      mouse.still();
      await vi.advanceTimersByTimeAsync(700);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done', steps: 2 });
      expect(t.driver.observe).toHaveBeenCalledTimes(3);
      expect(t.driver.act).toHaveBeenCalledOnce();
    });

    it('does not count the time the user has the mouse, and can be stopped meanwhile', async () => {
      const t = setup([SAFE], { driver: { userMovedMouse: vi.fn(() => true) } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(AGENT_MAX_MS + 60_000);
      expect(run.settled()).toBe(false);
      t.control.abort();
      await expect(run.promise).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('goes on after a step that the mouse cut short, and tells the model how far it got', async () => {
      const act = vi.fn<AgentDriver['act']>().mockResolvedValueOnce({ ok: false, kind: 'moved', reason: 'The mouse moved.', already: 'typed' }).mockResolvedValue({ ok: true });
      const t = setup([SAFE, done('ok')], { driver: { act } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toBe('interrupted, the user moved the mouse: The mouse moved. Part of the text was already typed.');
    });

    const result = (kind: 'window' | 'stale', already?: 'typed') => ({ ok: false, kind, reason: 'Something is different', ...(already ? { already } : {}) }) as const;

    it('looks again when the window changed before anything was sent, but not for ever', async () => {
      const late = setup([SAFE, done('ok')], { driver: { act: vi.fn<AgentDriver['act']>().mockResolvedValueOnce(result('window')).mockResolvedValue({ ok: true }) } });
      await expect(late.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(late.hooks.decide.mock.calls[1][1][0].outcome).toBe('another window came to the front, look again: Something is different');
      const t = setup(Array(20).fill(SAFE), { driver: { act: vi.fn(async () => result('window')) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: 'The window changed, so I stopped.', steps: 10 });
    });

    it('gives a control that keeps changing the same limit, so it cannot go on for ever', async () => {
      const t = setup(Array(15).fill(RISKY), { driver: { act: vi.fn(async () => result('stale')) } });
      await expect(t.run()).resolves.toEqual({ outcome: 'stopped', message: 'The screen kept changing, so I stopped.', steps: 10 });
      // Taking turns does not get around it, and a step that worked starts the count again.
      const turns = Array.from({ length: 10 }, (_, i) => result(i % 2 ? 'stale' : 'window'));
      const kinds: AgentActResult[] = [...turns.slice(1), { ok: true }, ...turns];
      const mixed = setup(Array(25).fill(SAFE), { driver: { act: vi.fn(async () => kinds.shift()!) } });
      await expect(mixed.run()).resolves.toMatchObject({ outcome: 'stopped', steps: 20 });
    });

    it('has the model read what is there when the window changed after part of a text went in', async () => {
      const t = setup([SAFE, SAFE, done('ok')], { driver: { act: vi.fn<AgentDriver['act']>().mockResolvedValueOnce(result('window', 'typed')).mockResolvedValue({ ok: true }) } });
      await expect(t.run()).resolves.toMatchObject({ outcome: 'done' });
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toMatch(/Part of the text was already typed\. Read what is there/);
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
      expect(t.hooks.ask).not.toHaveBeenCalled();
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
    // now() jumps past the time limit while the model is deciding, before the timer has had a chance to fire.
    const jumping = (script: (jump: () => void) => Decide[], o: Setup = {}) => {
      let offset = 0;
      const jump = () => void (offset = AGENT_MAX_MS + 1);
      return setup(script(jump), { ...o, hooks: { now: () => Date.now() + offset, ...o.hooks } });
    };
    const late = (jump: () => void, reply: string): Decide => async () => (jump(), reply);

    it('does not act on a safe step once the time is used up', async () => {
      const t = jumping((jump) => [late(jump, SAFE)]);
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'failed', message: expect.stringMatching(/too long/i) });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('does not ask about a risky step once the time is used up', async () => {
      const t = jumping((jump) => [late(jump, RISKY)]);
      expect((await t.run()).outcome).toBe('failed');
      expect(t.hooks.ask).not.toHaveBeenCalled();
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
      expect((await t.run()).outcome).toBe('failed');
      expect(t.driver.userMovedMouse).not.toHaveBeenCalled();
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
            offset = AGENT_MAX_MS + 1;
          }),
        },
      });
      control = t.control;
      await expect(t.run()).resolves.toMatchObject({ outcome: 'stopped', message: STOPPED });
    });
  });

  describe('what the driver reports', () => {
    it('re-observes after a stale target, counts the step, and checks again instead of reusing the permission', async () => {
      const act = vi
        .fn<AgentDriver['act']>()
        .mockResolvedValueOnce({ ok: false, kind: 'stale', reason: 'The button changed' })
        .mockResolvedValue({ ok: true });
      const t = setup([RISKY, RISKY, done('ok')], { driver: { act } });
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'done', steps: 3 });
      expect(t.driver.observe).toHaveBeenCalledTimes(3);
      expect(t.hooks.asked).toHaveBeenCalledTimes(2);
      expect(act).toHaveBeenCalledTimes(2);
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('The button changed');
    });

    it('records a failure with its reason, does not try the same a third time, and ends after a few', async () => {
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: false, kind: 'failed', reason: 'No such field' }));
      const t = setup(Array(12).fill(SAFE), { driver: { act } });
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'failed', steps: 8 });
      expect(act).toHaveBeenCalledTimes(2);
      expect(t.hooks.decide.mock.calls[3][1][2].outcome).toContain('another way');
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
      const other = '{"action":"scroll","direction":"down"}';
      const t = setup([SAFE, SAFE, other, ...Array<Decide>(12).fill(SAFE)], { driver: { act } });
      const result = await t.run();
      expect(result).toMatchObject({ outcome: 'failed' });
      expect(act).toHaveBeenCalledTimes(5); // two, a success, then two more before it is no longer tried
    });

    it('does not let a stale result reset the failure streak', async () => {
      const failed: AgentActResult = { ok: false, kind: 'failed', reason: 'x' };
      const act = vi
        .fn<AgentDriver['act']>()
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce({ ok: false, kind: 'stale', reason: 's' })
        .mockResolvedValue(failed);
      const t = setup(Array<Decide>(12).fill(SAFE), { driver: { act } });
      expect(await t.run()).toMatchObject({ outcome: 'failed' });
    });

    it('draws the same picture again only so often, and leaves the last one there', async () => {
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: true }));
      const t = setup(Array.from({ length: 9 }).flatMap((): Decide[] => ['{"action":"take_back"}', SAFE]), { driver: { act } });
      expect((await t.run()).outcome).toBe('failed');
      expect(act.mock.calls.filter(([action]) => action.action === 'take_back')).toHaveLength(6);
      expect(act.mock.lastCall![0].action).toBe('click');
    });

    it('does not claim nothing was done after text was partly typed, and tells the model', async () => {
      const reason = 'Part of the text was already typed: "Hel"';
      const already = 'typed' as const;
      const act = vi.fn<AgentDriver['act']>(async () => ({ ok: false, kind: 'failed', reason, already }));
      const t = setup(Array(12).fill(SAFE), { driver: { act } });
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).toBe("That didn't work after a few tries, so I stopped. Part of the text was already typed.");
      expect(t.hooks.decide.mock.calls[1][1][0].outcome).toContain('already typed');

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
      const result = await t.run();
      expect(result.outcome).toBe('failed');
      expect(result.message).toMatch(/window/i);
      expect(observe).toHaveBeenCalledTimes(5);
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
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done', message: 'ok', steps: 2 });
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
      const result = await setup([SAFE, JSON.stringify({ action: 'done', message: text })]).run();
      expect([...result.message].length).toBeLessThanOrEqual(300);
      expect(result.message).toBe(`${'a'.repeat(298)}😀…`);
    });

    it('gives an answer that needed no step its lines and its length', async () => {
      const text = `Two things:\n- one\n- two${'\n'.repeat(5)}${'long '.repeat(100)}`;
      const result = await setup([JSON.stringify({ action: 'done', message: text })]).run();
      expect(result).toMatchObject({ outcome: 'done', steps: 1 });
      expect(result.message).toBe(text.replace('\n\n\n\n\n', '\n\n').trim());
    });

    it('hands over a request that is not about the screen, but only before it began', async () => {
      const at = setup(['{"action":"hand_over"}']);
      expect(await at.run()).toEqual({ outcome: 'handed', message: '', steps: 0 });
      expect(at.driver.act).not.toHaveBeenCalled();
      const late = setup([SAFE, '{"action":"hand_over"}', done('ok')]);
      expect(await late.run()).toMatchObject({ outcome: 'done', message: 'ok' });
      expect(late.hooks.decide.mock.calls[2][1].at(-1)!.outcome).toContain('you have begun');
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
    it('stops after 100 acts even when the model never says done', async () => {
      const t = setup(Array.from({ length: 101 }, (_, i): Decide => ([SAFE, '{"action":"scroll","direction":"down"}', '{"action":"scroll","direction":"up"}'][i % 3])));
      expect(AGENT_MAX_STEPS).toBe(100);
      expect(await t.run()).toMatchObject({ outcome: 'failed', steps: 100 });
      expect(t.driver.act).toHaveBeenCalledTimes(100);
    });

    it('stops when the same step is done over and over', async () => {
      const t = setup(Array<Decide>(50).fill(SAFE));
      expect(await t.run()).toMatchObject({ outcome: 'failed', steps: 12 });
    });

    it('stops when two steps only take turns', async () => {
      const t = setup(Array.from({ length: 100 }, (_, i): Decide => (i % 2 ? SAFE : '{"action":"scroll","direction":"down"}')));
      expect(await t.run()).toMatchObject({ outcome: 'failed', steps: 40 });
    });

    it('tells the model the last 30 steps', async () => {
      const t = setup([...Array.from({ length: 40 }, (_, i): Decide => ([SAFE, '{"action":"scroll","direction":"down"}', '{"action":"scroll","direction":"up"}'][i % 3])), done('ok')]);
      await t.run();
      expect(t.hooks.decide.mock.calls.at(-1)![1]).toHaveLength(30);
    });

    it('does not count time spent waiting on a question', async () => {
      const ask = vi.fn(() => new Promise<string>((resolve) => setTimeout(() => resolve('first'), AGENT_MAX_MS + 1_000)));
      const t = setup(['{"action":"ask_user","question":"Which?"}', done('ok')], { hooks: { ask } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(AGENT_MAX_MS + 1_000);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'done' });
    });

    it('ends after 20 minutes of work and aborts the step still running', async () => {
      let actSignal: AbortSignal | undefined;
      const act = vi.fn((_a: AgentAction, _o: AgentObservation, signal: AbortSignal) => {
        actSignal = signal;
        return new Promise<AgentActResult>((resolve) => setTimeout(() => resolve({ ok: true }), 350_000));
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
      const act = vi.fn(() => new Promise<AgentActResult>((resolve) => setTimeout(() => resolve({ ok: true }), 700_000)));
      const ask = vi.fn(() => new Promise<string>((resolve) => setTimeout(() => resolve('first'), 200_000)));
      const t = setup([SAFE, '{"action":"ask_user","question":"Which?"}', SAFE, done('ok')], { driver: { act }, hooks: { ask } });
      const run = await start(t);
      await vi.advanceTimersByTimeAsync(700_000 + 200_000 + 499_999);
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
      expect(decideSignal?.aborted).toBe(true);
      late?.(SAFE);
      await vi.advanceTimersByTimeAsync(0);
      // It asks again, and gives up when there is still nothing.
      await vi.advanceTimersByTimeAsync(2 * AGENT_DECISION_MS + 10_000);
      await expect(run.promise).resolves.toMatchObject({ outcome: 'failed', steps: 0 });
      expect(t.hooks.decide).toHaveBeenCalledTimes(3);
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

    it('stops at once during the check, and a yes arriving later does nothing', async () => {
      let answer: ((value: string) => void) | undefined;
      const t = setup([RISKY], { hooks: { asked: vi.fn(() => new Promise<string>((resolve) => (answer = resolve))) } });
      const run = await start(t);
      t.control.abort();
      await expect(run.promise).resolves.toEqual({ outcome: 'stopped', message: STOPPED, steps: 0 });
      answer?.(ASKED);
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
      ['the question about a step rejects', [RISKY], { hooks: { asked: vi.fn(async () => NOT_ASKED), ask: vi.fn(() => Promise.reject(secret())) } }],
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
        await vi.advanceTimersByTimeAsync(20_000);
        await run.promise;
        expect(vi.getTimerCount()).toBe(0);
        expect(liveListeners.size).toBe(0);
      }
      const stopped = setup([RISKY], { hooks: { asked: vi.fn(() => new Promise<string>(() => undefined)) } });
      const run = await start(stopped);
      stopped.control.abort();
      await run.promise;
      expect(vi.getTimerCount()).toBe(0);
      expect(liveListeners.size).toBe(0);
    });
  });
});
