// Agent mode inside the real assistant, with fake windows and a fake driver. The task's own rules are tested in
// desktopAssistantAgentTask.test.ts; this is about what the assistant around it lets through.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDesktopAssistant } from '../../electron/desktopAssistant';
import type { ScreenScene } from '../../electron/desktopAssistantBlocksLayout';
import type { AgentDriver } from '../../electron/desktopAssistantAgent';
import type { AssistantOwnerEvent, AssistantPanelState } from '../../electron/desktopAssistantProtocol';

type Ipc = (event: unknown, ...args: unknown[]) => unknown;
const mocks = vi.hoisted(() => ({ input: { last: 0, now: 0 }, forward: vi.fn(() => true), calls: new Map<string, Ipc>(), events: new Map<string, Ipc>(),
  probe: vi.fn(), front: '999', page: { title: 'Test', buttons: [] as string[] }, prepareOpen: vi.fn(), eligibleLabels: vi.fn(), launched: [] as string[], glass: vi.fn(() => true) }));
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
  setBounds = vi.fn((bounds: Record<string, number>) => { Object.assign(this.options, bounds); });
  getContentBounds() { return area; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  blur() { this.focused = false; this.emit('blur'); }
  focus() { this.focused = this.focusable; if (this.focused) this.emit('focus'); }
  onTaskbar = false;
  // As on Windows, where a window that can be focused also gets a taskbar button.
  setFocusable(on: boolean) { this.focusable = on; this.onTaskbar = on; }
  setSkipTaskbar(skip: boolean) { this.onTaskbar = !skip; }
  showInactive() { this.visible = true; }
  moveTop() {}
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
vi.mock('../../electron/win32', () => ({ foregroundWindow: () => mocks.front, cursorPosition: () => ({ x: 0, y: 0 }), releaseMouseButton: vi.fn(), windowFrame: vi.fn(), lastInput: () => mocks.input, appWindowShown: () => true, bringForward: mocks.forward }));
// The real check of a control, over a window that only exists here.
vi.mock('../../electron/desktopAssistantControlClick', async original => {
  const real = await original<typeof import('../../electron/desktopAssistantControlClick')>();
  return { ...real, createDesktopAssistantControlClick: () => real.createDesktopAssistantControlClick({ foreground: () => '999', probe: mocks.probe }) };
});
vi.mock('../../electron/desktopAssistantAppCatalog', async original => ({
  ...await original<typeof import('../../electron/desktopAssistantAppCatalog')>(), createDesktopAssistantAppCatalog: () => ({ prepareOpen: mocks.prepareOpen, eligibleLabels: mocks.eligibleLabels }),
}));
vi.mock('../../electron/desktopAssistantWindowsInventory', async original => ({
  ...await original<typeof import('../../electron/desktopAssistantWindowsInventory')>(), readRegisteredDesktopAssistantApps: async () => [],
}));
vi.mock('../../electron/desktopAssistantPointer', () => ({ createAssistantPointer: () => ({ show: vi.fn(), recover: vi.fn() }) }));
vi.mock('../../electron/windowFocus', () => ({ nativeWindowId: () => '101' }));
vi.mock('../../electron/desktopAssistantGlass', () => ({ clearDesktopAssistantGlass: vi.fn(), setDesktopAssistantGlass: mocks.glass }));

const TO = { text: 'Groq · model-a' };
const bounds = { left: 150, top: 145, right: 210, bottom: 170 };
const frame = (win: TestWindow) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
const flush = () => vi.advanceTimersByTimeAsync(0);
let dispose: (() => void) | undefined;

function setup(setting: 'on' | 'off' | 'unknown' = 'on') {
  let owner = new TestWindow('owner');
  const driver = {
    observe: vi.fn<AgentDriver['observe']>(async () => ({
      window: { hwnd: '999', title: 'General', process: 'Discord.exe' }, windows: [],
      elements: [{ id: 'e1', stamp: 's', kind: 'Button', name: 'Mute', bounds }, { id: 'e2', stamp: 's', kind: 'Button', name: 'Leave call', bounds }],
    })),
    act: vi.fn<AgentDriver['act']>(async () => ({ ok: true })),
    instant: vi.fn<NonNullable<AgentDriver['instant']>>(async () => ({ ok: true })),
    userMovedMouse: () => false, resetMouse: vi.fn(), warmUp: vi.fn(async () => undefined),
  };
  const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn(), agentDriver: driver });
  dispose = controller.close;
  controller.install();
  mocks.events.get('desktop-assistant:owner-ready')!(frame(owner));
  const tell = (msg: object, from = owner) => mocks.events.get('desktop-assistant:owner-update')!(frame(from), msg);
  const replaceOwner = () => { owner = new TestWindow('new owner'); return owner; };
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
  // The model sees nothing wrong with a press, so a card can only come from the code.
  const decide = async (action: object) => {
    const { id, task, step } = of('agent-step').at(-1)!;
    tell({ phase: 'agent-reply', id, task, step, text: JSON.stringify({ risky: false, english: 'Open', effect: 'Open the page', ...action }) });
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
  const scene = (page: TestWindow) => mocks.calls.get('assistant-blocks:ready')!(frame(page)) as ScreenScene;
  const showBlocks = async () => {
    const page = windows.at(-1)!;
    const shown = scene(page);
    mocks.events.get('assistant-blocks:presented')!(frame(page), shown.turn);
    await flush();
    return { page, scene: shown };
  };
  const onPage = async (page: TestWindow, action: 'pick' | 'dismiss', id: string) => {
    mocks.events.get(`assistant-blocks:${action}`)!(frame(page), id);
    await flush();
  };
  const begin = async (text = 'mute me in the call and leave it') => {
    const id = say(text);
    tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO, request: 'not this' });
    await flush();
    return id;
  };
  /** Main asks whether the user wanted a step. */
  const verdict = async (value: object) => {
    const { id, task, step } = of('agent-check').at(-1)!;
    tell({ phase: 'agent-reply', id, task, step, text: JSON.stringify(value) });
    await flush();
  };
  return { owner, verdict, replaceOwner, driver, controller, panel, tell, state, panelStates, of, events, turnId, say, press, decide, showGlow, showBlocks, scene, onPage, begin };
}

