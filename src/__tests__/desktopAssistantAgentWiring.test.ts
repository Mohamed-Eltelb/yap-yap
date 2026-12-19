// Agent mode inside the real assistant, with fake windows and a fake driver. The task's own rules are tested in
// desktopAssistantAgentTask.test.ts; this is about what the assistant around it lets through.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDesktopAssistant } from '../../electron/desktopAssistant';
import type { AgentDriver } from '../../electron/desktopAssistantAgent';
import type { AssistantOwnerEvent, AssistantPanelState } from '../../electron/desktopAssistantProtocol';

type Ipc = (event: unknown, ...args: unknown[]) => unknown;
const mocks = vi.hoisted(() => ({ calls: new Map<string, Ipc>(), events: new Map<string, Ipc>() }));
const area = { x: 0, y: 0, width: 1440, height: 900 };
const windows: TestWindow[] = [];
class TestWindow extends EventEmitter {
  visible = false;
  destroyed = false;
  focusable = true;
  focused = false;
  ignoresMouse = false;
  webContents = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), setWindowOpenHandler: vi.fn(), isDestroyed: () => this.destroyed });
  constructor(readonly title: string, readonly options: Record<string, number> = {}) { super(); }
  getBounds() { const { x, y, width, height } = this.options; return { x, y, width, height }; }
  getContentBounds() { return area; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  blur() { this.focused = false; }
  onTaskbar = false;
  // As on Windows, where a window that can be focused also gets a taskbar button.
  setFocusable(on: boolean) { this.focusable = on; this.onTaskbar = on; }
  setSkipTaskbar(skip: boolean) { this.onTaskbar = !skip; }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; this.emit('hide'); }
  destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
  setIgnoreMouseEvents(on: boolean) { this.ignoresMouse = on; }
  getNativeWindowHandle() { return Buffer.alloc(8); }
  async loadFile() {}
}
vi.mock('electron', () => ({
  app: { on: vi.fn(), isPackaged: false, getPath: () => 'C:\\Users\\Example\\AppData\\Roaming' },
  BrowserWindow: function (options: { title: string }) {
    const window = new TestWindow(options.title, options as never);
    windows.push(window);
    return window;
  },
  ipcMain: { handle: (name: string, cb: Ipc) => mocks.calls.set(name, cb), on: (name: string, cb: Ipc) => mocks.events.set(name, cb) },
  screen: {
    on: vi.fn(), getCursorScreenPoint: () => ({ x: 200, y: 200 }), screenToDipPoint: (p: object) => p,
    getDisplayNearestPoint: () => ({ id: 1, bounds: area, workArea: area }), getDisplayMatching: () => ({ id: 1, bounds: area, workArea: area }),
  },
  powerMonitor: { on: vi.fn() }, globalShortcut: {}, shell: {}, clipboard: {}, desktopCapturer: {}, nativeImage: {},
}));
vi.mock('../../electron/win32', () => ({ foregroundWindow: () => '999', cursorPosition: () => ({ x: 0, y: 0 }), releaseMouseButton: vi.fn(), windowFrame: vi.fn() }));
vi.mock('../../electron/windowFocus', () => ({ nativeWindowId: () => '101' }));
vi.mock('../../electron/desktopAssistantGlass', () => ({ clearDesktopAssistantGlass: vi.fn(), setDesktopAssistantGlass: vi.fn() }));

const TO = { text: 'Groq · model-a' };
const bounds = { left: 150, top: 145, right: 210, bottom: 170 };
const frame = (win: TestWindow) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
const flush = () => vi.advanceTimersByTimeAsync(0);
let dispose: (() => void) | undefined;

