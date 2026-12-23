import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentActResult, AgentDriver } from '../../electron/desktopAssistantAgent';
import type { AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { answerView, createDesktopAssistantAgentTask, isAgentStopWord, isClearWord, isSpokenNo, isSpokenYes, type AgentTaskHost, type AgentView, sameView } from '../../electron/desktopAssistantAgentTask';
import type { AgentDestinations, AssistantOwnerEvent } from '../../electron/desktopAssistantProtocol';

const TO: AgentDestinations = { text: 'Groq · model-a' };
const WITH_IMAGE: AgentDestinations = { text: 'Groq · model-a', image: 'Gemini · model-b' };
const stamp = `1,2,3|0,0,10,10|${'a'.repeat(64)}`;
const box = { left: 100, top: 100, right: 180, bottom: 130 };
const observation = (): AgentObservation => ({
  window: { hwnd: '999', title: 'General - Discord', process: 'Discord.exe' },
  elements: [
    { id: 'e1', stamp, kind: 'Button', name: 'Mute', bounds: box },
    { id: 'e2', stamp, kind: 'Button', name: 'Leave call', bounds: { ...box, top: 200, bottom: 230 } },
    { id: 'e3', stamp, kind: 'Edit', name: 'Password', value: 'hunter2', secret: true, editable: true, bounds: box },
    { id: 'e4', stamp, kind: 'Edit', name: 'Message', value: 'hi', focused: true, editable: true, multiline: true, terminal: true, bounds: box },
  ],
  windows: [{ id: 'w1', hwnd: '777', app: 'Notepad' }],
});
const picture = { pngDataUrl: 'data:image/png;base64,AAAA', width: 100, height: 50, window: { left: 1000, top: 500, right: 1200, bottom: 600 } };

function setup() {
  const sent: AssistantOwnerEvent[] = [];
  const log: string[] = [];
  let turnId = 'turn-1';
  let session: string | undefined = 'session-1';
  const driver = {
    observe: vi.fn<AgentDriver['observe']>(async () => observation()),
    act: vi.fn<AgentDriver['act']>(async () => ({ ok: true })),
    userMovedMouse: vi.fn(() => false),
    resetMouse: vi.fn(),
    warmUp: vi.fn(async () => undefined),
  };
  const host = {
    send: vi.fn((event: AssistantOwnerEvent) => { sent.push(event); }),
    turn: () => (session ? { id: turnId, session } : undefined),
    showStep: vi.fn((_label: string, _to: AgentDestinations, _about?: { goal: string; wanted?: true }) => { log.push('step'); }),
    listen: vi.fn((_question: string, _view: AgentView, _goal: string) => { turnId = 'turn-question'; }),
    finish: vi.fn((_message: string, _fromScreen?: true, _view?: AgentView) => { turnId = 'turn-after'; }),
    tell: vi.fn((_answer: string, _question: string, _view: AgentView) => {}),
    clears: vi.fn((_words: string) => false),
    closeView: vi.fn(() => { log.push('view off'); }),
    setPassive: vi.fn((passive: boolean) => { log.push(passive ? 'passive' : 'focusable'); }),
    showPointer: vi.fn((_own: boolean) => {}),
    createDriver: vi.fn((_to: AgentDestinations): AgentDriver => driver),
    front: vi.fn(() => '999'),
    differences: vi.fn((): { x: number; y: number }[] => []),
    handBack: vi.fn(),
    pauseIdle: vi.fn(),
    resumeIdle: vi.fn(),
  } satisfies AgentTaskHost;
  const agent = createDesktopAssistantAgentTask(host);
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const of = <K extends AssistantOwnerEvent['kind']>(kind: K) => sent.filter((e): e is Extract<AssistantOwnerEvent, { kind: K }> => e.kind === kind);
  const step = () => of('agent-step').at(-1)!;
  const setting = (on: boolean, destinations: AgentDestinations | undefined = TO) => agent.ownerSetting({ phase: 'agent-setting', on, destinations });
  const propose = (task = 'task-1', destinations = TO, request = 'mute me') =>
    agent.propose({ phase: 'propose-task', id: turnId, task, destinations }, request);
  // The model sees nothing wrong with a press, so a card can only come from the code.
  const decide = async (action: object | undefined, from = step()) => {
    agent.reply({ phase: 'agent-reply', id: from.id, task: from.task, step: from.step, ...(action ? { text: JSON.stringify({ risky: false, english: 'Open', effect: 'Open the page', ...action }) } : {}) });
    await flush();
  };
  const check = () => of('agent-check').at(-1)!;
  const verdict = async (value: object) => {
    const { id, task, step: asked } = check();
    agent.reply({ phase: 'agent-reply', id, task, step: asked, text: JSON.stringify(value) });
    await flush();
  };
  const hear = async (text: string, task = 'task-1') => { agent.heard({ phase: 'task-heard', id: turnId, task, text }); await flush(); };
  /** The AI says what the newest words are, or those of `event`. */
  const sort = async (kind: 'question' | 'change' | 'other', event = of('agent-aside').at(-1)!) => { agent.sorted({ phase: 'aside-sorted', aside: event.aside, sort: kind }); await flush(); };
  const answer = async (text: string, event = of('agent-aside').at(-1)!, about?: string) => { agent.answered({ phase: 'aside-answered', aside: event.aside, text, ...(about ? { about } : {}) }); await flush(); };
  const begin = async (destinations = TO) => { setting(true, destinations); propose('task-1', destinations); await flush(); };
  return {
    agent, host, driver, sent, log, of, step, setting, propose, decide, check, verdict, hear, sort, answer, begin, flush,
    endSession: () => { session = undefined; },
    nothingLookedAt: () => { expect(driver.observe).not.toHaveBeenCalled(); expect(of('agent-step')).toEqual([]); },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('what a task needs to start', () => {
  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['the owner has said nothing', t => t.propose()],
    ['the owner page stopped', t => { t.setting(true); t.setting(false); t.propose(); }],
    ['the destinations are not the ones the owner named', t => { t.setting(true); t.propose('task-1', { text: 'Other · x' }); }],
    ['only the picture destination differs', t => { t.setting(true); t.propose('task-1', WITH_IMAGE); }],
    ['the owner page reloaded after it said on', t => { t.setting(true); t.agent.forgetOwner(); t.propose(); }],
  ])('looks at nothing when %s', async (_name, act) => {
    const t = setup();
    act(t);
    await vi.advanceTimersByTimeAsync(60_000);
    t.nothingLookedAt();
    expect(t.host.createDriver).not.toHaveBeenCalled();
    expect(t.host.finish).toHaveBeenCalledOnce();
    expect(t.of('agent-end')).toHaveLength(1);
    expect(t.agent.active()).toBe(false);
  });

  it('starts once with the user’s own words', async () => {
    const t = setup();
    await t.begin();
    expect(t.driver.observe).toHaveBeenCalledOnce();
    expect(t.step()).toMatchObject({ id: 'turn-1', session: 'session-1', task: 'task-1', request: 'mute me', steps: [] });
    t.propose('task-2');
    await t.flush();
    expect(t.driver.observe).toHaveBeenCalledOnce();
    expect(t.host.finish).not.toHaveBeenCalled();
  });
});

describe('what leaves the main process', () => {
  it('sends the model’s view of the window and nothing else', async () => {
    const t = setup();
    await t.begin();
    // The random step id can contain any digits, such as the 777 looked for here.
    const sent = JSON.stringify({ ...t.step(), step: '' });
    for (const secret of [stamp, 'a'.repeat(64), 'bounds', 'hwnd', '999', '777', 'hunter2', 'terminal', 'pngDataUrl']) expect(sent).not.toContain(secret);
    expect(Object.keys(t.step()).sort()).toEqual(['id', 'kind', 'observation', 'request', 'session', 'step', 'steps', 'task']);
  });

  it('sends a picture only when the task has a destination for pictures', async () => {
    for (const [to, expected] of [[WITH_IMAGE, picture.pngDataUrl], [TO, undefined]] as const) {
      const t = setup();
      t.driver.observe.mockResolvedValue({ ...observation(), screenshot: picture });
      await t.begin(to);
      expect(t.step().pngDataUrl).toBe(expected);
      expect(JSON.stringify(t.step().observation)).not.toContain('base64');
    }
  });
});

describe('steps and replies', () => {
  it('has everything that the driver can do, not only what was named here', async () => {
    const t = setup();
    const reveal = vi.fn(async (): Promise<AgentActResult> => ({ ok: true }));
    const nothingAt = vi.fn(() => false);
    t.host.createDriver.mockReturnValue({ ...t.driver, reveal, nothingAt });
    const seen = observation();
    t.driver.observe.mockImplementation(async () => ({ ...seen, elements: seen.elements.map((e) => (e.id === 'e1' && !reveal.mock.calls.length ? { ...e, offscreen: true as const } : e)) }));
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(nothingAt).toHaveBeenCalled();
    expect(t.driver.act).toHaveBeenCalledTimes(1);
  });

  it('acts without drawing anything, and looks again', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    expect(t.host.listen).not.toHaveBeenCalled();
    expect(t.driver.act).toHaveBeenCalledOnce();
    expect(t.host.showStep.mock.calls).toContainEqual(['Clicking Mute in Discord', TO, { goal: 'mute me' }]);
    expect(t.driver.observe).toHaveBeenCalledTimes(2);
    expect(t.step().steps).toEqual([{ action: 'Clicking Mute in Discord', outcome: expect.stringMatching(/^ok/) }]);
    await t.decide({ action: 'done', message: 'You are muted.' });
    // The model wrote this, maybe from what it read on the screen.
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('You are muted.', true, { hwnd: '999', notes: [{ text: 'You are muted.' }], marks: [] });
    expect(t.of('agent-end')).toEqual([{ kind: 'agent-end', task: 'task-1' }]);
    expect(t.log.at(0)).toBe('passive');
    expect(t.log.at(-1)).toBe('focusable');
    expect(t.host.pauseIdle).toHaveBeenCalledOnce();
    expect(t.host.resumeIdle).toHaveBeenCalledOnce();
  });

  it('ignores replies for another step or task, also after a new task started', async () => {
    const t = setup();
    await t.begin();
    const first = t.step();
    const click = { action: 'click', element: 'e1' };
    await t.decide(click, { ...first, step: 'other' });
    await t.decide(click, { ...first, task: 'other' });
    expect(t.driver.act).not.toHaveBeenCalled();
    t.agent.stop();
    t.propose('task-2');
    await t.flush();
    await t.decide(click, first);
    await t.decide(click, { ...t.step(), task: 'task-1' });
    expect(t.driver.act).not.toHaveBeenCalled();
    await t.decide(click);
    await t.decide(click, { ...t.step(), step: t.of('agent-step').at(-2)!.step });
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  it('is still working at 46 seconds, and ends a decision that stalls for 40', async () => {
    const t = setup();
    await t.begin();
    await vi.advanceTimersByTimeAsync(30_000);
    await t.decide({ action: 'click', element: 'e1' });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(t.host.finish).not.toHaveBeenCalled();
    const stalled = t.step();
    await vi.advanceTimersByTimeAsync(24_000);
    // Another two tries, as long as these.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('The AI took too long, so I stopped.');
    expect(t.of('agent-end')).toHaveLength(1);
    await t.decide({ action: 'click', element: 'e1' }, stalled);
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  it('stops when the owner has no answer', async () => {
    const t = setup();
    await t.begin();
    for (const _ of [1, 2, 3]) {
      await t.decide(undefined);
      await vi.advanceTimersByTimeAsync(2_500);
    }
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith("I couldn't get an answer from the AI, so I stopped.");
  });
});

describe('a step that matters', () => {
  const NO = { verdict: 'not_asked', words: '' };

  it('runs at once when the user asked for it', async () => {
    const t = setup();
    t.setting(true);
    t.propose('task-1', TO, 'leave the call');
    await t.flush();
    await t.decide({ action: 'click', element: 'e2' });
    expect(t.check()).toMatchObject({ id: 'turn-1', session: 'session-1', task: 'task-1', question: { said: ['leave the call'], step: { does: 'click the button', control: 'Leave call' }, allowed: [] } });
    expect(t.driver.act).not.toHaveBeenCalled();
    await t.verdict({ verdict: 'asked', words: 'leave the call' });
    expect(t.driver.act).toHaveBeenCalledOnce();
    expect(t.host.listen).not.toHaveBeenCalled();
  });

  it('is asked about in words, next to a frame around it, when the user did not', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e2' });
    await t.verdict(NO);
    const at = { ...box, top: 200, bottom: 230 };
    expect(t.host.listen).toHaveBeenCalledExactlyOnceWith('Shall I click Leave call in Discord?',
      { hwnd: '999', notes: [{ text: 'Shall I click Leave call in Discord?', near: at }], marks: [{ box: at }] }, 'mute me');
    t.agent.answer('yes please');
    await t.flush();
    expect(t.host.closeView).toHaveBeenCalled();
    expect(t.driver.act).not.toHaveBeenCalled();
    await t.verdict({ verdict: 'asked', words: 'yes please' });
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  it('marks the exact spot of a click without a control', async () => {
    const t = setup();
    t.driver.observe.mockResolvedValue({ ...observation(), screenshot: picture });
    await t.begin(WITH_IMAGE);
    await t.decide({ action: 'click_at', x: 50, y: 25, risky: true });
    await t.verdict(NO);
    expect(t.host.listen.mock.calls[0][1].marks).toEqual([{ box: { left: 1086, top: 536, right: 1114, bottom: 564 } }]);
  });
});

describe('listening while it works', () => {
  it('answers a question while the work goes on, and disturbs no step for it', async () => {
    const t = setup();
    await t.begin();
    await t.hear('what are you doing?');
    expect(t.of('agent-aside')).toMatchObject([{ task: 'task-1', words: 'what are you doing?', request: 'mute me', steps: [] }]);
    await t.sort('question');
    await t.answer('I’m muting you in Discord.');
    expect(t.host.tell).toHaveBeenCalledExactlyOnceWith('I’m muting you in Discord.', 'what are you doing?', expect.objectContaining({ hwnd: '999', marks: [] }));
    expect(t.of('agent-step')).toHaveLength(1);
    expect(t.host.finish).not.toHaveBeenCalled();
    await t.decide({ action: 'click', element: 'e1' });
    expect(t.driver.act).toHaveBeenCalledOnce();
    // It is no order, but the AI knows that it was asked.
    expect(t.step().heard).toBeUndefined();
    expect(t.step().asked).toEqual(['what are you doing? (you have answered this: I’m muting you in Discord.)']);
  });

  it('answers during a press that takes long', async () => {
    const t = setup();
    let pressed: (result: { ok: true }) => void = () => {};
    t.driver.act.mockImplementationOnce(() => new Promise(resolve => { pressed = resolve; }));
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    await t.hear('are you still there?');
    await t.sort('question');
    await t.answer('Yes.');
    expect(t.host.tell).toHaveBeenCalledOnce();
    pressed({ ok: true });
    await t.flush();
    expect(t.of('agent-step')).toHaveLength(2);
  });

  it('holds back a step that is decided while the words are unclear, and thinks again when they correct it', async () => {
    const t = setup();
    await t.begin();
    const first = t.step();
    await t.hear('no, not that one');
    await t.decide({ action: 'click', element: 'e1' }, first);
    expect(t.driver.act).not.toHaveBeenCalled();
    await t.sort('change');
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.step()).toMatchObject({ step: first.step, heard: ['no, not that one'] });
    // After a question instead, the step that was held goes ahead.
    const u = setup();
    await u.begin();
    await u.hear('why?');
    await u.decide({ action: 'click', element: 'e1' });
    expect(u.driver.act).not.toHaveBeenCalled();
    await u.sort('question');
    expect(u.driver.act).toHaveBeenCalledOnce();
  });

  it('takes words as being about the work when nobody says what they are', async () => {
    const t = setup();
    await t.begin();
    await t.hear('no, not that one');
    expect(t.of('agent-step')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.step().heard).toEqual(['no, not that one']);
    expect(t.of('agent-step')).toHaveLength(2);
  });

  it('still tells an answer when the work is over, and none after a stop', async () => {
    const t = setup();
    await t.begin();
    await t.hear('what is the weather?');
    await t.sort('question');
    await t.decide({ action: 'done', message: 'You are muted.' });
    expect(t.host.finish).toHaveBeenCalledOnce();
    await t.answer('Sunny.');
    expect(t.host.tell).toHaveBeenCalledOnce();
    const u = setup();
    await u.begin();
    await u.hear('what is the weather?');
    await u.sort('question');
    await u.hear('Stop.');
    await u.answer('Sunny.');
    expect(u.host.tell).not.toHaveBeenCalled();
  });

  it('puts an answer beside what it is about, unless that has moved', async () => {
    const second = { ...box, top: 200, bottom: 230 };
    const t = setup();
    await t.begin();
    await t.hear('which button is it?');
    await t.sort('question');
    await t.answer('This one.', undefined, 'e2');
    expect(t.host.tell.mock.calls[0][2]).toMatchObject({ notes: [{ text: 'This one.', near: second }] });
    await t.hear('which button is it?');
    await t.sort('question');
    const moved = observation();
    moved.elements[1].bounds = { ...second, left: second.left + 200, right: second.right + 200 };
    t.driver.observe.mockResolvedValue(moved);
    await t.decide({ action: 'click', element: 'e1' });
    await t.answer('This one.', undefined, 'e2');
    expect(t.host.tell.mock.calls[1][2].notes).toEqual([{ text: 'This one.' }]);
  });

  it('clears the screen on “clear” without asking an AI', async () => {
    const t = setup();
    t.host.clears.mockReturnValue(true);
    await t.begin();
    await t.hear('clear');
    expect(t.of('agent-aside')).toEqual([]);
    expect(t.agent.active()).toBe(true);
  });

  it('counts words that are still unclear when a risky press is checked', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e2', risky: true });
    await vi.advanceTimersByTimeAsync(7_000);
    await t.hear('don’t leave the call');
    await t.verdict({ verdict: 'asked', words: 'mute me' });
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(JSON.stringify(t.check().question)).toContain('don’t leave the call');
  });

  it('sends new words along at once, and only once for each step', async () => {
    const t = setup();
    await t.begin();
    expect(t.step().heard).toBeUndefined();
    const { step } = t.step();
    await t.hear('and deafen me too');
    await t.sort('change');
    await t.hear('hello');
    await t.sort('change');
    expect(t.of('agent-step')).toHaveLength(2);
    expect(t.step()).toMatchObject({ step, heard: ['and deafen me too'] });
    await t.decide({ action: 'click', element: 'e1' });
    expect(t.step().heard).toEqual(['and deafen me too', 'hello']);
  });

  it('takes words right after the request as part of it, and later ones not as permission', async () => {
    const t = setup();
    await t.begin();
    await vi.advanceTimersByTimeAsync(5_000);
    await t.hear('and leave the call');
    await t.sort('change');
    await vi.advanceTimersByTimeAsync(7_000);
    await t.hear('buy now');
    await t.sort('change');
    await t.decide({ action: 'click', element: 'e2' });
    expect(t.check().question).toMatchObject({ said: ['mute me', 'and leave the call'], heard: ['buy now'] });
  });

  it('stops at once on an order to stop, and not for other words or another task', async () => {
    const t = setup();
    await t.begin();
    await t.hear('stop the music in the other app');
    await t.hear('stop', 'other');
    expect(t.agent.active()).toBe(true);
    await t.hear('Stop.');
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('Stopped. Nothing else was done.');
  });

  it.each(['stop', 'Stop!', 'wait', 'no wait', 'okay stop it', 'hold on', 'توقف', 'استنى', 'dur'])('knows “%s” as an order to stop', text => expect(isAgentStopWord(text)).toBe(true));
  it.each(['stop the video', 'open the bus stop page', 'wait for the page to load', 'yes', ''])('does not take “%s” for one', text => expect(isAgentStopWord(text)).toBe(false));
});

describe('what goes on the screen', () => {
  const second = { ...box, top: 200, bottom: 230 };
  const ask = async (more: object, observe = observation()) => {
    const t = setup();
    t.driver.observe.mockResolvedValue(observe);
    await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which one?', ...more });
    return { t, view: t.host.listen.mock.calls[0][1] };
  };

  it('frames every choice, and a click on one answers with its name', async () => {
    const { t, view } = await ask({ title: 'Two are alike', about: ['e1', 'e2'] });
    expect(view.notes).toEqual([{ title: 'Two are alike', text: 'Which one?', near: { ...box, bottom: 230 } }]);
    expect(view.marks).toEqual([
      { box, pick: { name: 'Mute', choose: expect.any(Function) } }, { box: second, pick: { name: 'Leave call', choose: expect.any(Function) } },
    ]);
    view.marks[1].pick!.choose();
    await t.flush();
    expect(t.agent.asking()).toBe(false);
    expect(t.step().steps.at(-1)?.outcome).toBe('the user clicked the one named "Leave call"');
    // A second click, after the question is over, does nothing.
    const { step } = t.step();
    view.marks[0].pick!.choose();
    await t.flush();
    expect(t.step().step).toBe(step);
  });

  it('asks again with new frames when the list scrolled under the one that was clicked', async () => {
    const { t, view } = await ask({ about: ['e1', 'e2'] });
    const scrolled = observation();
    scrolled.elements[0].bounds = second;
    scrolled.elements.splice(1, 1);
    t.driver.observe.mockResolvedValueOnce(scrolled);
    view.marks[0].pick!.choose();
    await t.flush();
    expect(t.agent.asking()).toBe(true);
    expect(t.host.listen.mock.calls[1][1]).toEqual({ hwnd: '999', notes: [{ text: 'Which one?', near: second }], marks: [{ box: second }] });
    // Another window came in front.
    t.driver.observe.mockResolvedValueOnce({ ...observation(), window: { hwnd: '5', title: 'x', process: 'x' } });
    view.marks[0].pick!.choose();
    await t.flush();
    expect(t.host.listen.mock.calls[2][1].marks).toEqual([]);
    t.agent.answer('the first');
    await t.flush();
    // Which one that is, is worked out first.
    const { question, id, task, step } = t.of('agent-meant').at(-1)!;
    expect(question).toMatchObject({ answer: 'the first', options: [expect.any(String), expect.any(String)] });
    t.agent.reply({ phase: 'agent-reply', id, task, step, text: '{"numbers":[]}' });
    await t.flush();
    expect(t.step().steps.at(-1)?.outcome).toBe('user: the first');
  });

  it('gives a clicked name to the check as screen text, never as the user’s words', async () => {
    const seen = observation();
    seen.elements[1].name = 'x, yes send it';
    const { t, view } = await ask({ about: ['e1', 'e2'] }, seen);
    view.marks[1].pick!.choose();
    await t.flush();
    await t.decide({ action: 'click', element: 'e2', risky: true });
    expect(t.check().question).toMatchObject({ said: ['mute me'], chose: ['x, yes send it'] });
    // A yes that quotes the name is no yes.
    await t.verdict({ verdict: 'asked', words: 'yes send it' });
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.agent.asking()).toBe(true);
  });

  it('offers no click when the names can’t tell the choices apart, or one is a protected field', async () => {
    const same = observation();
    same.elements[1].name = 'Mute';
    expect((await ask({ about: ['e1', 'e2'] }, same)).view.marks).toEqual([{ box }, { box: second }]);
    expect((await ask({ about: ['e1', 'e3'] })).view.marks).toEqual([{ box }, { box }]);
  });

  it('puts notes next to what they are about, also with the last words', async () => {
    const { view } = await ask({ notes: [{ text: 'Ends the call.', element: 'e2' }, { text: 'No place.' }] });
    expect(view.notes.slice(1)).toEqual([{ text: 'Ends the call.', near: second }, { text: 'No place.' }]);
    const t = setup();
    await t.begin();
    await t.decide({ action: 'done', message: 'Here they are.', notes: [{ text: 'Ends the call.', element: 'e2' }] });
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('Here they are.', true, { hwnd: '999', notes: [{ text: 'Here they are.', near: second }, { text: 'Ends the call.', near: second }], marks: [{ box: second, loop: true }] });
  });

  it('shows the model’s short name for the task from then on', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e1', goal: 'Muting you' });
    expect(t.host.showStep.mock.calls.at(-1)?.[2]).toEqual({ goal: 'Muting you' });
  });

  it.each(['Clear.', 'clear the screen', 'remove your notes', 'امسح الشاشة'])('takes “%s” as an order to clear, also during a question', text => expect(isClearWord(text, true)).toBe(true));
  it.each(['clear all', 'clear it', 'hide everything'])('takes “%s” as one only when nothing is asked', text => {
    expect(isClearWord(text)).toBe(true);
    expect(isClearWord(text, true)).toBe(false);
  });
  it.each(['clear my browser history', 'is it clear', 'clear the shopping list', ''])('does not take “%s” for one', text => expect(isClearWord(text)).toBe(false));
});

describe('questions', () => {
  const asked = async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which channel?' });
    expect(t.host.listen).toHaveBeenCalledExactlyOnceWith('Which channel?', { hwnd: '999', notes: [{ text: 'Which channel?' }], marks: [] }, 'mute me');
    expect(t.agent.asking()).toBe(true);
    return t;
  };

  it('cancels at once when what sounded like speech after the minute was nothing', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which channel?' });
    t.agent.speech();
    // Nothing was said after all, with time left: the question is asked again.
    expect(t.agent.heardNothing()).toBe(true);
    t.agent.speech();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(t.agent.asking()).toBe(true);
    expect(t.agent.heardNothing()).toBe(false);
    await t.flush();
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith("I didn't get an answer, so I cancelled. Nothing else was done.");
  });

  it('goes on with the user’s answer', async () => {
    const t = await asked();
    t.agent.answer('general');
    await t.flush();
    expect(t.agent.asking()).toBe(false);
    expect(t.step()).toMatchObject({ id: 'turn-question', request: 'mute me', steps: [{ action: 'asked: Which channel?', outcome: 'user: general' }] });
  });

  it('cancels after 60 seconds without one', async () => {
    const t = await asked();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(t.host.finish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith("I didn't get an answer, so I cancelled. Nothing else was done.");
    t.agent.answer('general');
    await t.flush();
    expect(t.of('agent-step')).toHaveLength(1);
  });
});

