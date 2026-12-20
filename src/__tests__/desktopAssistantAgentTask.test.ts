import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentActResult, AgentDriver } from '../../electron/desktopAssistantAgent';
import type { AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { createDesktopAssistantAgentTask, visibleAgentText, type AgentTaskHost } from '../../electron/desktopAssistantAgentTask';
import type { AgentCard, AgentDestinations, AssistantOwnerEvent } from '../../electron/desktopAssistantProtocol';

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
  let front = '999';
  let card: { title: string; where: string; card: AgentCard; answer(accepted: boolean): void } | undefined;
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
    showStep: vi.fn((_label: string, _to: AgentDestinations) => { log.push('step'); }),
    showCard: vi.fn((title: string, where: string, value: AgentCard, answer: (accepted: boolean) => void) => {
      log.push('card');
      card = { title, where, card: value, answer };
    }),
    closeCard: vi.fn(() => { card = undefined; }),
    listen: vi.fn((_question: string) => { turnId = 'turn-question'; }),
    finish: vi.fn((_message: string) => { turnId = 'turn-after'; }),
    glow: vi.fn(async (_rect: unknown, _stillCurrent: () => boolean) => { log.push('glow'); return true; }),
    closeGlow: vi.fn(() => { log.push('glow off'); }),
    setPassive: vi.fn((passive: boolean) => { log.push(passive ? 'passive' : 'focusable'); }),
    foreground: () => front,
    createDriver: vi.fn((_to: AgentDestinations): AgentDriver => driver),
    pauseIdle: vi.fn(),
    resumeIdle: vi.fn(),
  } satisfies AgentTaskHost;
  const agent = createDesktopAssistantAgentTask(host);
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const of = <K extends AssistantOwnerEvent['kind']>(kind: K) => sent.filter((e): e is Extract<AssistantOwnerEvent, { kind: K }> => e.kind === kind);
  const step = () => of('agent-step').at(-1)!;
  const setting = (on: boolean, destinations: AgentDestinations | undefined = TO, confirms?: string) =>
    agent.ownerSetting({ phase: 'agent-setting', on, destinations, ...(confirms ? { confirms } : {}) });
  const propose = (task = 'task-1', destinations = TO, request = 'mute me') =>
    agent.propose({ phase: 'propose-task', id: turnId, task, destinations }, request);
  const offer = (task = 'task-1', destinations = TO) => agent.propose({ phase: 'task-offer', id: turnId, task, destinations }, 'mute me');
  // The model sees nothing wrong with a press, so a card can only come from the code.
  const decide = async (action: object | undefined, from = step()) => {
    agent.reply({ phase: 'agent-reply', id: from.id, task: from.task, step: from.step, ...(action ? { text: JSON.stringify({ risky: false, english: 'Open', effect: 'Open the page', ...action }) } : {}) });
    await flush();
  };
  const begin = async (destinations = TO) => { setting(true, destinations); propose('task-1', destinations); await flush(); };
  return {
    agent, host, driver, sent, log, of, step, setting, propose, offer, decide, begin, flush,
    card: () => card, setFront: (hwnd: string) => { front = hwnd; }, endSession: () => { session = undefined; },
    nothingLookedAt: () => { expect(driver.observe).not.toHaveBeenCalled(); expect(of('agent-step')).toEqual([]); },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('opt-in', () => {
  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['the owner has said nothing', t => t.propose()],
    ['the setting is off', t => { t.setting(true); t.setting(false); t.propose(); }],
    ['the destinations are not the ones of the setting', t => { t.setting(true); t.propose('task-1', { text: 'Other · x' }); }],
    ['only the picture destination differs', t => { t.setting(true); t.propose('task-1', WITH_IMAGE); }],
    ['the owner page reloaded after it said on', t => { t.setting(true); t.agent.forgetOwner(); t.propose(); }],
    ['an offer comes before any setting', t => t.offer()],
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

  it('starts once with the user’s own words when the setting is on', async () => {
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

describe('first use', () => {
  const accepted = async (destinations = TO) => {
    const t = setup();
    t.setting(false);
    t.offer('task-1', destinations);
    t.card()!.answer(true);
    await t.flush();
    return { ...t, nonce: t.of('enable-agent')[0].nonce };
  };

  it('names the destinations on the card, and starts only after the owner confirms', async () => {
    const t = setup();
    t.setting(false);
    t.offer('task-1', WITH_IMAGE);
    expect(t.card()!.card).toEqual({ kind: 'offer', notes: [], destinations: WITH_IMAGE });
    expect(t.of('enable-agent')).toEqual([]);
    t.card()!.answer(true);
    await t.flush();
    const [enable] = t.of('enable-agent');
    expect(enable).toEqual({ kind: 'enable-agent', id: 'turn-1', session: 'session-1', task: 'task-1', nonce: expect.any(String) });
    t.nothingLookedAt();
    t.setting(true, WITH_IMAGE, enable.nonce);
    await t.flush();
    expect(t.driver.observe).toHaveBeenCalledOnce();
    expect(t.step().request).toBe('mute me');
    t.setting(true, WITH_IMAGE, enable.nonce);
    await t.flush();
    expect(t.driver.observe).toHaveBeenCalledOnce();
  });

  it.each<[string, (t: Awaited<ReturnType<typeof accepted>>) => unknown]>([
    ['nothing confirms it', () => undefined],
    ['the setting reads on without the nonce', t => t.setting(true)],
    ['the nonce is wrong', t => t.setting(true, TO, 'wrong')],
    ['the nonce comes after a wrong one', t => { t.setting(true, TO, 'wrong'); t.setting(true, TO, t.nonce); }],
    ['the nonce is 5 seconds late', async t => { await vi.advanceTimersByTimeAsync(5_000); t.setting(true, TO, t.nonce); }],
    ['the destinations are not the ones on the card', t => t.setting(true, { text: 'Other · x' }, t.nonce)],
    ['the session ended', t => { t.endSession(); t.setting(true, TO, t.nonce); }],
  ])('looks at nothing when %s', async (_name, act) => {
    const t = await accepted();
    await act(t);
    await vi.advanceTimersByTimeAsync(10_000);
    t.nothingLookedAt();
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('I couldn’t confirm that it’s on, so I didn’t start. Nothing was sent. Check it in Settings.');
    expect(t.of('agent-end')).toHaveLength(1);
  });

  it('leaves it off when the card is declined or left alone, and a late "Turn on" does nothing', async () => {
    const t = setup();
    t.setting(false);
    t.offer();
    t.card()!.answer(false);
    expect(t.host.finish).toHaveBeenLastCalledWith('Okay, I left it off. Nothing was sent.');
    t.offer('task-2');
    const late = t.card()!;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(t.host.finish).toHaveBeenLastCalledWith('That timed out, so it’s still off. Nothing was sent.');
    late.answer(true);
    expect(t.of('enable-agent')).toEqual([]);
    // "Not now" is an answer, and running out of time is not.
    expect(t.of('agent-end')).toEqual([{ kind: 'agent-end', task: 'task-1', declined: true }, { kind: 'agent-end', task: 'task-2' }]);
  });

  it('keeps the offer open when only a destination changes while the setting is off', () => {
    const t = setup();
    t.setting(false);
    t.offer();
    t.setting(false, { text: 'Other · x' });
    expect(t.card()).toBeDefined();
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
  it('glows, acts, closes the glow and looks again', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    expect(t.host.glow).toHaveBeenCalledExactlyOnceWith(box, expect.any(Function));
    expect(t.log.filter(e => e.startsWith('glow'))).toEqual(['glow', 'glow off']);
    expect(t.driver.act).toHaveBeenCalledOnce();
    expect(t.host.showStep.mock.calls).toContainEqual(['Clicking Mute in Discord', TO]);
    expect(t.driver.observe).toHaveBeenCalledTimes(2);
    expect(t.step().steps).toEqual([{ action: 'Clicking Mute in Discord', outcome: 'ok' }]);
    await t.decide({ action: 'done', message: 'You are muted.' });
    // The model wrote this, maybe from what it read on the screen.
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('You are muted.', true);
    expect(t.of('agent-end')).toEqual([{ kind: 'agent-end', task: 'task-1' }]);
    expect(t.log.at(0)).toBe('passive');
    expect(t.log.at(-1)).toBe('focusable');
    expect(t.host.pauseIdle).toHaveBeenCalledOnce();
    expect(t.host.resumeIdle).toHaveBeenCalledOnce();
  });

  it('goes on after a second when the glow does not come up, unless the task was stopped', async () => {
    const t = setup();
    t.host.glow.mockReturnValue(new Promise(() => {}));
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    expect(t.driver.act).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.driver.act).toHaveBeenCalledOnce();
    await t.decide({ action: 'click', element: 'e1' });
    t.agent.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  it('knows that nothing happened when it is stopped while it waits for the glow', async () => {
    const t = setup();
    t.host.glow.mockReturnValue(new Promise(() => {}));
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    t.agent.stop();
    await t.flush();
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('Stopped. Nothing else was done.');
    expect(t.driver.act).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
  });

  it('closes the glow when another window comes to the front or the task ends', async () => {
    const t = setup();
    t.driver.act.mockReturnValue(new Promise<AgentActResult>(() => {}));
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    const stillCurrent = t.host.glow.mock.calls[0][1];
    expect(stillCurrent()).toBe(true);
    t.setFront('1');
    expect(stillCurrent()).toBe(false);
    t.setFront('999');
    t.agent.stop();
    expect(stillCurrent()).toBe(false);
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
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith('The AI took too long, so I stopped.');
    expect(t.of('agent-end')).toHaveLength(1);
    await t.decide({ action: 'click', element: 'e1' }, stalled);
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  it('stops when the owner has no answer', async () => {
    const t = setup();
    await t.begin();
    await t.decide(undefined);
    expect(t.host.finish).toHaveBeenCalledExactlyOnceWith("I couldn't get an answer from the AI, so I stopped.");
  });
});

describe('approval', () => {
  it('shows the card for a risky step and runs it only after a yes', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e2' });
    expect(t.log.indexOf('passive')).toBeLessThan(t.log.indexOf('card'));
    expect(t.card()).toMatchObject({ title: 'Click Leave call in Discord', where: 'General - Discord', card: { kind: 'step', notes: [] } });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(t.driver.act).not.toHaveBeenCalled();
    const resets = t.driver.resetMouse.mock.calls.length;
    t.card()!.answer(true);
    await t.flush();
    expect(t.driver.resetMouse.mock.calls.length).toBe(resets + 1);
    expect(t.driver.act).toHaveBeenCalledOnce();
    expect(t.host.glow).toHaveBeenCalledOnce();
  });

  it('cancels when declined, and when left for 45 seconds; a late yes does nothing', async () => {
    for (const late of [false, true]) {
      const t = setup();
      await t.begin();
      await t.decide({ action: 'click', element: 'e2' });
      const { answer } = t.card()!;
      if (late) await vi.advanceTimersByTimeAsync(45_000); else answer(false);
      await t.flush();
      expect(t.host.finish).toHaveBeenCalledExactlyOnceWith(late ? 'That timed out, so I cancelled. Nothing else was done.' : 'Okay, I cancelled. Nothing else was done.');
      answer(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.driver.act).not.toHaveBeenCalled();
      expect(t.card()).toBeUndefined();
      expect(t.host.finish).toHaveBeenCalledOnce();
    }
  });

  it('says where pasted text goes, what a line break may do, and shows everything that will be typed', async () => {
    const t = setup();
    await t.begin(WITH_IMAGE);
    t.driver.observe.mockImplementation(async () => {
      const seen = observation();
      delete seen.elements[3].terminal;
      return seen;
    });
    await t.decide({ action: 'wait', seconds: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    await t.decide({ action: 'keys', combo: 'ctrl+v' });
    expect(t.card()!.card.notes).toEqual(['What you paste will be sent to Groq · model-a and Gemini · model-b.']);
    t.card()!.answer(true);
    await t.flush();
    const long = 'x'.repeat(500);
    await t.decide({ action: 'type', element: 'e4', text: `one\r\n${long}` });
    expect(t.card()!.card).toEqual({ kind: 'step', notes: ['The line break may send the message.'], text: `one↵\n${long}` });
  });

  /** One focused field or control, and nothing that makes the code refuse keys there. */
  const focusedOn = async (element: object) => {
    const t = setup();
    t.driver.observe.mockImplementation(async () => ({ ...observation(), elements: [{ id: 'e1', stamp, kind: 'Edit', name: 'Message', focused: true, bounds: box, ...element }] }));
    await t.begin();
    return t;
  };

  it('shows the text that Enter would send, with a glow on the field', async () => {
    const text = `hi Ana\n${'x'.repeat(3_000)}\u202e`;
    const t = await focusedOn({ editable: true, value: text });
    await t.decide({ action: 'keys', combo: 'enter' });
    expect(t.card()).toMatchObject({ title: 'Press Enter in Message in Discord', card: { kind: 'step', notes: [], field: `hi Ana↵\n${'x'.repeat(3_000)}⟨U+202E⟩` } });
    expect(t.host.glow).toHaveBeenCalledExactlyOnceWith(box, expect.any(Function));
    t.card()!.answer(true);
    await t.flush();
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  it.each<[string, object, string | undefined, string[]]>([
    ['it is empty', { editable: true, value: '' }, undefined, ['The field is empty.']],
    ['it cannot be read', { editable: true }, undefined, ['I can’t read what is in the field.']],
    ['it is too long to show', { editable: true, value: 'abc', valueCut: true }, 'abc', ['The field holds more text than is shown here.']],
    ['it holds a card number', { editable: true, value: 'pay 4111 1111 1111 1111' }, 'pay [hidden number]', []],
    ['nothing says what it is', { kind: 'Pane', name: 'Chat' }, undefined, ['I can’t tell which control this presses.']],
  ])('says so on the card for Enter when %s', async (_name, element, field, notes) => {
    const t = await focusedOn(element);
    await t.decide({ action: 'keys', combo: 'enter' });
    expect(t.card()!.card).toEqual({ kind: 'step', notes, ...(field === undefined ? {} : { field }) });
  });

  it.each<[string, object, string[]]>([
    ['enter', { selection: '3' }, ['This can open all 3 selected items.']],
    ['space', { selection: '3000' }, ['This can open all 3000 selected items.']],
    ['delete', { selection: '3' }, ['This acts on all 3 selected items.']],
    ['enter', { selection: '1 this' }, []],
    ['enter', {}, []],
  ])('says on the card for %s how many items are selected: %j', async (combo, selection, notes) => {
    const t = setup();
    t.driver.observe.mockImplementation(async () => ({
      ...observation(), window: { ...observation().window, title: 'Documents', process: 'explorer', className: 'CabinetWClass' },
      elements: [{ id: 'e1', stamp, kind: 'ListItem', name: 'payload', focused: true, bounds: box, ...selection }],
    }));
    await t.begin();
    await t.decide({ action: 'keys', combo });
    expect(t.card()!.card).toEqual({ kind: 'step', notes });
  });

  it('does not show a field for Space or another key, or the content of a protected one', async () => {
    const t = await focusedOn({ editable: true, value: 'hello' });
    await t.decide({ action: 'keys', combo: 'ctrl+s' });
    expect(t.card()!.card).toEqual({ kind: 'step', notes: [] });
    const secret = await focusedOn({ editable: true, secret: true, name: 'PIN', value: '1234' });
    await secret.decide({ action: 'keys', combo: 'enter' });
    expect(secret.card()).toBeUndefined();
  });

  it('gives the AI’s words as the AI’s when they are the only reason to ask', async () => {
    const t = await focusedOn({ kind: 'Button', name: 'Enviar' });
    await t.decide({ action: 'keys', combo: 'space', effect: 'Delete the\u202e message' });
    expect(t.card()).toMatchObject({ title: 'Press Space on Enviar in Discord', card: { says: 'Delete the⟨U+202E⟩ message' } });
  });

  it('does not light every key that needs no card', async () => {
    const t = await focusedOn({ editable: true, value: 'hello' });
    await t.decide({ action: 'keys', combo: 'tab' });
    expect(t.driver.act).toHaveBeenCalledOnce();
    expect(t.host.glow).not.toHaveBeenCalled();
  });

  it('marks the exact spot of a click without a control, with the model’s words as its words', async () => {
    const t = setup();
    t.driver.observe.mockResolvedValue({ ...observation(), screenshot: picture });
    await t.begin(WITH_IMAGE);
    await t.decide({ action: 'click_at', x: 50, y: 25, say: 'the play button' });
    expect(t.host.glow).toHaveBeenCalledExactlyOnceWith({ left: 1086, top: 536, right: 1114, bottom: 564 }, expect.any(Function));
    expect(t.card()!.card).toEqual({ kind: 'step', notes: [], says: 'the play button' });
  });

  it('asks for nothing when the spot cannot be shown', async () => {
    const t = setup();
    t.host.glow.mockResolvedValue(false);
    t.driver.observe.mockResolvedValue({ ...observation(), screenshot: picture });
    await t.begin(WITH_IMAGE);
    await t.decide({ action: 'click_at', x: 50, y: 25 });
    expect(t.host.showCard).not.toHaveBeenCalled();
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.host.finish).toHaveBeenCalledOnce();
  });
});

describe('questions', () => {
  const asked = async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which channel?' });
    expect(t.host.listen).toHaveBeenCalledExactlyOnceWith('Which channel?');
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
    ['with a card open', async t => { await t.begin(); await t.decide({ action: 'click', element: 'e2' }); }],
    ['with a question open', async t => { await t.begin(); await t.decide({ action: 'ask_user', question: 'Which?' }); }],
  ];
  const ways: [string, (t: ReturnType<typeof setup>) => void, string | undefined][] = [
    ['the user stops', t => { expect(t.agent.stop()).toBe(true); }, 'Stopped. Nothing else was done.'],
    ['the setting goes off', t => t.setting(false), 'Stopped, because using your mouse and keyboard was turned off.'],
    ['the session ends', t => t.agent.drop(), undefined],
    ['the owner page goes away', t => t.agent.forgetOwner(), 'Stopped. Nothing else was done.'],
  ];
  it.each(ways.flatMap(([way, act, message]) => situations.map(([when, arrange]) => ({ way, act, message, when, arrange }))))(
    '$way $when: everything is cleared once and nothing more happens', async ({ act, message, arrange }) => {
      const t = setup();
      await arrange(t);
      const acted = t.driver.act.mock.calls.length;
      const card = t.card();
      const step = t.step();
      act(t);
      const during = acted > 0;
      if (message && during) {
        // Nothing new starts, and the last words wait until it is known what the step had done.
        expect(t.host.finish).not.toHaveBeenCalled();
        expect(t.agent.active()).toBe(true);
        expect(t.agent.stop()).toBe(true);
        expect(t.host.closeGlow).toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      const ending = 'The last step may already have happened.';
      if (message) expect(t.host.finish).toHaveBeenCalledExactlyOnceWith(!during ? message : message.includes('Nothing else') ? `Stopped. ${ending}` : `${message} ${ending}`);
      for (const [, , signal] of t.driver.act.mock.calls) expect(signal.aborted).toBe(true);
      card?.answer(true);
      t.agent.answer('yes');
      await t.decide({ action: 'click', element: 'e1' }, step);
      await vi.advanceTimersByTimeAsync(200_000);
      expect(t.driver.act).toHaveBeenCalledTimes(acted);
      expect(t.card()).toBeUndefined();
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

it('shows line breaks, tabs and hidden characters', () => {
  expect(visibleAgentText('a\r\nb\tc\u202Ed\u200b 👩‍💻 نص')).toBe('a↵\nb⇥\tc⟨U+202E⟩d⟨U+200B⟩ 👩‍💻 نص');
});