function setup(setting: 'on' | 'off' | 'unknown' = 'on') {
  const owner = new TestWindow('owner');
  const driver = {
    observe: vi.fn<AgentDriver['observe']>(async () => ({
      window: { hwnd: '999', title: 'General', process: 'Discord.exe' }, windows: [],
      elements: [{ id: 'e1', stamp: 's', kind: 'Button', name: 'Mute', bounds }, { id: 'e2', stamp: 's', kind: 'Button', name: 'Leave call', bounds }],
    })),
    act: vi.fn<AgentDriver['act']>(async () => ({ ok: true })),
    userMovedMouse: () => false, resetMouse: vi.fn(), warmUp: vi.fn(async () => undefined),
  };
  const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn(), agentDriver: driver });
  dispose = controller.close;
  controller.install();
  mocks.events.get('desktop-assistant:owner-ready')!(frame(owner));
  const tell = (msg: object) => mocks.events.get('desktop-assistant:owner-update')!(frame(owner), msg);
  if (setting !== 'unknown') tell({ phase: 'agent-setting', on: setting === 'on', ...(setting === 'on' ? { destinations: TO } : {}) });
  expect(mocks.calls.get('desktop-assistant:start')!(frame(owner))).toBe(true);
  const panel = windows[0];
  mocks.calls.get('desktop-assistant:panel-ready')!(frame(panel));
  const panelStates = () => panel.webContents.send.mock.calls.filter(([name]) => name === 'desktop-assistant:panel-state').map(([, s]) => s as AssistantPanelState);
  const state = () => panelStates().at(-1)!;
  const events = () => owner.webContents.send.mock.calls.filter(([name]) => name === 'desktop-assistant:owner-event').map(([, e]) => e as AssistantOwnerEvent);
  const of = <K extends AssistantOwnerEvent['kind']>(kind: K) => events().filter((e): e is Extract<AssistantOwnerEvent, { kind: K }> => e.kind === kind);
  const turnId = () => of('start').at(-1)!.id;
  const say = (text: string) => {
    const id = turnId();
    for (const phase of ['listening', 'thinking']) tell({ phase, id });
    tell({ phase: 'transcribed', id, text });
    return id;
  };
  const press = (action: string, token?: string) => mocks.events.get('desktop-assistant:control')!(frame(panel), state().id, action, token);
  const decide = async (action: object) => {
    const { id, task, step } = of('agent-step').at(-1)!;
    tell({ phase: 'agent-reply', id, task, step, text: JSON.stringify(action) });
    await flush();
  };
  /** The glow is a window of its own, which reports when it is on the screen. */
  const showGlow = async () => {
    const glow = windows.at(-1)!;
    mocks.calls.get('assistant-markup:ready')!(frame(glow));
    mocks.events.get('assistant-markup:highlight-presented')!(frame(glow));
    await flush();
    return glow;
  };
  const begin = async (text = 'mute me in the call and leave it') => {
    const id = say(text);
    tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO, request: 'not this' });
    await flush();
    return id;
  };
  return { owner, driver, controller, panel, tell, state, panelStates, of, events, turnId, say, press, decide, showGlow, begin };
}

