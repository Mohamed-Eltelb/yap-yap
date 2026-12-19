// Agent mode inside the real assistant, with fake windows and a fake driver. The task's own rules are tested in
// desktopAssistantAgentTask.test.ts; this is about what the assistant around it lets through.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDesktopAssistant } from '../../electron/desktopAssistant';
import type { AgentDriver } from '../../electron/desktopAssistantAgent';
import type { AssistantOwnerEvent, AssistantPanelState } from '../../electron/desktopAssistantProtocol';

type Ipc = (event: unknown, ...args: unknown[]) => unknown;
const mocks = vi.hoisted(() => ({ calls: new Map<string, Ipc>(), events: new Map<string, Ipc>(),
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
vi.mock('../../electron/win32', () => ({ foregroundWindow: () => mocks.front, cursorPosition: () => ({ x: 0, y: 0 }), releaseMouseButton: vi.fn(), windowFrame: vi.fn() }));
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
  const begin = async (text = 'mute me in the call and leave it') => {
    const id = say(text);
    tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO, request: 'not this' });
    await flush();
    return id;
  };
  return { owner, replaceOwner, driver, controller, panel, tell, state, panelStates, of, events, turnId, say, press, decide, showGlow, begin };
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

  const spoken = async (setting: 'on' | 'off' | 'unknown', text: string) => {
    const t = setup(setting);
    const id = t.say(text);
    await flush();
    if (windows.length > 1) await t.showGlow();
    return { t, id };
  };

  describe.each(['on', 'off'] as const)('with the setting %s', setting => {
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
      expect(t.state()).toMatchObject({ phase: 'preview', command: 'Discord' });
      // The same turn cannot start a task as well.
      t.tell({ phase: setting === 'on' ? 'propose-task' : 'task-offer', id, task: 'task-1', destinations: TO });
      await flush();
      expect(t.state()).toMatchObject({ phase: 'preview', command: 'Discord' });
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

    it('opens no app once the same request became a task or an offer', async () => {
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      t.tell({ phase: setting === 'on' ? 'propose-task' : 'task-offer', id, task: 'task-1', destinations: TO });
      await flush();
      const before = t.state();
      t.tell({ phase: 'propose-app', id, name: 'Discord' });
      await flush();
      expect(t.state()).toEqual(before);
      expect(mocks.launched).toEqual([]);
    });

    it('can start the task or the offer from such a request', async () => {
      const { t, id } = await spoken(setting, 'open Discord and leave the call');
      t.tell({ phase: setting === 'on' ? 'propose-task' : 'task-offer', id, task: 'task-1', destinations: TO });
      await flush();
      if (setting === 'on') expect(t.of('agent-step')[0].request).toBe('open Discord and leave the call');
      else expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'offer' } });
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

    it.each(setting === 'unknown' ? ['Next', 'Find and replace'] : ['Next', 'Find and replace', 'Save and close'])('“click %s” still shows its card', async label => {
      const { t, id } = await spoken(setting, `click ${label}`);
      expect(t.state()).toMatchObject({ phase: 'preview', title: `Click ${label}`, click: true });
      expect(t.of('ask')).toEqual([]);
      expect(t.of('discard-speech')).toEqual([{ kind: 'discard-speech', id }]);
    });
  });

  it('leaves no taskbar button behind after the card of an ordinary click', async () => {
    const { t } = await spoken('unknown', 'click Next');
    expect(t.state()).toMatchObject({ phase: 'preview', click: true });
    const panel = t.panel as unknown as TestWindow;
    expect(panel).toMatchObject({ focusable: false, onTaskbar: false });
    t.press('reject', (t.state() as { token: string }).token);
    expect(panel).toMatchObject({ focusable: true, onTaskbar: false });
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
    const steps = [{ action: 'click', element: 'e1' }, { action: 'click', element: 'e1', risky: false }, { action: 'keys', combo: 'enter' }, { action: 'keys', combo: 'space' }];

    it.each(steps)('needs a card in the task that comes from it: %o', async step => {
      const { t, id } = await refused('on');
      expect(t.of('ask')).toHaveLength(1);
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO, risky: false });
      await flush();
      await t.decide(step);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
      expect(t.driver.act).not.toHaveBeenCalled();
    });

    it('needs a card for every click of a task turned on from the offer, also after a yes and a question', async () => {
      const { t, id } = await refused('off');
      t.tell({ phase: 'task-offer', id, task: 'task-1', destinations: TO });
      t.press('approve', (t.state() as { token: string }).token);
      t.tell({ phase: 'agent-setting', on: true, destinations: TO, confirms: t.of('enable-agent')[0].nonce });
      await flush();
      await t.decide({ action: 'click', element: 'e1' });
      expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
      t.press('approve', (t.state() as { token: string }).token);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(t.driver.act).toHaveBeenCalledOnce();
      await t.decide({ action: 'ask_user', question: 'Which?' });
      t.say('the first');
      await flush();
      await t.decide({ action: 'click', element: 'e1' });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
      expect(t.driver.act).toHaveBeenCalledOnce();
    });

    it('is refused as before when the setting was never received', async () => {
      const { t } = await refused('unknown');
      expect(t.of('ask')).toEqual([]);
      expect(t.state()).toMatchObject({ message: 'I couldn’t find one visible button or link with that name. Try the label shown on screen.' });
    });
  });

  it('also remembers a click refused for its own words', async () => {
    const { t, id } = await spoken('on', 'click Send');
    t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
    await flush();
    await t.decide({ action: 'click', element: 'e1' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
    expect(t.driver.act).not.toHaveBeenCalled();
  });

  // An ordinary title, so only what the check could not tell asks for the card.
  it.each<[string, () => Promise<string>, boolean]>([
    ['failed', async () => { throw new Error('exit code 1'); }, true],
    ['timed out', async () => { throw Object.assign(new Error('timed out'), { killed: true }); }, true],
    ['made no sense', async () => 'garbage', true],
    ['found two, so said nothing', async () => '', true],
    ['found nothing', async () => 'none', false],
  ])('when the check of a click %s, the task asks before every press: %#', async (_name, probe, asks) => {
    mocks.probe.mockImplementation(probe);
    for (const step of [{ action: 'click', element: 'e1' }, { action: 'keys', combo: 'enter' }]) {
      const { t, id } = await spoken('on', 'click Continue');
      expect(t.of('ask')).toHaveLength(1);
      t.driver.observe.mockResolvedValue(continueOn('Shop - Chrome'));
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
      await flush();
      await t.decide(step);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(t.driver.act).toHaveBeenCalledTimes(asks ? 0 : 1);
      if (asks) expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
      t.controller.close();
      windows.length = 0;
    }
    const { t } = await spoken('unknown', 'click Continue');
    expect(t.of('ask')).toEqual([]);
    expect(t.state()).toMatchObject({ message: 'I couldn’t find one visible button or link with that name. Try the label shown on screen.' });
  });

  it('asks before every press too when there was no window to check', async () => {
    mocks.front = '0';
    const { t, id } = await spoken('on', 'click Search and scroll down');
    mocks.front = '999';
    t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
    await flush();
    await t.decide({ action: 'click', element: 'e1' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
    expect(t.driver.act).not.toHaveBeenCalled();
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

  it('needs a card for “click Search and click Continue” on a checkout page', async () => {
    const title = 'Checkout - Shop - Chrome';
    Object.assign(mocks.page, { title, buttons: ['Search', 'Continue'] });
    const { t, id } = await spoken('on', 'click Search and click Continue');
    t.driver.observe.mockResolvedValue(continueOn(title));
    t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
    await flush();
    await t.decide({ action: 'click', element: 'e1' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
    expect(t.driver.act).not.toHaveBeenCalled();
  });

  it.each(['a task', 'no task'])('forgets the refused click after its own turn, which led to %s', async led => {
    Object.assign(mocks.page, { title: 'Confirm order - Shop - Chrome', buttons: ['Continue'] });
    const { t, id } = await spoken('on', 'click Continue');
    if (led === 'a task') {
      t.tell({ phase: 'propose-task', id, task: 'task-1', destinations: TO });
      await flush();
      t.press('stop-task');
    } else t.tell({ phase: 'answered', id, text: 'That pays for it.' });
    const next = t.say('mute me in the call');
    t.tell({ phase: 'propose-task', id: next, task: 'task-2', destinations: TO });
    await flush();
    await t.decide({ action: 'click', element: 'e1' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.driver.act).toHaveBeenCalledOnce();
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
    expect(t.state()).toMatchObject({ phase: 'preview', title: 'Open this installed app', command: 'Discord' });
    expect(t.of('ask')).toEqual([]);
    t.controller.close();
    windows.length = 0;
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

  it('takes one answer from two quick presses of Turn on', async () => {
    const t = setup('off');
    const id = t.say('mute me in the call and leave it');
    t.tell({ phase: 'task-offer', id, task: 'task-1', destinations: TO });
    const { token } = t.state() as Extract<AssistantPanelState, { phase: 'preview' }>;
    t.press('approve', token);
    t.press('approve', token);
    const asked = t.of('enable-agent');
    expect(asked).toHaveLength(1);
    t.tell({ phase: 'agent-setting', on: true, destinations: TO, confirms: asked[0].nonce });
    t.tell({ phase: 'agent-setting', on: true, destinations: TO, confirms: asked[0].nonce });
    await flush();
    expect(t.driver.observe).toHaveBeenCalledOnce();
  });

  it('is taller while the offer shows, and only then, with the orb in place', async () => {
    const t = setup('off');
    const before = t.panel.getBounds();
    const orb = { left: 206, top: 280, right: 266, bottom: 340 };
    const report = (rect: object) => mocks.events.get('desktop-assistant:hit-regions')!(frame(t.panel), [rect]);
    report(orb);
    const id = t.say('mute me in the call and leave it');
    expect(t.panel.setBounds).not.toHaveBeenCalled();
    t.tell({ phase: 'task-offer', id, task: 'task-1', destinations: TO });
    const taller = t.panel.getBounds();
    const grew = taller.height - before.height;
    expect(grew).toBeGreaterThan(0);
    expect(taller).toEqual({ ...before, y: before.y - grew, height: before.height + grew });
    // The glass behind the orb is placed from the window's top, which has just moved.
    expect(mocks.glass).toHaveBeenLastCalledWith(expect.anything(), { ...orb, top: orb.top + grew, bottom: orb.bottom + grew });
    t.press('reject', (t.state() as Extract<AssistantPanelState, { phase: 'preview' }>).token);
    expect(t.panel.getBounds()).toEqual(before);
    expect(mocks.glass).toHaveBeenLastCalledWith(expect.anything(), orb);
    t.say('what time is it');
    expect(t.panel.setBounds).toHaveBeenCalledTimes(2);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => unknown]>([
    ['Turn on', t => t.press('approve', (t.state() as Extract<AssistantPanelState, { phase: 'preview' }>).token)],
    ['45 seconds without an answer', () => vi.advanceTimersByTimeAsync(45_000)],
  ])('gets its usual size back after %s', async (_name, end) => {
    const t = setup('off');
    const before = t.panel.getBounds();
    const id = t.say('mute me in the call and leave it');
    t.tell({ phase: 'task-offer', id, task: 'task-1', destinations: TO });
    expect(t.panel.getBounds().height).toBeGreaterThan(before.height);
    await end(t);
    expect(t.panel.getBounds()).toEqual(before);
  });

  it('keeps the size for a step card', async () => {
    const t = setup();
    await t.begin();
    await t.decide({ action: 'click', element: 'e2' });
    expect(t.state()).toMatchObject({ phase: 'preview', agent: { kind: 'step' } });
    expect(t.panel.setBounds).not.toHaveBeenCalled();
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
    await t.showGlow();
    const signal = t.driver.act.mock.calls[0][2];
    expect(signal.aborted).toBe(false);
    act(t);
    expect(signal.aborted).toBe(true);
    expect(t.controller.isActive()).toBe(open);
    expect(windows.at(-1)!.destroyed).toBe(true);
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
      ['shows a card', async t => { await t.begin(); await t.decide({ action: 'click', element: 'e2' }); await t.showGlow(); }],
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
      await t.showGlow();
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
    expect(t.state()).toMatchObject({ phase: 'preview' });
    await vi.advanceTimersByTimeAsync(17_900);
    expect(t.state()).toMatchObject({ phase: 'preview' });
    await vi.advanceTimersByTimeAsync(100);
    expect(t.state()).toMatchObject({ phase: 'starting', message: 'Command review expired. Ask again to run it.' });
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['Esc', t => t.controller.stopTask()],
    ['Stop', t => t.press('stop-task')],
    ['the setting going off', t => t.tell({ phase: 'agent-setting', on: false })],
    ['the owner page reloading', t => { t.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }); }],
  ])('%s while “Turn on” is being saved starts nothing, even if the confirmation still comes', async (_name, act) => {
    const t = setup('off');
    const id = t.say('mute me in the call and leave it');
    t.tell({ phase: 'task-offer', id, task: 'task-1', destinations: TO });
    t.press('approve', (t.state() as { token: string }).token);
    const [{ nonce }] = t.of('enable-agent');
    act(t);
    expect(t.of('agent-end').length + Number(!t.controller.isActive())).toBeGreaterThan(0);
    t.tell({ phase: 'agent-setting', on: true, destinations: TO, confirms: nonce });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(t.driver.observe).not.toHaveBeenCalled();
    expect(t.of('agent-step')).toEqual([]);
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