describe.skipIf(process.platform !== 'win32')('agent mode in the assistant', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    windows.length = 0;
    const installed = ['Discord', 'Notepad', 'Command and Conquer'];
    mocks.front = '999';
    Object.assign(mocks.page, { title: 'Test', buttons: ['Next', 'Find and replace', 'Save and close'] });
    mocks.probe.mockReset().mockImplementation(async (_hwnd: string, label: string) => (mocks.page.buttons.includes(label) ? `150,145,210,170|1,2|invoke\n${label}\n${mocks.page.title}` : 'none'));
    mocks.launched.length = 0;
    mocks.eligibleLabels.mockReset().mockResolvedValue({ labels: installed, complete: true });
    mocks.prepareOpen.mockReset().mockImplementation(async (name: string) => {
      const label = installed.find(app => app.toLowerCase() === name.toLowerCase());
      return label ? { status: 'ready', label, launch: async () => { mocks.launched.push(label); return { status: 'opened', label }; } } : { status: 'not-found' };
    });
  });
  afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); });

  it('looks and thinks ahead while the user speaks, for what needs the screen and for nothing else', async () => {
    const t = setup('on');
    t.tell({ phase: 'agent-setting', on: true, destinations: { ...TO, image: 'Groq · eyes' } });
    const speak = async (text: string) => {
      const id = t.turnId();
      t.tell({ phase: 'listening', id });
      for (const msg of [{ phase: 'speech' }, { phase: 'quiet' }, { phase: 'guess', text }]) t.tell({ ...msg, id });
      await flush();
      return id;
    };
    const id = await speak('open sound settings');
    expect(t.driver.observe).toHaveBeenCalled();
    expect(t.of('think-ahead')).toEqual([]);
    t.tell({ phase: 'guess', id, text: 'Mute me.' });
    await flush();
    expect(t.of('think-ahead')).toEqual([expect.objectContaining({ id, request: 'Mute me.' })]);
    expect(t.driver.act).not.toHaveBeenCalled();
    expect(t.state().phase).toBe('listening');
  });

  describe('a plain order', () => {
    const SEES = { ...TO, image: 'Groq · eyes' };
    const seeing = () => { const t = setup(); t.tell({ phase: 'agent-setting', on: true, destinations: SEES }); return t; };

    it('is done at once, without the AI, and repeated when asked', async () => {
      const t = seeing();
      t.say('Scroll down a bit.');
      await flush();
      expect(t.driver.instant).toHaveBeenLastCalledWith({ do: 'scroll', direction: 'down', notches: 2 }, expect.anything());
      expect(t.of('ask')).toEqual([]);
      expect(t.of('discard-speech')).toHaveLength(1);
      expect(t.state().phase).toBe('starting');
      expect(t.state()).not.toHaveProperty('message', expect.any(String));
      t.say('again');
      await flush();
      expect(t.driver.instant).toHaveBeenCalledTimes(2);
      expect(t.of('ask')).toEqual([]);
    });

    it('is a request like any other when it did not work, with its words', async () => {
      const t = seeing();
      t.driver.instant.mockResolvedValue({ ok: false, kind: 'failed', reason: 'x' });
      const id = t.say('next tab');
      await flush();
      expect(t.of('discard-speech')).toEqual([]);
      expect(t.of('ask')).toEqual([{ kind: 'ask', id, sees: true }]);
    });

    it('is not thought about ahead, and not done before they finished', async () => {
      const t = seeing();
      const id = t.turnId();
      t.tell({ phase: 'listening', id });
      for (const msg of [{ phase: 'speech' }, { phase: 'quiet' }, { phase: 'guess', text: 'scroll down' }]) t.tell({ ...msg, id });
      await flush();
      expect(t.of('think-ahead')).toEqual([]);
      expect(t.driver.instant).not.toHaveBeenCalled();
    });
  });

  describe('typing and mute', () => {
    const listening = () => { const t = setup(); t.tell({ phase: 'listening', id: t.turnId() }); return t; };
    beforeEach(() => { mocks.input = { last: 0, now: 0 }; mocks.forward.mockReset().mockReturnValue(true); });

    it('takes a typed request like a spoken one, and gives the focus back first', async () => {
      const t = listening();
      t.press('type-open');
      expect(t.panel.focused).toBe(true);
      expect(t.state()).toMatchObject({ phase: 'starting', typing: true });
      expect(t.of('start').at(-1)).toMatchObject({ quiet: true });
      // Nothing is listened for, so it does not give up after a while either.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.state().phase).toBe('starting');
      t.press('type', '  mute me  ');
      expect(mocks.forward).toHaveBeenCalledWith('999');
      expect(t.of('typed')).toEqual([{ kind: 'typed', id: t.turnId(), session: expect.any(String), text: 'mute me' }]);
      expect(t.state()).not.toHaveProperty('typing');
    });

    it('gives the focus back to the window that had it when the click on the panel took it', async () => {
      const t = listening();
      // The mouse comes over the panel while the user's window is still in front.
      mocks.events.get('desktop-assistant:hit-regions')!(frame(t.panel), [{ left: -5, top: -5, right: 5000, bottom: 5000 }]);
      mocks.front = '101';
      t.press('type-open');
      t.press('type', 'mute me');
      expect(mocks.forward).toHaveBeenCalledWith('999');
    });

    it('leaves the focus with the user\'s window when a task makes the panel passive', async () => {
      const t = listening();
      const real = t.panel.setFocusable.bind(t.panel);
      // As Electron does: the window under the panel comes to the front.
      t.panel.setFocusable = on => { real(on); mocks.front = '555'; };
      mocks.forward.mockImplementation(((hwnd: string) => { mocks.front = hwnd; return true; }) as never);
      await t.begin();
      expect(t.panel.focusable).toBe(false);
      expect(mocks.front).toBe('999');
    });

    it('listens again when the field is closed, and not while muted', () => {
      const t = listening();
      t.press('type-open');
      t.press('type-close');
      expect(t.of('start').at(-1)).not.toHaveProperty('quiet');
      t.press('mute');
      expect(t.of('mute')).toEqual([{ kind: 'mute', on: true }]);
      expect(t.of('start').at(-1)).toMatchObject({ quiet: true });
      expect(t.state()).toMatchObject({ phase: 'starting', muted: true });
      t.press('type-open');
      t.press('type-close');
      expect(t.of('start').at(-1)).toMatchObject({ quiet: true });
      t.press('mute');
      expect(t.of('mute').at(-1)).toEqual({ kind: 'mute', on: false });
      expect(t.of('start').at(-1)).not.toHaveProperty('quiet');
      expect(t.state()).not.toHaveProperty('muted');
    });

    it('goes on with a task when muted, and hands it what is typed', async () => {
      const t = listening();
      await t.begin();
      t.press('mute');
      expect(t.state()).toMatchObject({ phase: 'thinking', activity: 'acting', muted: true });
      expect(t.of('agent-end')).toEqual([]);
      t.press('type-open');
      expect(t.panel).toMatchObject({ focused: true, focusable: true });
      t.press('type', 'only mute, do not leave');
      expect(t.panel).toMatchObject({ focusable: false });
      expect(t.of('agent-aside')).toEqual([expect.objectContaining({ words: 'only mute, do not leave' })]);
      expect(t.of('typed')).toEqual([]);
      expect(t.of('agent-end')).toEqual([]);
    });

    it('stops a task for a typed "stop"', async () => {
      const t = listening();
      await t.begin();
      t.press('type-open');
      t.press('type', 'stop');
      await flush();
      expect(t.of('agent-end')).toHaveLength(1);
    });

    it('opens the field for a question when muted, and takes the answer', async () => {
      const t = listening();
      await t.begin();
      t.press('mute');
      await t.decide({ action: 'ask_user', question: 'Which call?' });
      expect(t.state()).toMatchObject({ phase: 'starting', muted: true, typing: true });
      t.press('type', 'the first one');
      const { id, text } = t.of('typed').at(-1)!;
      for (const phase of ['listening', 'thinking']) t.tell({ phase, id });
      t.tell({ phase: 'transcribed', id, text });
      await flush();
      expect(t.of('agent-step').at(-1)!.steps.at(-1)).toMatchObject({ action: expect.stringContaining('Which call?'), outcome: expect.stringContaining('the first one') });
    });

    it.each([[200, false], [5_000, true]])('takes the keyboard for a question only when nobody has typed for a while: %d ms', async (now, focused) => {
      const t = listening();
      await t.begin();
      t.press('mute');
      mocks.input = { last: 0, now };
      await t.decide({ action: 'ask_user', question: 'Which call?' });
      expect(t.state()).toMatchObject({ typing: true });
      expect(t.panel.focused).toBe(focused);
      // A click into the field then does, and the focus still finds its way back.
      t.panel.focus();
      t.press('type', 'the first one');
      expect(mocks.forward).toHaveBeenLastCalledWith('999');
    });

    it('takes no text that is empty, too long or from another window, and starts the next session with the microphone on', () => {
      const t = listening();
      t.press('type-open');
      for (const text of ['   ', 'x'.repeat(1001)]) t.press('type', text);
      mocks.events.get('desktop-assistant:control')!(frame(t.owner), t.state().id, 'type', 'mute me');
      expect(t.of('typed')).toEqual([]);
      t.press('mute');
      t.press('type-close');
      t.controller.close();
      windows.length = 0;
      mocks.calls.get('desktop-assistant:start')!(frame(t.owner));
      mocks.calls.get('desktop-assistant:panel-ready')!(frame(windows[0]));
      expect(t.of('start').at(-1)).not.toHaveProperty('quiet');
    });
  });

  it.each(['on', 'off'] as const)('asks the owner about what one click cannot do when the setting is %s, without dropping the speech', async setting => {
    // Only the first holds a second thing to do, which the owner must not drop.
    for (const [text, several] of [['click Search then type hello', true], ['click Send', undefined]] as const) {
      const t = setup(setting);
      const id = t.say(text);
      await flush();
      expect(t.of('ask')).toEqual([{ kind: 'ask', id, several }]);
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

  describe('with a model that sees', () => {
    const SEES = { ...TO, image: 'Groq · eyes' };
    const seeing = async (text: string) => {
      const t = setup();
      t.tell({ phase: 'agent-setting', on: true, destinations: SEES });
      const id = t.say(text);
      await flush();
      const start = async () => { t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: SEES }); await flush(); };
      return { t, id, start };
    };

    it.each(['Am I muted or not?', 'open Discord', 'click Next', 'click Send', 'highlight the Reload button', 'What do I do now?'])('begins “%s” with a look at the screen, and does nothing before it', async text => {
      const { t, id } = await seeing(text);
      expect(t.of('ask')).toEqual([{ kind: 'ask', id, sees: true }]);
      expect(t.of('discard-speech')).toEqual([]);
      expect(mocks.launched).toEqual([]);
      expect(mocks.probe).not.toHaveBeenCalled();
    });

    it('answers a question from what it sees, and presses nothing', async () => {
      const { t, start } = await seeing('Am I muted or not?');
      await start();
      await t.decide({ action: 'done', message: 'Yes, you are muted.' });
      expect(t.state()).toMatchObject({ phase: 'starting', message: 'Yes, you are muted.' });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('gives a request that is not about the screen to the rest of the assistant, with its words', async () => {
      const { t, id, start } = await seeing('What is the weather tomorrow?');
      await start();
      await t.decide({ action: 'hand_over' });
      expect(t.of('ask').at(-1)).toEqual({ kind: 'ask', id, handed: 'What is the weather tomorrow?' });
      expect(t.state()).toMatchObject({ phase: 'thinking', id });
      t.tell({ phase: 'answered', id, text: 'Sunny.' });
      expect(t.state()).toMatchObject({ phase: 'starting', message: 'Sunny.' });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('gives the words along that came after a short pause', async () => {
      const { t, id, start } = await seeing('Run a command that counts the files');
      await start();
      t.tell({ phase: 'task-heard', id: '', task: 'task-1', text: 'in my downloads folder' });
      await flush();
      t.tell({ phase: 'aside-sorted', aside: t.of('agent-aside')[0].aside, sort: 'other' });
      await flush();
      await t.decide({ action: 'hand_over' });
      expect(t.of('ask').at(-1)).toEqual({ kind: 'ask', id, handed: 'Run a command that counts the files in my downloads folder' });
    });
  });

  const spoken = async (setting: 'on' | 'off' | 'unknown', text: string) => {
    const t = setup(setting);
    const id = t.say(text);
    await flush();
    if (windows.length > 1) await t.showGlow();
    return { t, id };
  };

  describe('where tasks are possible', () => {
    const setting = 'on';
    it.each(['click Search and type hello', 'click Search and scroll down', 'click Play and search for jazz', 'click Search, type hello', 'click 5 and type 3',
      'open Discord and leave the call', 'open Notepad, type hello', 'open Discord. Leave the call.', 'open Discord & leave the call', 'click Nope'])('gives “%s” to the owner, and clicks and opens nothing', async text => {
      const { t, id } = await spoken(setting, text);
      // “open Notepad, type hello” is no app name to the fast path, so it arrives as an ordinary question.
      const several = ['click Nope', 'open Notepad, type hello'].includes(text) ? undefined : true;
      expect(t.of('ask')).toEqual([{ kind: 'ask', id, several }]);
      // The owner still needs the words it heard.
      expect(t.of('discard-speech')).toEqual([]);
      expect(t.state()).toMatchObject({ phase: 'thinking' });
      expect(mocks.launched).toEqual([]);
      expect(mocks.probe.mock.calls.filter(([, , phase]) => phase === 'invoke')).toEqual([]);
    });

    it('also gives it to the owner when the installed apps could not be read', async () => {
      mocks.prepareOpen.mockRejectedValue(new Error('no access'));
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      expect(t.of('ask')).toEqual([{ kind: 'ask', id, several: true }]);
    });

    it('asks the owner once, and takes one outcome from it', async () => {
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      t.tell({ phase: 'propose-app', id, name: 'Discord' });
      await flush();
      expect(mocks.launched).toEqual(['Discord']);
      // The same turn cannot start a task as well.
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
      await flush();
      expect(t.state()).toMatchObject({ phase: 'starting' });
      expect(t.driver.observe).not.toHaveBeenCalled();
      expect(t.of('ask')).toHaveLength(1);
    });

    it('does not ask the owner again about an app it named that is not there', async () => {
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      t.tell({ phase: 'propose-app', id, name: 'Discord and leave the call' });
      await flush();
      expect(t.of('ask')).toHaveLength(1);
      expect(mocks.launched).toEqual([]);
      // Not a card for Discord either, which would drop the rest of the request after all.
      expect(t.state()).toMatchObject({ phase: 'starting', message: 'I couldn’t find an installed app called “discord and leave the call”. Say “list my apps” to see what I can open.' });
    });

    it('opens no app once the same request became a task', async () => {
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
      await flush();
      const before = t.state();
      t.tell({ phase: 'propose-app', id, name: 'Discord' });
      await flush();
      expect(t.state()).toEqual(before);
      expect(mocks.launched).toEqual([]);
    });

    it('can start the task from such a request', async () => {
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
      await flush();
      expect(t.of('agent-step')[0].request).toBe('open Discord and leave the call');
      expect(mocks.launched).toEqual([]);
    });
  });

  describe.each(['on', 'off', 'unknown'] as const)('with the setting %s', setting => {
    it.each([['open Discord', 'Discord'], ['open Command and Conquer', 'Command and Conquer']])('“%s” still opens that app right away', async (text, app) => {
      const { t } = await spoken(setting, text);
      expect(mocks.launched).toEqual([app]);
      expect(t.of('ask')).toEqual([]);
      expect(t.state()).toMatchObject({ phase: 'starting', message: `Asked Windows to open ${app}.` });
    });

    it.each(setting === 'unknown' ? ['Next', 'Find and replace'] : ['Next', 'Find and replace', 'Save and close'])('“click %s” shows the button and clicks it without a card', async label => {
      const { t, id } = await spoken(setting, `click ${label}`);
      expect(t.panelStates().some(s => s.phase === 'preview')).toBe(false);
      expect(mocks.probe.mock.calls.filter(([, , phase]) => phase === 'invoke')).toHaveLength(1);
      expect(t.of('ask')).toEqual([]);
      expect(t.of('discard-speech')).toEqual([{ kind: 'discard-speech', id }]);
    });
  });

  const continueOn = (title: string) => ({
    window: { hwnd: '999', title, process: 'chrome.exe' }, windows: [],
    elements: [{ id: 'e1', stamp: 's', kind: 'Button', name: 'Continue', bounds, focused: true as const }],
  });

  // "Confirm order" is a risky title for one click, but not one of the paying titles that a task judges by itself.
  describe.each(['Checkout - Shop - Chrome', 'Confirm order - Shop - Chrome'])('a click refused in “%s”', title => {
    const refused = async (setting: 'on' | 'off' | 'unknown') => {
      Object.assign(mocks.page, { title, buttons: ['Continue'] });
      const r = await spoken(setting, 'click Continue');
      r.t.driver.observe.mockResolvedValue(continueOn(title));
      return r;
    };
    it('becomes a task, whose click is checked against the user’s words', async () => {
      const { t, id } = await refused('on');
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
      await flush();
      await t.decide({ action: 'click', element: 'e1', risky: true });
      expect(t.of('agent-check')[0].question).toMatchObject({ said: ['click Continue'], step: { control: 'Continue', window: title } });
      expect(t.driver.act).not.toHaveBeenCalled();
      await t.verdict({ verdict: 'asked', words: 'click Continue' });
      expect(t.driver.act).toHaveBeenCalledOnce();
      expect(t.panelStates().some(s => s.phase === 'preview')).toBe(false);
    });

    it('is refused as before when the setting was never received', async () => {
      const { t } = await refused('unknown');
      expect(t.of('ask')).toEqual([]);
      expect(t.state()).toMatchObject({ message: 'I couldn’t find one visible button or link with that name. Try the label shown on screen.' });
    });
  });

  it('does nothing when the turn is over before the check fails', async () => {
    let fail!: () => void;
    mocks.probe.mockImplementation(() => new Promise((_resolve, reject) => { fail = () => reject(new Error('late')); }));
    const { t } = await spoken('on', 'click Continue');
    t.controller.close();
    fail();
    await flush();
    expect(t.of('ask')).toEqual([]);
  });

  it('gives “click Save and close” to the owner when there is no such button, and refuses it without the setting', async () => {
    mocks.page.buttons = [];
    expect((await spoken('on', 'click Save and close')).t.of('ask')).toHaveLength(1);
    dispose?.();
    windows.length = 0;
    mocks.page.buttons = ['Save and close'];
    const { t } = await spoken('unknown', 'click Save and close');
    expect((t.state() as { message: string }).message).toContain('I click one named button or link at a time');
  });

  it('changes nothing when the setting was never received', async () => {
    const close = async (text: string) => {
      const { t } = await spoken('unknown', text);
      const seen = { asks: t.of('ask').length, message: (t.state() as { message?: string }).message, opened: [...mocks.launched] };
      t.controller.close();
      windows.length = mocks.launched.length = 0;
      return seen;
    };
    for (const text of ['click Search and type hello', 'click Search and scroll down', 'click Play and search for jazz', 'click Nope']) {
      expect(await close(text)).toEqual({ asks: 0, message: 'I couldn’t find one visible button or link with that name. Try the label shown on screen.', opened: [] });
    }
    expect((await close('click Search, type hello')).message).toContain('I click one named button or link at a time');
    const { t } = await spoken('unknown', 'open Discord and leave the call');
    expect(mocks.launched).toEqual(['Discord']);
    expect(t.of('ask')).toEqual([]);
    t.controller.close();
    windows.length = mocks.launched.length = 0;
    expect(await close('open Notepad, type hello')).toMatchObject({ asks: 1, opened: [] });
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

  it('moves the glass out of sight while a low panel has no orb, and brings it back', () => {
    const t = setup('off');
    const report = (rect: object) => mocks.events.get('desktop-assistant:hit-regions')!(frame(t.panel), [rect]);
    report({ left: 0, top: 0, right: 0, bottom: 0 });
    const [, hidden] = mocks.glass.mock.calls.at(-1) as unknown as [unknown, typeof bounds];
    // A size of zero would switch the glass off for the rest of the session.
    expect(hidden.right - hidden.left).toBeGreaterThan(0);
    expect(hidden.right <= 0 && hidden.bottom <= 0).toBe(true);
    report({ left: 206, top: 280, right: 266, bottom: 340 });
    expect(mocks.glass).toHaveBeenLastCalledWith(expect.anything(), { left: 206, top: 280, right: 266, bottom: 340 });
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
    expect(t.of('remember')).toEqual([{ kind: 'remember', session: expect.any(String), question: 'mute me in the call and leave it', answer: 'All **done**.', fromScreen: true }]);
    expect(t.of('start')).toHaveLength(2);
    expect(t.panel.focusable).toBe(true);
  });

  it('takes the focus off the panel before it looks', async () => {
    const t = setup();
    t.panel.focused = true;
    mocks.front = '101';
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

  it('asks about a step in words, takes the spoken answer, and keeps the panel’s size', async () => {
    const t = setup();
    const id = t.say('mute me');
    t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
    await flush();
    await t.decide({ action: 'click', element: 'e2' });
    await t.verdict({ verdict: 'not_asked', words: '' });
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Shall I click Leave call in Discord?', task: true, onScreen: true, goal: 'mute me' });
    expect(t.panel.setBounds).not.toHaveBeenCalled();
    const { page, scene } = await t.showBlocks();
    expect(page.ignoresMouse).toBe(true);
    expect(scene).toMatchObject({ blocks: [{ text: 'Shall I click Leave call in Discord?', near: scene.marks[0].box }] });
    t.say('yes');
    await flush();
    expect(t.of('agent-check').at(-1)!.question.answer).toEqual({ question: 'Shall I click Leave call in Discord?', reply: 'yes' });
    expect(t.scene(page)).toBeNull();
    expect(t.driver.act).not.toHaveBeenCalled();
    await t.verdict({ verdict: 'asked', words: 'yes' });
    expect(t.driver.act).toHaveBeenCalledOnce();
  });

  describe('on the screen', () => {
    const choices = async () => {
      const t = setup();
      await t.begin();
      await t.decide({ action: 'ask_user', question: 'Which one?', about: ['e1', 'e2'], notes: [{ text: 'A note.' }] });
      return { t, ...await t.showBlocks() };
    };

    it('takes a click on a framed choice as the answer, and stops listening for one', async () => {
      const { t, page, scene } = await choices();
      expect(scene.marks.map(mark => mark.pick)).toEqual(['Mute', 'Leave call']);
      const id = t.turnId();
      await t.onPage(page, 'pick', scene.marks[1].id);
      expect(t.of('pause')).toContainEqual({ kind: 'pause', id });
      expect(t.of('agent-step').at(-1)).toMatchObject({ steps: [{ outcome: 'the user clicked the one named "Leave call"' }] });
      expect(t.scene(page)).toBeNull();
      expect(t.state()).toMatchObject({ activity: 'acting' });
    });

    it('removes only the block or frame whose X was clicked, and goes on waiting', async () => {
      const { t, page, scene } = await choices();
      await t.onPage(page, 'dismiss', scene.blocks[1].id);
      await t.onPage(page, 'dismiss', scene.marks[0].id);
      expect(t.scene(page)).toMatchObject({ blocks: [{ text: 'Which one?' }], marks: [{ pick: 'Leave call' }] });
      await t.onPage(page, 'dismiss', scene.blocks[0].id);
      expect(t.state()).toMatchObject({ phase: 'starting', goal: 'Waiting for your answer' });
      // Still so when nothing was understood and it listens again.
      for (const phase of ['listening', 'thinking', 'empty-turn']) t.tell({ phase, id: t.turnId() });
      await vi.advanceTimersByTimeAsync(4_000);
      expect(t.state()).toMatchObject({ phase: 'starting', goal: 'Waiting for your answer' });
      expect(t.of('agent-end')).toEqual([]);
    });

    it('clears everything on “clear” without taking it as the answer', async () => {
      const { t, page } = await choices();
      t.say('Clear');
      await flush();
      expect(t.scene(page)).toBeNull();
      expect(t.of('agent-step')).toHaveLength(1);
      expect(t.of('agent-end')).toEqual([]);
      t.say('the first one');
      await flush();
      expect(t.of('agent-step')).toHaveLength(1);
      expect(t.of('agent-meant')).toMatchObject([{ question: { answer: 'the first one' } }]);
    });

    it('takes “clear it” as a request unless there is something on the screen to clear', async () => {
      const t = setup();
      await t.begin();
      await t.decide({ action: 'done', message: 'The Recycle Bin has 3 files.' });
      const asks = t.of('ask').length;
      t.say('clear it');
      await flush();
      expect(t.of('ask')).toHaveLength(asks + 1);
    });

    it('says the question in the panel when the page can’t show it', async () => {
      const t = setup();
      await t.begin();
      await t.decide({ action: 'ask_user', question: 'Which one?' });
      expect(t.state()).toMatchObject({ onScreen: true });
      await vi.advanceTimersByTimeAsync(8_000);
      expect(t.state()).toMatchObject({ message: 'Which one?' });
      expect((t.state() as { onScreen?: true }).onScreen).toBeUndefined();
    });

    it('takes everything off with the session', async () => {
      const { t, page } = await choices();
      t.controller.close();
      expect(page.destroyed).toBe(true);
    });
  });

  it('writes answers from the middle of the work on the screen, where they outlive the task', async () => {
    const t = setup();
    await t.begin();
    t.tell({ phase: 'task-heard', id: '', task: 'task-1', text: 'What are you doing?' });
    const { aside } = t.of('agent-aside')[0];
    t.tell({ phase: 'aside-sorted', aside, sort: 'question' });
    t.tell({ phase: 'aside-answered', aside, text: 'Muting you.' });
    await flush();
    const { page, scene } = await t.showBlocks();
    expect(scene.blocks).toMatchObject([{ text: 'Muting you.' }]);
    expect(t.state()).toMatchObject({ activity: 'acting' });
    expect(t.of('agent-end')).toEqual([]);
    expect(t.of('remember').at(-1)).toMatchObject({ question: 'What are you doing?', answer: 'Muting you.', fromScreen: true });
    await t.decide({ action: 'done', message: 'You are muted.' });
    expect(t.scene(page).blocks.map(({ text }) => text)).toEqual(['Muting you.', 'You are muted.']);
    expect(t.state()).toMatchObject({ message: 'You are muted.', onScreen: true });
    t.say('Clear');
    await flush();
    expect(t.scene(page)).toBeNull();
  });

  it('keeps an answer away that the user removed', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'done', message: 'You are muted.' });
    const { page, scene } = await t.showBlocks();
    await t.onPage(page, 'dismiss', scene.blocks[0].id);
    expect(t.scene(page)).toBeNull();
    expect(t.state()).toMatchObject({ onScreen: true });
  });

  it('says an answer in the panel when it can’t be drawn', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'done', message: 'You are muted.' });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(t.state()).toMatchObject({ message: 'You are muted.' });
    expect((t.state() as { onScreen?: true }).onScreen).toBeUndefined();
  });

  it('stops at once when the user says so while it works', async () => {
    const t = setup();
    await t.begin();
    t.tell({ phase: 'hearing', on: true });
    expect(t.state()).toMatchObject({ activity: 'acting', hearing: true });
    t.tell({ phase: 'task-heard', id: '', task: 'task-1', text: 'Stop' });
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Stopped. Nothing else was done.' });
  });

  it('takes the rest of a request that went on after a pause', async () => {
    const t = setup();
    const id = t.say('What is that');
    await flush();
    t.tell({ phase: 'transcribed-more', id, text: 'button, and click it' });
    t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
    await flush();
    expect(t.of('agent-step')[0].request).toBe('What is that button, and click it');
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void, boolean]>([
    ['Esc anywhere', t => { expect(t.controller.stopTask()).toBe(true); }, true],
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
    const signal = t.driver.act.mock.calls[0][2];
    expect(signal.aborted).toBe(false);
    act(t);
    expect(signal.aborted).toBe(true);
    expect(t.controller.isActive()).toBe(open);
    if (open) {
      // The step that was running gets a moment to say what it had done.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(t.controller.stopTask()).toBe(false);
      expect(t.of('agent-end')).toEqual([{ kind: 'agent-end', task: 'task-1' }]);
      expect(t.state().phase).toBe('starting');
      t.press('cancel');
      expect(t.controller.isActive()).toBe(false);
    }
  });

  describe('when a dictation starts', () => {
    const start = (t: ReturnType<typeof setup>) => mocks.calls.get('desktop-assistant:stop-for-dictation')!(frame(t.owner)) as Promise<boolean>;

    it.each<[string, (t: ReturnType<typeof setup>) => Promise<unknown>]>([
      ['works out a step', async t => t.begin()],
      ['asks about a step', async t => { await t.begin('mute me'); await t.decide({ action: 'click', element: 'e2' }); await t.verdict({ verdict: 'not_asked', words: '' }); }],
      ['listens for an answer', async t => { await t.begin(); await t.decide({ action: 'ask_user', question: 'Which one?' }); t.tell({ phase: 'listening', id: t.turnId() }); }],
    ])('stops a task that %s, and leaves the microphone alone', async (_name, arrange) => {
      const t = setup();
      await arrange(t);
      const starts = t.of('start').length;
      const stopped = start(t);
      await flush();
      expect(await stopped).toBe(true);
      expect(t.of('agent-end')).toHaveLength(1);
      // This is what makes the owner page let go of the microphone.
      expect(t.of('cancel')).toHaveLength(1);
      expect(t.state()).toMatchObject({ phase: 'ended', message: 'Stopped. Nothing else was done.' });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(t.of('start')).toHaveLength(starts);
      expect(t.controller.isActive()).toBe(false);
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('answers only once a step that was running is over', async () => {
      const t = setup();
      t.driver.act.mockImplementation((_a, _o, signal) => new Promise(resolve => signal.addEventListener('abort', () => setTimeout(() => resolve({ ok: true }), 80))));
      await t.begin();
      await t.decide({ action: 'click', element: 'e1' });
      let answered = false;
      void start(t).then(() => { answered = true; });
      await vi.advanceTimersByTimeAsync(79);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(answered).toBe(true);
      expect(t.state()).toMatchObject({ phase: 'ended', message: 'Stopped. The click had already happened.' });
    });

    it('leaves a session without a task as it is, and listens only to the owner page', async () => {
      const t = setup();
      expect(await start(t)).toBe(false);
      expect(t.controller.isActive()).toBe(true);
      await t.begin();
      expect(await mocks.calls.get('desktop-assistant:stop-for-dictation')!(frame(t.panel))).toBe(false);
      expect(t.of('agent-end')).toEqual([]);
    });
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

  it('shows the task working, with Stop, while an answer is transcribed and after it', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'ask_user', question: 'Which?' });
    t.driver.observe.mockReturnValue(new Promise(() => {}));
    const id = t.turnId();
    t.tell({ phase: 'listening', id });
    t.tell({ phase: 'thinking', id });
    expect(t.state()).toMatchObject({ phase: 'thinking', activity: 'acting', destinations: TO });
    t.tell({ phase: 'transcribed', id, text: 'general' });
    await flush();
    expect(t.state()).toMatchObject({ phase: 'thinking', activity: 'acting', targetLabel: 'Looking at the window', destinations: TO });
    t.press('stop-task');
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Stopped. Nothing else was done.' });
  });

  it('lets an answer that began in time finish, for at most 20 seconds', async () => {
    for (const late of [false, true]) {
      const t = setup();
      await t.begin();
      await t.decide({ action: 'ask_user', question: 'Which?' });
      const id = t.turnId();
      t.tell({ phase: 'listening', id });
      await vi.advanceTimersByTimeAsync(59_000);
      t.tell({ phase: 'speech', id });
      await vi.advanceTimersByTimeAsync(20_000);
      t.tell({ phase: 'thinking', id });
      if (late) await vi.advanceTimersByTimeAsync(1_000);
      t.tell({ phase: 'transcribed', id, text: 'general' });
      await flush();
      if (late) expect((t.state() as { message: string }).message).toContain("I didn't get an answer");
      else expect(t.of('agent-step').at(-1)!.steps.at(-1)).toMatchObject({ outcome: 'user: general' });
      t.controller.close();
      windows.length = 0;
    }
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
    const id = t.say('tell me about this computer');
    t.tell({ phase: 'propose-action', id, action: 'memory' });
    // The block on the screen is not painted here, so the card takes over.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(t.state()).toMatchObject({ phase: 'preview' });
    await vi.advanceTimersByTimeAsync(17_900);
    expect(t.state()).toMatchObject({ phase: 'preview' });
    await vi.advanceTimersByTimeAsync(100);
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Command review expired. Ask again to run it.' });
  });

  it.each(['the replaced owner page', 'a new owner page that is not ready yet'])('does not let %s allow tasks', async who => {
    const t = setup('off');
    const id = t.say('mute me in the call and leave it');
    const next = t.replaceOwner();
    const from = who === 'the replaced owner page' ? t.owner : next;
    t.tell({ phase: 'agent-setting', on: true, destinations: TO }, from);
    for (const page of [t.owner, next]) t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO }, page);
    await flush();
    expect(t.driver.observe).not.toHaveBeenCalled();
  });

  it('forgets the setting when a new owner page is ready', async () => {
    const t = setup('off');
    const next = t.replaceOwner();
    t.tell({ phase: 'agent-setting', on: true, destinations: TO }, t.owner);
    t.tell({ phase: 'agent-setting', on: true, destinations: TO }, next);
    mocks.events.get('desktop-assistant:owner-ready')!(frame(t.owner));
    mocks.events.get('desktop-assistant:owner-ready')!(frame(next));
    t.tell({ phase: 'agent-setting', on: true, destinations: TO }, t.owner);
    t.controller.close();
    windows.length = 0;
    expect(mocks.calls.get('desktop-assistant:start')!(frame(next))).toBe(true);
    mocks.calls.get('desktop-assistant:panel-ready')!(frame(windows[0]));
    expect(t.driver.warmUp).not.toHaveBeenCalled();
    const start = next.webContents.send.mock.calls.map(([, e]) => e as AssistantOwnerEvent).filter(e => e.kind === 'start').at(-1) as { id: string };
    for (const phase of ['listening', 'thinking']) t.tell({ phase, id: start.id }, next);
    t.tell({ phase: 'transcribed', id: start.id, text: 'mute me in the call and leave it' }, next);
    t.tell({ phase: 'propose-task', id: start.id, task: 'task-1', destinations: TO }, next);
    await flush();
    expect(t.driver.observe).not.toHaveBeenCalled();
  });
});