describe.skipIf(process.platform !== 'win32')('agent mode in the assistant', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    windows.length = 0;
  });
  afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); });

  it.each(['on', 'off'] as const)('asks the owner about what one click cannot do when the setting is %s, without dropping the speech', setting => {
    for (const text of ['click Search then type hello', 'click Send']) {
      const t = setup(setting);
      const id = t.say(text);
      expect(t.of('ask')).toEqual([{ kind: 'ask', id, appNotFound: undefined }]);
      expect(t.of('discard-speech')).toEqual([]);
      t.controller.close();
      windows.length = 0;
    }
  });

  it('refuses as before when the owner never spoke of tasks, and for a click at a position', () => {
    for (const [setting, text] of [['unknown', 'click Send'], ['on', 'click at 280, 100'], ['off', 'click at 280, 100']] as const) {
      const t = setup(setting);
      t.say(text);
      expect(t.of('ask')).toEqual([]);
      expect(t.of('discard-speech')).toHaveLength(1);
      expect((t.state() as { message: string }).message).toContain('I click one named button or link at a time');
      t.controller.close();
      windows.length = 0;
    }
  });

  it('starts nothing without the setting, after it went off, or for a page that is gone', async () => {
    for (const before of [
      () => setup('unknown'),
      () => { const t = setup(); t.tell({ phase: 'agent-setting', on: false }); return t; },
    ]) {
      const t = before();
      await t.begin();
      expect(t.driver.observe).not.toHaveBeenCalled();
      t.controller.close();
      windows.length = 0;
    }
    const t = setup();
    t.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    t.tell({ phase: 'agent-setting', on: true, destinations: TO });
    mocks.events.get('desktop-assistant:owner-ready')!(frame(t.owner));
    windows.length = 0;
    mocks.calls.get('desktop-assistant:start')!(frame(t.owner));
    mocks.calls.get('desktop-assistant:panel-ready')!(frame(windows[0]));
    await t.begin();
    expect(t.driver.observe).not.toHaveBeenCalled();
  });

  it('turns on from the card and then runs the same request', async () => {
    const t = setup('off');
    const id = t.say('mute me in the call and leave it');
    t.tell({ phase: 'task-offer', id, task: 'task-1', destinations: TO });
    const card = t.state() as Extract<AssistantPanelState, { phase: 'preview' }>;
    expect(card).toMatchObject({ phase: 'preview', agent: { kind: 'offer' } });
    expect(t.panel.focusable).toBe(false);
    t.press('approve', card.token);
    const [{ nonce }] = t.of('enable-agent');
    await flush();
    expect(t.driver.observe).not.toHaveBeenCalled();
    t.tell({ phase: 'agent-setting', on: true, destinations: TO, confirms: nonce });
    await flush();
    expect(t.driver.observe).toHaveBeenCalledOnce();
    expect(t.of('agent-step')[0].request).toBe('mute me in the call and leave it');
  });

  it('runs the user’s own words, past the 45-second watchdog, and then listens again', async () => {
    const t = setup();
    const id = await t.begin();
    expect(t.of('agent-step')[0]).toMatchObject({ id, request: 'mute me in the call and leave it' });
    expect(t.state()).toMatchObject({ phase: 'thinking', activity: 'acting', destinations: TO });
    await vi.advanceTimersByTimeAsync(30_000);
    await t.decide({ action: 'wait', seconds: 1 });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(t.state()).toMatchObject({ activity: 'acting' });
    await t.decide({ action: 'done', message: 'All **done**.' });
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'All **done**.', plain: true });
    expect(t.of('remember')).toEqual([{ kind: 'remember', session: expect.any(String), question: 'mute me in the call and leave it', answer: 'All **done**.' }]);
    expect(t.of('start')).toHaveLength(2);
    expect(t.panel.focusable).toBe(true);
  });

  it('takes the focus off the panel before it looks', async () => {
    const t = setup();
    t.panel.focused = true;
    const focused: boolean[] = [];
    t.driver.observe.mockImplementation(async () => { focused.push(t.panel.focused); return undefined; });
    await t.begin();
    expect(focused).toEqual([false]);
  });

  it('leaves no taskbar button behind when a task ends', async () => {
    const t = setup();
    await t.begin();
    t.press('stop-task');
    expect(t.panel.focusable).toBe(true);
    expect(t.panel.onTaskbar).toBe(false);
  });

  it('shows the card on a panel that cannot take the focus, and runs the step on a yes', async () => {
    const t = setup();
    await t.begin();
    const focusable: boolean[] = [];
    t.panel.webContents.send.mockImplementation((_name: string, s: AssistantPanelState) => { if (s.phase === 'preview') focusable.push(t.panel.focusable); });
    await t.decide({ action: 'click', element: 'e2' });
    const glow = await t.showGlow();
    expect(glow.ignoresMouse).toBe(true);
    const card = t.state() as Extract<AssistantPanelState, { phase: 'preview' }>;
    expect(card).toMatchObject({ title: 'Click Leave call in Discord', agent: { kind: 'step' } });
    expect(focusable).toEqual([false]);
    // The generic 18-second card limit does not apply, and the glow stays as long as the card.
    await vi.advanceTimersByTimeAsync(44_000);
    expect(glow.destroyed).toBe(false);
    expect(t.driver.act).not.toHaveBeenCalled();
    t.press('approve', 'wrong');
    t.press('approve', card.token);
    t.press('approve', card.token);
    await flush();
    expect(t.driver.act).toHaveBeenCalledOnce();
    expect(glow.destroyed).toBe(true);
  });

  it('cancels a card left for 45 seconds without starting a second turn', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e2' });
    const { token } = t.state() as { token: string };
    await vi.advanceTimersByTimeAsync(45_000);
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'That timed out, so I cancelled. Nothing else was done.' });
    expect(t.of('start')).toHaveLength(2);
    t.press('approve', token);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.of('start')).toHaveLength(2);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void, boolean]>([
    ['Esc anywhere', t => { expect(t.controller.stopTask()).toBe(true); expect(t.controller.stopTask()).toBe(false); }, true],
    ['Esc in the panel', t => t.press('cancel'), true],
    ['the Stop button', t => t.press('stop-task'), true],
    ['the orb', t => t.press('stop'), true],
    ['the setting going off', t => t.tell({ phase: 'agent-setting', on: false }), true],
    ['closing the panel', t => t.panel.destroy(), false],
    ['closing the assistant', t => t.controller.close(), false],
    ['the owner page reloading', t => { t.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }); }, false],
  ])('%s stops the driver', async (_name, act, open) => {
    const t = setup();
    t.driver.act.mockReturnValue(new Promise(() => {}));
    await t.begin();
    await t.decide({ action: 'click', element: 'e1' });
    await t.showGlow();
    const signal = t.driver.act.mock.calls[0][2];
    expect(signal.aborted).toBe(false);
    act(t);
    expect(signal.aborted).toBe(true);
    expect(t.controller.isActive()).toBe(open);
    expect(windows.at(-1)!.destroyed).toBe(true);
    if (open) {
      expect(t.of('agent-end')).toEqual([{ kind: 'agent-end', task: 'task-1' }]);
      expect(t.state().phase).toBe('starting');
      t.press('cancel');
      expect(t.controller.isActive()).toBe(false);
    }
  });

  it('does not run into the idle limit during a task, but the 15-minute limit ends it', async () => {
    const t = setup();
    await t.begin();
    const started = Date.now();
    // Waiting for an answer does not use up the task's own three minutes, so it can outlive the 3-minute idle limit.
    for (let i = 0; i < 14 && Date.now() - started < 14 * 60_000; i += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
      await t.decide({ action: 'ask_user', question: 'More?' });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(t.controller.isActive()).toBe(true);
      t.say('yes');
      await flush();
      expect(t.state()).toMatchObject({ activity: 'acting' });
    }
    await t.decide({ action: 'ask_user', question: 'More?' });
    await vi.advanceTimersByTimeAsync(15 * 60_000 - (Date.now() - started));
    expect(t.controller.isActive()).toBe(false);
    expect((t.state() as { message: string }).message).toContain('15-minute session limit');
    expect(t.of('agent-end')).toHaveLength(1);
  });

  it('asks a question, and gives the next words to the task instead of the shortcuts', async () => {
    const t = setup();
    const first = await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which **channel**?' });
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Which **channel**?', plain: true, task: true });
    const question = t.turnId();
    expect(question).not.toBe(first);
    // Silence and a transcript that is too long only listen again.
    for (const phase of ['listening', 'thinking', 'empty-turn']) t.tell({ phase, id: question });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(t.turnId()).not.toBe(question);
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Which **channel**?' });
    t.press('mark-screen');
    expect(t.state().phase).toBe('starting');
    const id = t.say('open discord');
    await flush();
    expect(t.of('discard-speech')).toEqual([{ kind: 'discard-speech', id }]);
    expect(t.of('agent-step').at(-1)).toMatchObject({ id, request: 'mute me in the call and leave it', steps: [{ outcome: 'user: open discord' }] });
    expect(t.state()).toMatchObject({ activity: 'acting' });
    await t.decide({ action: 'done', message: 'Done.' });
    expect(t.of('remember')[0].question).toBe('mute me in the call and leave it');
  });

  it('cancels a question after 60 seconds of silence', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which?' });
    t.tell({ phase: 'listening', id: t.turnId() });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((t.state() as { message: string }).message).toContain("I didn't get an answer");
    expect(t.controller.isActive()).toBe(true);
  });

  it('warms up when a session starts with the setting on, and only then', () => {
    expect(setup('on').driver.warmUp).toHaveBeenCalledOnce();
    dispose?.();
    for (const setting of ['off', 'unknown'] as const) {
      windows.length = 0;
      expect(setup(setting).driver.warmUp).not.toHaveBeenCalled();
      dispose?.();
    }
  });

  it('leaves ordinary turns alone: the 45-second watchdog and the 18-second card still work', async () => {
    const t = setup();
    t.say('what is the weather');
    await vi.advanceTimersByTimeAsync(45_000);
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'That request took too long. Try again.' });
    const id = t.say('tell me about memory');
    t.tell({ phase: 'propose-action', id, action: 'memory' });
    if (t.state().phase === 'preview') {
      await vi.advanceTimersByTimeAsync(18_000);
      expect(t.state()).toMatchObject({ message: 'Command review expired. Ask again to run it.' });
    }
  });
});