describe('stopping', () => {
  const situations: [string, (t: ReturnType<typeof setup>) => Promise<void>][] = [
    ['during a decision', async t => { await t.begin(); }],
    ['during an action', async t => {
      t.driver.act.mockReturnValue(new Promise<AgentActResult>(() => {}));
      await t.begin();
      await t.decide({ action: 'click', element: 'e1' });
    }],
    ['with a check open', async t => { await t.begin(); await t.decide({ action: 'click', element: 'e2' }); }],
    ['with a question open', async t => { await t.begin(); await t.decide({ action: 'ask_user', question: 'Which?' }); }],
  ];
  const ways: [string, (t: ReturnType<typeof setup>) => void, string | undefined][] = [
    ['the user stops', t => { expect(t.agent.stop()).toBe(true); }, 'Stopped. Nothing else was done.'],
    ['the owner page stops', t => t.setting(false), 'Stopped. Nothing else was done.'],
    ['the session ends', t => t.agent.drop(), undefined],
    ['the owner page goes away', t => t.agent.forgetOwner(), 'Stopped. Nothing else was done.'],
  ];
  it.each(ways.flatMap(([way, act, message]) => situations.map(([when, arrange]) => ({ way, act, message, when, arrange }))))(
    '$way $when: everything is cleared once and nothing more happens', async ({ act, message, arrange }) => {
      const t = setup();
      await arrange(t);
      const acted = t.driver.act.mock.calls.length;
      const step = t.step();
      act(t);
      const during = acted > 0;
      if (message && during) {
        // Nothing new starts, and the last words wait until it is known what the step had done.
        expect(t.host.finish).not.toHaveBeenCalled();
        expect(t.agent.active()).toBe(true);
        expect(t.agent.stop()).toBe(true);
        expect(t.host.closeView).toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      const ending = 'The last step may already have happened.';
      if (message) expect(t.host.finish).toHaveBeenCalledExactlyOnceWith(!during ? message : `Stopped. ${ending}`);
      for (const [, , signal] of t.driver.act.mock.calls) expect(signal.aborted).toBe(true);
      t.agent.answer('yes');
      await t.decide({ action: 'click', element: 'e1' }, step);
      await vi.advanceTimersByTimeAsync(200_000);
      expect(t.driver.act).toHaveBeenCalledTimes(acted);
      expect(t.of('agent-end')).toEqual([{ kind: 'agent-end', task: 'task-1' }]);
      expect(t.host.resumeIdle).toHaveBeenCalledOnce();
      expect(t.host.finish).toHaveBeenCalledTimes(message ? 1 : 0);
      expect(t.agent.active()).toBe(false);
      expect(t.agent.stop()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
});

it('remembers half a text when the task is stopped later, and can be waited for', async () => {
  const t = setup();
  t.driver.act.mockResolvedValueOnce({ ok: false, kind: 'stale', reason: 'It changed.', already: 'typed' });
  await t.begin();
  await t.decide({ action: 'click', element: 'e1' });
  let settled = false;
  void t.agent.settled().then(() => { settled = true; });
  await t.flush();
  expect(settled).toBe(false);
  t.agent.stop();
  expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('Stopped. Part of the text was already typed.');
  await t.flush();
  expect(settled).toBe(true);
  await t.agent.settled();
});

it('warms up once, when a session starts with the setting on', () => {
  const t = setup();
  t.agent.sessionStarted();
  t.setting(false);
  t.agent.sessionStarted();
  expect(t.host.createDriver).not.toHaveBeenCalled();
  t.setting(true);
  expect(t.driver.warmUp).not.toHaveBeenCalled();
  t.agent.sessionStarted();
  t.agent.sessionStarted();
  expect(t.driver.warmUp).toHaveBeenCalledOnce();
  expect(t.driver.observe).not.toHaveBeenCalled();
});

it('has its own pointer only while it works with the mouse', async () => {
  const t = setup();
  const shown = () => t.host.showPointer.mock.calls.at(-1)?.[0];
  await t.begin();
  expect(shown()).toBeUndefined();
  await t.decide({ action: 'click', element: 'e1' });
  expect(t.driver.act).toHaveBeenCalledOnce();
  expect(shown()).toBe(true);
  await t.decide({ action: 'ask_user', question: 'Which channel?' });
  expect(shown()).toBe(false);
  t.agent.stop();
  await t.flush();
  expect(shown()).toBe(false);

  const again = setup();
  await again.begin();
  await again.decide({ action: 'click', element: 'e1' });
  again.agent.stop();
  await again.flush();
  expect(again.host.showPointer.mock.calls.at(-1)?.[0]).toBe(false);
});

describe('while the user is still speaking', () => {
  const shot = () => ({ pngDataUrl: 'data:image/png;base64,AAAA', width: 100, height: 100, window: { left: 0, top: 0, right: 100, bottom: 100 } });
  const seen = (more: Partial<AgentObservation> = {}): AgentObservation => ({ ...observation(), screenshot: shot(), ...more });
  /** Speaks, pauses, and says all of it: the looks give `first` and `second`. */
  const spoken = async (first: AgentObservation | undefined, second: AgentObservation | undefined, between?: (t: ReturnType<typeof setup>) => void | Promise<void>) => {
    const t = setup();
    t.setting(true, WITH_IMAGE);
    t.driver.observe.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    t.agent.lookAhead('turn-1');
    t.agent.quiet('turn-1');
    await t.agent.guess('turn-1', 'session-1', 'mute me');
    await t.flush();
    await between?.(t);
    t.propose('task-1', WITH_IMAGE);
    await t.flush();
    return t;
  };

  it('has the first step worked out, and shows and presses nothing', async () => {
    const t = setup();
    t.setting(true, WITH_IMAGE);
    t.driver.observe.mockResolvedValue(seen());
    t.agent.lookAhead('turn-1');
    await t.agent.guess('turn-1', 'session-1', 'mute me');
    expect(t.of('think-ahead')).toEqual([expect.objectContaining({ request: 'mute me', pngDataUrl: shot().pngDataUrl })]);
    expect(t.host.showStep).not.toHaveBeenCalled();
    expect(t.host.showPointer).not.toHaveBeenCalled();
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.agent.active()).toBe(false);
  });

  it('begins with the look from the pause, and says that nothing changed', async () => {
    const t = await spoken(seen(), seen());
    expect(t.driver.observe).toHaveBeenCalledTimes(2);
    expect(t.step().ahead).toEqual({ look: t.of('think-ahead')[0].look, exact: true });
  });

  it.each<[string, AgentObservation, { exact: boolean } | undefined]>([
    ['a switch was turned over', seen({ elements: observation().elements.map(e => ({ ...e, on: true })) }), undefined],
    ['a control is new', seen({ elements: [...observation().elements, { ...observation().elements[0], id: 'e99' }] }), undefined],
    ['only a counter went on', seen({ window: { ...observation().window, title: '(2) General - Discord' } }), undefined],
  ])('does not use it when %s', async (_name, second, expected) => {
    expect((await spoken(seen(), second)).step().ahead).toEqual(expected);
  });

  it('allows only a press when a number in a name or the picture is different', async () => {
    const at = (minute: number) => seen({ elements: observation().elements.map((e, i) => (i ? e : { ...e, name: `Call 0:${minute}` })) });
    expect((await spoken(at(12), at(13))).step().ahead).toMatchObject({ exact: false });
    expect(sameView(seen(), seen(), () => [{ x: 50, y: 50 }])).toEqual({ press: true, exact: false });
  });

  it('looks again when another window is in front, or the look is too old', async () => {
    const other = await spoken(seen(), seen(), t => { t.host.front.mockReturnValue('5'); });
    expect(other.driver.observe).toHaveBeenCalledTimes(3);
    expect(other.step()).not.toHaveProperty('ahead');
    const old = await spoken(seen(), seen(), async () => { await vi.advanceTimersByTimeAsync(3_500); });
    expect(old.driver.observe).toHaveBeenCalledTimes(3);
  });

  it('sends nothing without the setting or a model that sees, for an older turn, or once it was dropped', async () => {
    for (const prepare of [(t: ReturnType<typeof setup>) => t.setting(false), (t: ReturnType<typeof setup>) => t.setting(true)]) {
      const t = setup();
      prepare(t);
      t.agent.lookAhead('turn-1');
      await t.agent.guess('turn-1', 'session-1', 'mute me');
      t.nothingLookedAt();
    }
    const t = setup();
    t.setting(true, WITH_IMAGE);
    t.agent.lookAhead('turn-1');
    await t.agent.guess('turn-0', 'session-1', 'mute me');
    const late = t.agent.guess('turn-1', 'session-1', 'mute me');
    t.agent.drop();
    await late;
    expect(t.of('think-ahead')).toEqual([]);
  });

  it('asks for at most two guesses in one sentence', async () => {
    const t = setup();
    t.setting(true, WITH_IMAGE);
    t.agent.lookAhead('turn-1');
    for (const text of ['a', 'a', 'a b', 'a b c', 'a b c d']) await t.agent.guess('turn-1', 'session-1', text);
    expect(t.of('think-ahead').map(event => event.request)).toEqual(['a', 'a b']);
  });
});

describe('a spoken yes or no', () => {
  it.each(['yes', 'Yes, please.', 'yeah go ahead', 'OK, do it', 'Run it', 'ايوه', 'نعم', 'Ja, bitte', 'sí'])('hears a yes in “%s”', text => expect(isSpokenYes(text)).toBe(true));
  it.each(['', '…', 'please', 'yes but only the first one', "okay wait", "yes no", "don't do it", 'what does it do?', 'no'])('hears no yes in “%s”', text => expect(isSpokenYes(text)).toBe(false));
  it.each(['No.', 'no thanks', "Don't", "no, don't run it", 'لا', 'nein'])('hears a no in “%s”', text => expect(isSpokenNo(text)).toBe(true));
  it.each(['yes', 'no, run the other one', 'not sure'])('hears no plain no in “%s”', text => expect(isSpokenNo(text)).toBe(false));
});

it('marks what an answer is about, and never something that is out of view', () => {
  const seen = observation();
  const marks = (about: string | undefined, message: string, off?: string) => answerView(message, { action: 'done', message, ...(about ? { about } : {}) },
    { ...seen, elements: seen.elements.map((e) => (e.id === off ? { ...e, offscreen: true as const } : e)) }, true).marks.map(({ box }) => box.top);
  expect(marks('e2', 'The Mute button is not it.')).toEqual([200]);
  expect(marks(undefined, 'It is the Mute button.')).toEqual([100]);
  expect(marks('e2', 'The Mute button is not it.', 'e2')).toEqual([]);
  expect(marks(undefined, 'It is the Mute button.', 'e1')).toEqual([]);
});
