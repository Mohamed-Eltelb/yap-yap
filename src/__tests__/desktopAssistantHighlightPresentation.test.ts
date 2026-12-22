import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDesktopAssistant } from '../../electron/desktopAssistant';
import type { ScreenScene } from '../../electron/desktopAssistantBlocksLayout';
import type { AssistantPanelState } from '../../electron/desktopAssistantProtocol';

type Ipc = (event: unknown, ...args: unknown[]) => unknown;
const mocks = vi.hoisted(() => ({
  calls: new Map<string, Ipc>(),
  events: new Map<string, Ipc>(),
  foreground: vi.fn(),
  bounds: vi.fn(),
  windowFrame: vi.fn(() => ({ left: 0, top: 0, right: 800, bottom: 600 })),
  list: vi.fn(),
  crop: vi.fn(),
  run: vi.fn(),
  registered: vi.fn(async () => [] as unknown[]),
  programs: vi.fn(async () => [{ name: 'Mozilla Firefox (x64 en-US)', version: '162.0.1' }, { name: 'Discord', version: '1.0.9274' }]),
  classic: { prepareOpen: vi.fn(), eligibleLabels: vi.fn() },
}));
const screenBounds = { x: 0, y: 0, width: 1440, height: 900 };
const windows: TestWindow[] = [];
let failHighlightLoad = false;
let boundsOverride: { x: number; y: number; width: number; height: number } | undefined;
let dipScale = 1;
class TestWindow extends EventEmitter {
  visible = false;
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    isDestroyed: () => this.destroyed,
  });
  constructor(readonly title: string, readonly options: Record<string, unknown> = {}) { super(); }
  getBounds() {
    const { x = 0, y = 0, width = 800, height = 600 } = this.options as Partial<Record<'x' | 'y' | 'width' | 'height', number>>;
    // Like Electron, ignore any non-integer bound and fall back to the default.
    // At 125% Windows also pads small frameless windows by about 5px.
    return boundsOverride ?? {
      x: Number.isInteger(x) ? x : 0, y: Number.isInteger(y) ? y : 0,
      width: Number.isInteger(width) ? width + 5 : 800, height: Number.isInteger(height) ? height + 5 : 600,
    };
  }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  show() { this.showInactive(); }
  showInactive() { this.visible = true; this.emit('show'); }
  hide() { this.visible = false; this.emit('hide'); }
  destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
  ignoresMouse = false;
  setIgnoreMouseEvents(ignore: boolean) { this.ignoresMouse = ignore; }
  moveTop() {}
  getContentBounds() { return screenBounds; }
  getNativeWindowHandle() { return Buffer.from('6500000000000000', 'hex'); }
  async loadFile() {
    if (failHighlightLoad && this.title === 'Yap Yap On Screen') throw new Error('fixture load failed');
  }
}

vi.mock('electron', () => ({
  app: { on: vi.fn(), isPackaged: false, getPath: () => 'C:\\Users\\Example\\AppData\\Roaming' },
  BrowserWindow: function (options: { title: string }) {
    const window = new TestWindow(options.title, options);
    windows.push(window);
    return window;
  },
  ipcMain: {
    handle: (name: string, cb: Ipc) => mocks.calls.set(name, cb),
    on: (name: string, cb: Ipc) => mocks.events.set(name, cb),
  },
  screen: {
    on: vi.fn(),
    getCursorScreenPoint: () => ({ x: 200, y: 200 }),
    getDisplayNearestPoint: () => ({ id: 1, bounds: screenBounds, workArea: screenBounds }),
    getDisplayMatching: () => ({ id: 1, bounds: screenBounds, workArea: screenBounds }),
    screenToDipPoint: (point: { x: number; y: number }) => ({ x: point.x / dipScale, y: point.y / dipScale }),
  },
  powerMonitor: { on: vi.fn() },
  globalShortcut: {},
  shell: {},
  clipboard: {},
}));
vi.mock('../../electron/desktopAssistantHighlight', () => ({ findDesktopAssistantHighlight: mocks.bounds, listDesktopAssistantControls: mocks.list }));
vi.mock('../../electron/desktopAssistantShell', async importOriginal => ({
  ...await importOriginal<typeof import('../../electron/desktopAssistantShell')>(), runDesktopAssistantCommand: mocks.run,
}));
vi.mock('../../electron/desktopAssistantWindowsInventory', async importOriginal => ({
  ...await importOriginal<typeof import('../../electron/desktopAssistantWindowsInventory')>(), readRegisteredDesktopAssistantApps: mocks.registered,
}));
vi.mock('../../electron/desktopAssistantAppCatalog', async importOriginal => ({
  ...await importOriginal<typeof import('../../electron/desktopAssistantAppCatalog')>(), createDesktopAssistantAppCatalog: () => mocks.classic,
}));
vi.mock('../../electron/desktopAssistantAppVersions', async importOriginal => ({
  ...await importOriginal<typeof import('../../electron/desktopAssistantAppVersions')>(), readInstalledPrograms: mocks.programs,
}));
vi.mock('../../electron/desktopAssistantScreenCrop', () => ({ captureScreenArea: mocks.crop }));
vi.mock('../../electron/win32', () => ({ foregroundWindow: mocks.foreground, windowFrame: mocks.windowFrame }));
vi.mock('../../electron/desktopAssistantPointer', () => ({ createAssistantPointer: () => ({ show: vi.fn(), recover: vi.fn() }) }));
vi.mock('../../electron/windowFocus', () => ({ nativeWindowId: () => '101' }));
vi.mock('../../electron/desktopAssistantGlass', () => ({ clearDesktopAssistantGlass: vi.fn(), setDesktopAssistantGlass: vi.fn() }));

const frame = (win: TestWindow, senderFrame = win.webContents.mainFrame) => ({ sender: win.webContents, senderFrame });
const invoke = (name: string, win: TestWindow) => mocks.calls.get(name)!(frame(win));
const send = (name: string, win: TestWindow, ...args: unknown[]) => mocks.events.get(name)!(frame(win), ...args);
const drawn = (win: TestWindow) => invoke('assistant-blocks:ready', win) as ScreenScene;
/** The page reports that the blocks and frames it was last given have been painted. */
const present = (win: TestWindow) => send('assistant-blocks:presented', win, drawn(win).turn);
const reply = (panel: TestWindow) => panel.webContents.send.mock.calls.filter(([name]) => name === 'desktop-assistant:panel-state')
  .map(([, state]) => (state as { message?: string }).message).filter(Boolean);
let dispose: (() => void) | undefined;

async function askForHighlight() {
  const owner = new TestWindow('owner');
  const controller = createDesktopAssistant({
    owner: () => owner as unknown as Electron.BrowserWindow,
    isDev: false,
    canStart: () => true,
    onActiveChange: vi.fn(),
  });
  dispose = controller.close;
  controller.install();
  send('desktop-assistant:owner-ready', owner);
  expect(invoke('desktop-assistant:start', owner)).toBe(true);
  const panel = windows[0];
  const { id } = invoke('desktop-assistant:panel-ready', panel) as AssistantPanelState;
  send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
  send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
  send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'Highlight the Save button.' });
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.bounds).toHaveBeenCalledExactlyOnceWith('999', 'Save button', expect.any(AbortSignal));
  return { owner, panel, highlight: windows[1], id };
}

describe.skipIf(process.platform !== 'win32')('Desktop Assistant native highlight presentation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    mocks.foreground.mockReset().mockReturnValue('999');
    mocks.bounds.mockReset().mockResolvedValue({ left: 150, top: 145, right: 210, bottom: 170 });
    windows.length = 0;
    failHighlightLoad = false;
    boundsOverride = undefined;
    dipScale = 1;
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  /** Nothing is drawn and the mouse goes through. It is not hidden: Windows gives it no more clicks after that. */
  const expectCleared = (window: TestWindow) => {
    expect(drawn(window)).toBeNull();
    expect(window.ignoresMouse).toBe(true);
    expect(window.isVisible()).toBe(true);
  };

  it('waits for a native visible overlay and its own renderer before reporting success', async () => {
    const { owner, panel, highlight } = await askForHighlight();
    expect(highlight.isVisible()).toBe(false);
    expect(reply(panel)).toEqual([]);
    expect(drawn(highlight).marks).toHaveLength(1);
    expect(highlight.isVisible()).toBe(true);
    expect(reply(panel)).toEqual([]);
    const { turn } = drawn(highlight);
    send('assistant-blocks:presented', owner, turn);
    mocks.events.get('assistant-blocks:presented')!(frame(highlight, {}), turn);
    send('assistant-blocks:presented', highlight, turn - 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel)).toEqual([]);

    present(highlight);
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel)).toEqual(['I highlighted the control.']);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(drawn(highlight).marks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(101);
    expectCleared(highlight);
  });

  it('rejects a paint acknowledgment if a different window became foreground', async () => {
    const { panel, highlight } = await askForHighlight();
    expect(drawn(highlight).marks).toHaveLength(1);
    mocks.foreground.mockReturnValue('1001');
    present(highlight);
    await vi.advanceTimersByTimeAsync(100);
    expectCleared(highlight);
    expect(reply(panel)).toEqual(['Keep the target window active, then try highlighting again.']);
  });

  it('does not report success if the renderer is visible but never presents the ring', async () => {
    const { panel, highlight } = await askForHighlight();
    expect(drawn(highlight).marks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(7999);
    expect(reply(panel)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(highlight.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual(['Could not show the highlight. Try again, or choose Mark screen.']);
  });

  it('reports a renderer load failure without saying that the highlight appeared', async () => {
    failHighlightLoad = true;
    const { panel, highlight } = await askForHighlight();
    expect(highlight.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual(['Could not show the highlight. Try again, or choose Mark screen.']);
  });

  it('honors Stop during startup and ignores a late acknowledgement', async () => {
    const { panel, highlight, id } = await askForHighlight();
    expect(drawn(highlight).marks).toHaveLength(1);
    const { turn } = drawn(highlight);
    send('desktop-assistant:control', panel, id, 'stop');
    send('assistant-blocks:presented', highlight, turn);
    await vi.advanceTimersByTimeAsync(0);
    expect(highlight.isDestroyed()).toBe(true);
    expect(panel.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual([]);
  });

  it('puts the frame around the control on a display at 125%', async () => {
    dipScale = 1.25;
    mocks.bounds.mockResolvedValue({ left: 94, top: 60, right: 135, bottom: 100 });
    const { highlight } = await askForHighlight();
    // The control is at 75.2–107.2 across and 48–79.2 down, and the frame is 6 outside it, on whole pixels.
    expect(drawn(highlight).marks[0].box).toEqual({ left: 69, top: 42, right: 115, bottom: 87 });
  });

  it('hides the frame while another window is in front, and drops it once its window moved', async () => {
    const { highlight } = await askForHighlight();
    present(highlight);
    await vi.advanceTimersByTimeAsync(0);
    mocks.foreground.mockReturnValue('1001');
    await vi.advanceTimersByTimeAsync(200);
    expect(drawn(highlight).marks).toHaveLength(0);
    mocks.foreground.mockReturnValue('999');
    await vi.advanceTimersByTimeAsync(200);
    expect(drawn(highlight).marks).toHaveLength(1);
    mocks.windowFrame.mockReturnValueOnce({ left: 9, top: 0, right: 809, bottom: 600 });
    await vi.advanceTimersByTimeAsync(300);
    expectCleared(highlight);
  });

  it('highlights the control the model names for a question like “where do I reload?”', async () => {
    const owner = new TestWindow('owner');
    const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn() });
    dispose = controller.close;
    controller.install();
    send('desktop-assistant:owner-ready', owner);
    invoke('desktop-assistant:start', owner);
    const { id } = invoke('desktop-assistant:panel-ready', windows[0]) as AssistantPanelState;
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'How do I reload this page?' });
    expect(mocks.bounds).not.toHaveBeenCalled();
    send('desktop-assistant:owner-update', owner, { phase: 'highlight', id, label: 'Reload' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.bounds).toHaveBeenCalledExactlyOnceWith('999', 'Reload', expect.any(AbortSignal));
  });

  it('refuses to claim a highlight when Windows places the ring somewhere else', async () => {
    boundsOverride = { x: 600, y: 150, width: 48, height: 600 };
    const { panel, highlight } = await askForHighlight();
    expect(highlight.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual(['Could not show the highlight. Try again, or choose Mark screen.']);
  });
});

describe.skipIf(process.platform !== 'win32')('Desktop Assistant: ask about a marked area by voice', () => {
  const ownerEvents = (owner: TestWindow) => owner.webContents.send.mock.calls
    .filter(([name]) => name === 'desktop-assistant:owner-event').map(([, event]) => event as { kind: string; [key: string]: unknown });
  const panelStates = (panel: TestWindow) => panel.webContents.send.mock.calls
    .filter(([name]) => name === 'desktop-assistant:panel-state').map(([, state]) => state as AssistantPanelState & { attachment?: unknown });

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    mocks.foreground.mockReset().mockReturnValue('999');
    mocks.crop.mockReset().mockResolvedValue({ png: 'data:image/png;base64,QUFB', thumb: 'data:image/png;base64,dA==' });
    windows.length = 0;
    boundsOverride = undefined;
    dipScale = 1;
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  async function markAndAsk() {
    const owner = new TestWindow('owner');
    const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn() });
    dispose = controller.close;
    controller.install();
    send('desktop-assistant:owner-ready', owner);
    invoke('desktop-assistant:start', owner);
    const panel = windows[0];
    const { id } = invoke('desktop-assistant:panel-ready', panel) as AssistantPanelState;
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'Draw on my screen' });
    const markupWindow = windows[1];
    expect(invoke('assistant-markup:ready', markupWindow)).toBe('draw');
    const asked = mocks.calls.get('assistant-markup:ask')!(frame(markupWindow), { left: 10, top: 20, right: 110, bottom: 90 }) as Promise<boolean>;
    await vi.advanceTimersByTimeAsync(100);
    expect(await asked).toBe(true);
    expect(mocks.crop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 1 }), { x: 10, y: 20, width: 100, height: 70 });
    expect(markupWindow.isDestroyed()).toBe(true);
    const turn = panelStates(panel).at(-1)!;
    expect(turn).toMatchObject({ phase: 'starting', attachment: { thumb: 'data:image/png;base64,dA==' } });
    expect(ownerEvents(owner).at(-1)).toEqual({ kind: 'start', id: turn.id, session: expect.any(String), image: true });
    return { owner, panel, id: turn.id };
  }

  it('sends the next spoken question with the area, to the model the panel named', async () => {
    const { owner, panel, id } = await markAndAsk();
    send('desktop-assistant:owner-update', owner, { phase: 'image-target', id, destination: 'OpenAI · gpt-4.1' });
    expect(panelStates(panel).at(-1)).toMatchObject({ attachment: { destination: 'OpenAI · gpt-4.1' } });
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'What does this error mean?' });
    expect(ownerEvents(owner).at(-1)).toEqual({ kind: 'ask-region', id, session: expect.any(String), question: 'What does this error mean?', pngDataUrl: 'data:image/png;base64,QUFB' });
    expect(panelStates(panel).at(-1)).toMatchObject({ phase: 'thinking', activity: 'answering' });
    expect(panelStates(panel).at(-1)).not.toHaveProperty('attachment');
    send('desktop-assistant:owner-update', owner, { phase: 'region-answered', id, text: 'It means the router rejected the password.' });
    expect(reply(panel).at(-1)).toBe('It means the router rejected the password.');
    expect(panelStates(panel).at(-1)).not.toHaveProperty('attachment');
  });

  it('never sends the area once removed, or when no image model is available', async () => {
    const { owner, panel, id } = await markAndAsk();
    send('desktop-assistant:owner-update', owner, { phase: 'image-target', id, destination: 'OpenAI · gpt-4.1' });
    send('desktop-assistant:control', panel, id, 'drop-attachment');
    expect(panelStates(panel).at(-1)).not.toHaveProperty('attachment.thumb');
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'What is this?' });
    expect(ownerEvents(owner).some(event => event.kind === 'ask-region')).toBe(false);
    expect(ownerEvents(owner).at(-1)).toMatchObject({ kind: 'ask', id });
  });

  it('drops the area and says why when the owner has no image model', async () => {
    const { owner, panel, id } = await markAndAsk();
    send('desktop-assistant:owner-update', owner, { phase: 'image-target', id, reason: 'Your AI model can’t read images.' });
    expect(panelStates(panel).at(-1)).toMatchObject({ message: 'Your AI model can’t read images.' });
    expect(panelStates(panel).at(-1)).not.toHaveProperty('attachment.thumb');
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'What is this?' });
    expect(ownerEvents(owner).some(event => event.kind === 'ask-region')).toBe(false);
  });
});

describe.skipIf(process.platform !== 'win32')('Desktop Assistant: commands the model proposes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    mocks.foreground.mockReset().mockReturnValue('999');
    failHighlightLoad = false;
    mocks.run.mockReset().mockResolvedValue({ output: 'IPv4 Address: 192.168.1.20', exitCode: 0, timedOut: false, truncated: false });
    windows.length = 0;
  });
  afterEach(() => {
    failHighlightLoad = false;
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  /** The command is written on the screen, and the assistant listens for the answer. */
  async function askedAloud(command: string, approval?: 'ask' | 'safe') {
    const { owner, panel } = await propose(command, approval, false);
    const screen = windows[1];
    const scene = drawn(screen);
    const events = (kind: string) => owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string; id?: string }).filter(event => event?.kind === kind);
    const starts = events('start').length;
    // Nothing is heard before the command can be read.
    expect(stateFor(panel).phase).toBe('thinking');
    present(screen);
    await vi.advanceTimersByTimeAsync(0);
    expect(events('start')).toHaveLength(starts + 1);
    const answer = async (text: string) => {
      const { id } = stateFor(panel);
      const tell = (update: object) => send('desktop-assistant:owner-update', owner, { id, ...update });
      tell({ phase: 'listening' });
      tell({ phase: 'thinking' });
      tell(text ? { phase: 'transcribed', text, approval: 'ask' } : { phase: 'empty-turn' });
      await vi.advanceTimersByTimeAsync(0);
    };
    return { owner, panel, screen, scene, events, answer };
  }

  it('writes a command on the screen beside the assistant, without buttons, and runs it on a spoken yes', async () => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    expect(t.scene.blocks).toMatchObject([{ title: 'Shall I run this PowerShell command?', code: 'Remove-Item C:/temp/old.log', text: expect.stringMatching(/may change your PC.*Say yes or no\./), near: expect.anything() }]);
    expect(stateFor(t.panel)).toMatchObject({ phase: 'starting', onScreen: true });
    expect(mocks.run).not.toHaveBeenCalled();
    await t.answer('Yes, go ahead.');
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith('Remove-Item C:/temp/old.log', expect.any(AbortSignal));
    expect(t.events('explain-command')).toMatchObject([{ request: 'What is my IP address?', id: stateFor(t.panel).id }]);
    expect(drawn(t.screen)).toBeNull();
    await t.answer('Yes');
    expect(mocks.run).toHaveBeenCalledOnce();
  });

  it('warns about nothing when a command only reads', async () => {
    expect((await askedAloud('ipconfig /all')).scene.blocks[0].text).toBe('Say yes or no.');
  });

  it.each(['No.', 'stop', "Don't run it", 'لا'])('runs nothing on “%s”', async words => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    await t.answer(words);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(reply(t.panel).at(-1)).toBe('Not run.');
    await t.answer('yes');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  const judged = async (t: Awaited<ReturnType<typeof askedAloud>>, verdict: string | undefined, words = '') => {
    send('desktop-assistant:owner-update', t.owner, { phase: 'answer-checked', id: stateFor(t.panel).id, ...(verdict ? { text: JSON.stringify({ verdict, words }) } : {}) });
    await vi.advanceTimersByTimeAsync(0);
  };

  it('lets a model read an answer that is more than a plain yes', async () => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    await t.answer('Yes, you can run it.');
    expect(t.events('check-answer')).toMatchObject([{ request: 'What is my IP address?', question: expect.stringContaining('Remove-Item C:/temp/old.log'), reply: 'Yes, you can run it.' }]);
    expect(mocks.run).not.toHaveBeenCalled();
    await judged(t, 'asked', 'Yes, you can run it');
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith('Remove-Item C:/temp/old.log', expect.any(AbortSignal));
    expect(t.events('explain-command')).toMatchObject([{ request: 'What is my IP address?' }]);
    await judged(t, 'asked', 'Yes, you can run it');
    expect(mocks.run).toHaveBeenCalledOnce();
  });

  it.each([['no answer', undefined, ''], ['an unsure one', 'unsure', ''], ['words the user did not say', 'asked', 'delete it']])('runs nothing on %s from the model', async (_name, verdict, words) => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    await t.answer('Well, you could run it I guess');
    await judged(t, verdict, words);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(t.events('ask')).toHaveLength(2);
  });

  it('runs nothing when the yes is understood too late', async () => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    const { id } = stateFor(t.panel);
    await t.answer('Yes, you can run it.');
    await vi.advanceTimersByTimeAsync(50_000);
    expect(reply(t.panel).at(-1)).toContain('expired');
    send('desktop-assistant:owner-update', t.owner, { phase: 'answer-checked', id, text: '{"verdict":"asked","words":"Yes, you can run it"}' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['Can you run it?', 'Yes, but wait until I close Discord', 'Yes, but only in Documents', 'ايوه بس في المستندات'])('takes “%s” for a new request, without asking a model', async words => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    await t.answer(words);
    expect(t.events('check-answer')).toEqual([]);
    expect(t.events('ask')).toHaveLength(2);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('takes anything else for a new request, and remembers what was asked', async () => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    await t.answer('Show me the file');
    await judged(t, 'not_asked');
    expect(mocks.run).not.toHaveBeenCalled();
    expect(t.events('ask')).toHaveLength(2);
    expect(t.events('remember').at(-1)).toMatchObject({ question: 'What is my IP address?', answer: expect.stringContaining('Remove-Item C:/temp/old.log') });
    // The new request has its own commands.
    send('desktop-assistant:owner-update', t.owner, { phase: 'propose-command', id: stateFor(t.panel).id, command: 'Get-Item C:/temp/old.log', approval: 'full' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith('Get-Item C:/temp/old.log', expect.any(AbortSignal));
  });

  it('stops waiting for a yes after a while, however often it listened again', async () => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    for (let i = 0; i < 40 && drawn(t.screen); i++) {
      await t.answer('');
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(reply(t.panel).at(-1)).toContain('expired');
    expect(drawn(t.screen)).toBeNull();
    await t.answer('yes');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('goes on listening when it heard nothing, and the X means no', async () => {
    const t = await askedAloud('Remove-Item C:/temp/old.log');
    await t.answer('');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stateFor(t.panel)).toMatchObject({ onScreen: true });
    expect(drawn(t.screen).blocks).toHaveLength(1);
    send('assistant-blocks:dismiss', t.screen, t.scene.blocks[0].id);
    expect(reply(t.panel).at(-1)).toBe('Not run.');
    await t.answer('yes');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  /** Its window can't be loaded, so the question is asked on the card instead of aloud. */
  async function propose(command: string, approval?: 'ask' | 'safe' | 'full', card = true) {
    failHighlightLoad = card;
    const owner = new TestWindow('owner');
    const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn() });
    dispose = controller.close;
    controller.install();
    send('desktop-assistant:owner-ready', owner);
    invoke('desktop-assistant:start', owner);
    const panel = windows[0];
    const { id } = invoke('desktop-assistant:panel-ready', panel) as AssistantPanelState;
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'What is my IP address?', ...(approval ? { approval } : {}) });
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id, command, ...(approval ? { approval } : {}) });
    await vi.advanceTimersByTimeAsync(0);
    return { owner, panel, preview: stateFor(panel) as Extract<AssistantPanelState, { phase: 'preview' }> };
  }

  function stateFor(panel: TestWindow) {
    return panel.webContents.send.mock.calls.filter(([name]) => name === 'desktop-assistant:panel-state').at(-1)?.[1] as AssistantPanelState;
  }

  function speakAgain(owner: TestWindow, id: string, approval: 'ask' | 'safe' | 'full' = 'ask') {
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'What time is it here?', approval });
  }

  it('marks a command that is not read-only so the card can warn', async () => {
    expect((await propose('Remove-Item C:/temp/old.log')).preview).toMatchObject({ run: true, changes: true });
  });

  it('warns on a read-only command that contacts another computer', async () => {
    expect((await propose('nslookup data.example.com')).preview).toMatchObject({ run: true, changes: true });
  });

  it('shows the whole command, runs nothing until Run, and runs it once', async () => {
    const { owner, panel, preview } = await propose('ipconfig | Select-String IPv4');
    expect(preview).toMatchObject({ phase: 'preview', title: 'Run this PowerShell command', command: 'ipconfig | Select-String IPv4', run: true });
    // A read-only command carries no warning.
    expect(preview.changes).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.run).not.toHaveBeenCalled();
    send('desktop-assistant:control', panel, preview.id, 'approve', 'wrong token');
    expect(mocks.run).not.toHaveBeenCalled();
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith('ipconfig | Select-String IPv4', expect.any(AbortSignal));
    // The output goes back to the model to answer the question that was asked.
    const explain = owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string }).filter(event => event?.kind === 'explain-command');
    expect(explain).toEqual([{ kind: 'explain-command', id: preview.id, session: expect.any(String), request: 'What is my IP address?',
      steps: [{ command: 'ipconfig | Select-String IPv4', output: 'IPv4 Address: 192.168.1.20' }], fallback: 'IPv4 Address: 192.168.1.20', more: true }]);
    send('desktop-assistant:owner-update', owner, { phase: 'answered', id: preview.id, text: 'Your IP address is 192.168.1.20.' });
    expect(reply(panel).at(-1)).toBe('Your IP address is 192.168.1.20.');
  });

  it('lets the model run a few more commands, each approved, then stops offering more', async () => {
    const { owner, panel, preview } = await propose('Get-Item C:/Typeless');
    const id = preview.id;
    const explains = () => owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string; more?: boolean; steps?: { command: string }[] })
      .filter(event => event?.kind === 'explain-command');
    let token = preview.token;
    for (let step = 1; step <= 4; step++) {
      send('desktop-assistant:control', panel, id, 'approve', token);
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.run).toHaveBeenCalledTimes(step);
      expect(explains().at(-1)?.more).toBe(step < 4);
      // Each follow-up sees every command tried so far, so it does not repeat one that missed.
      expect(explains().at(-1)?.steps?.map(({ command }) => command))
        .toEqual(['Get-Item C:/Typeless', ...Array.from({ length: step - 1 }, (_, index) => `Get-ChildItem step${index + 1}`)]);
      if (step === 4) break;
      send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id, command: `Get-ChildItem step${step}` });
      await vi.advanceTimersByTimeAsync(0);
      const state = panel.webContents.send.mock.calls.at(-1)?.[1] as Extract<AssistantPanelState, { phase: 'preview' }>;
      expect(state).toMatchObject({ phase: 'preview', command: `Get-ChildItem step${step}`, run: true });
      token = state.token;
    }
    send('desktop-assistant:owner-update', owner, { phase: 'answered', id, text: 'Typeless is in AppData.' });
    expect(reply(panel).at(-1)).toBe('Typeless is in AppData.');
  });

  it.each([
    ['safe', 'ipconfig /all', true],
    ['safe', 'Get-Content C:/Users/me/notes.txt', false],
    ['safe', 'Remove-Item C:/temp/x.txt', false],
    ['full', 'ipconfig /all', true],
    ['full', 'Remove-Item C:/temp/x.txt', true],
    ['ask', 'ipconfig /all', false],
    [undefined, 'ipconfig /all', false],
  ] as const)('with approval %s, "%s" runs without asking: %s', async (approval, command, runs) => {
    const { panel } = await propose(command, approval);
    await vi.advanceTimersByTimeAsync(0);
    const states = panel.webContents.send.mock.calls.filter(([name]) => name === 'desktop-assistant:panel-state').map(([, state]) => state as AssistantPanelState);
    expect(states.some(state => state.phase === 'preview')).toBe(!runs);
    if (runs) {
      // Only Approve for me goes through the re-checked, system-modules-only run.
      if (approval === 'safe') expect(mocks.run).toHaveBeenCalledExactlyOnceWith(command, expect.any(AbortSignal), { vettedOnly: true });
      else expect(mocks.run).toHaveBeenCalledExactlyOnceWith(command, expect.any(AbortSignal));
      expect(states).toContainEqual(expect.objectContaining({ phase: 'thinking', activity: 'running', targetLabel: command }));
    } else expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['ask', 'safe', 'full'] as const)('enforces four dispatches for %s even after a timeout and an exit error', async approval => {
    mocks.run.mockResolvedValueOnce({ output: 'Timed out', exitCode: null, timedOut: true, truncated: false })
      .mockResolvedValueOnce({ output: 'Not available', exitCode: 2, timedOut: false, truncated: false });
    const { owner, panel, preview } = await propose('Get-Date', approval);
    const id = preview.id;
    const commands = ['Get-Date', 'Get-Culture', 'Get-TimeZone', 'Get-UICulture'];
    for (const [index, command] of commands.entries()) {
      if (index > 0) send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id, command, approval });
      await vi.advanceTimersByTimeAsync(0);
      const state = stateFor(panel);
      if (state.phase === 'preview') send('desktop-assistant:control', panel, id, 'approve', state.token);
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.run).toHaveBeenCalledTimes(index + 1);
    }
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id, command: 'Get-Location', approval });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledTimes(4);
    expect(stateFor(panel)).toMatchObject({ phase: 'starting' });
    expect(reply(panel).at(-1)).toContain('Reached the four-command limit');
    expect(reply(panel).at(-1)).toContain('IPv4 Address');

    const next = stateFor(panel).id;
    expect(next).not.toBe(id);
    speakAgain(owner, next, approval);
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id: next, command: 'Get-Date', approval });
    await vi.advanceTimersByTimeAsync(0);
    const state = stateFor(panel);
    if (state.phase === 'preview') send('desktop-assistant:control', panel, next, 'approve', state.token);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledTimes(5);
  });

  it('stops a duplicate fixed check with different case and outer whitespace and retains the earlier result', async () => {
    const { owner, panel, preview } = await propose('Get-Date', 'safe');
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith('Get-Date', expect.any(AbortSignal), { vettedOnly: true });
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id: preview.id, command: '  \r\nGET-date\t ', approval: 'full' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(reply(panel).at(-1)).toContain('I already tried that command');
    expect(reply(panel).at(-1)).toContain('IPv4 Address');
  });

  it('stops case and outer-space variants of a vetted check without repeating the command', async () => {
    const command = '$PSVersionTable.PSVersion';
    const { owner, panel, preview } = await propose(command);
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    await vi.advanceTimersByTimeAsync(0);
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id: preview.id,
      command: '   $psversiontable.PsVersion   ', approval: 'full' });
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel).at(-1)).toContain('I already tried that command');
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith(command, expect.any(AbortSignal));
  });

  it('requires the exact review token for a command that can change the PC in Approve for me', async () => {
    const command = 'Stop-Process -Name notepad';
    const { panel, preview } = await propose(command, 'safe');
    expect(preview).toMatchObject({ phase: 'preview', changes: true, command });
    send('desktop-assistant:control', panel, preview.id, 'approve', 'wrong token');
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).not.toHaveBeenCalled();
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith(command, expect.any(AbortSignal));
  });

  it('does not conflate different spaces or spelling inside a quoted literal', async () => {
    const { owner, panel, preview } = await propose("Get-Item 'C:/Folder A'");
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    await vi.advanceTimersByTimeAsync(0);
    const command = "Get-Item 'C:/folder  A'";
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id: preview.id, command });
    await vi.advanceTimersByTimeAsync(0);
    const state = stateFor(panel);
    expect(state).toMatchObject({ phase: 'preview', command });
    if (state.phase !== 'preview') throw new Error('Expected review');
    send('desktop-assistant:control', panel, state.id, 'approve', state.token);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run.mock.calls.map(([value]) => value)).toEqual([preview.command, command]);
  });

  it('does not accept another proposal for the failed question after a rejected spawn', async () => {
    mocks.run.mockRejectedValueOnce(new Error('Synthetic spawn failure'));
    const { owner, panel, preview } = await propose('Get-Date');
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    await vi.advanceTimersByTimeAsync(0);
    expect(stateFor(panel)).toMatchObject({ phase: 'starting' });
    expect(reply(panel).at(-1)).toContain('run that command');
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id: preview.id, command: 'Get-Date', approval: 'full' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it('stops an active command and discards its late completion and any stale next proposal', async () => {
    const result = { output: 'late stale output', exitCode: 0, timedOut: false, truncated: false };
    let finish!: (value: typeof result) => void;
    mocks.run.mockImplementationOnce(() => new Promise<typeof result>(resolve => { finish = resolve; }));
    const { owner, panel, preview } = await propose('Get-Date');
    send('desktop-assistant:control', panel, preview.id, 'approve', preview.token);
    const signal = mocks.run.mock.calls[0]?.[1] as AbortSignal;
    send('desktop-assistant:control', panel, preview.id, 'stop');
    expect(signal.aborted).toBe(true);

    expect(invoke('desktop-assistant:start', owner)).toBe(true);
    const fresh = windows.at(-1)!;
    const { id } = invoke('desktop-assistant:panel-ready', fresh) as AssistantPanelState;
    speakAgain(owner, id, 'safe');
    finish(result);
    await vi.advanceTimersByTimeAsync(0);
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id: preview.id, command: 'Get-Date', approval: 'safe' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(owner.webContents.send.mock.calls.map(([, event]) => event)).not.toContainEqual(expect.objectContaining({ kind: 'explain-command' }));
    send('desktop-assistant:owner-update', owner, { phase: 'propose-command', id, command: 'Get-Date', approval: 'safe' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).toHaveBeenCalledTimes(2);
  });

  it('never runs a rejected or expired command', async () => {
    const first = await propose('whoami');
    send('desktop-assistant:control', first.panel, first.preview.id, 'reject', first.preview.token);
    expect(reply(first.panel).at(-1)).toBe('Not run.');
    dispose?.();
    windows.length = 0;
    const second = await propose('whoami');
    await vi.advanceTimersByTimeAsync(44_000);
    expect(second.panel.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({ phase: 'preview' });
    await vi.advanceTimersByTimeAsync(1_000);
    send('desktop-assistant:control', second.panel, second.preview.id, 'approve', second.preview.token);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('refuses a command with hidden characters instead of showing it', async () => {
    const { panel } = await propose('del\u202e important.txt');
    expect(mocks.run).not.toHaveBeenCalled();
    expect(reply(panel).at(-1)).toBe('I couldn’t show that command clearly, so it won’t run. Ask for a shorter, plain command.');
  });
});

describe.skipIf(process.platform !== 'win32')('Desktop Assistant: opening an app by a loose name', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    mocks.foreground.mockReset().mockReturnValue('999');
    mocks.registered.mockReset().mockResolvedValue([]);
    mocks.classic.prepareOpen.mockReset().mockResolvedValue({ status: 'not-found' });
    mocks.classic.eligibleLabels.mockReset().mockResolvedValue({ labels: ['Comet', 'Visual Studio Code'], complete: true });
    windows.length = 0;
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  function say(text: string) {
    const owner = new TestWindow('owner');
    const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn() });
    dispose = controller.close;
    controller.install();
    send('desktop-assistant:owner-ready', owner);
    invoke('desktop-assistant:start', owner);
    const panel = windows[0];
    const { id } = invoke('desktop-assistant:panel-ready', panel) as AssistantPanelState;
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text });
    const asks = () => owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string })
      .filter(event => event?.kind === 'ask');
    return { owner, panel, id, asks };
  }

  it.each(['safe', 'full', 'ask'] as const)('with commands set to %s, a loose name opens without a card', async approval => {
    const launch = vi.fn(async () => ({ ok: true }));
    mocks.classic.prepareOpen.mockImplementation(async (name: string) => name === 'Comet'
      ? { status: 'ready', label: 'Comet', launch } : { status: 'not-found' });
    const owner = new TestWindow('owner');
    const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn() });
    dispose = controller.close;
    controller.install();
    send('desktop-assistant:owner-ready', owner);
    invoke('desktop-assistant:start', owner);
    const panel = windows[0];
    const { id } = invoke('desktop-assistant:panel-ready', panel) as AssistantPanelState;
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text: 'Open Comet browser', approval });
    await vi.advanceTimersByTimeAsync(0);
    const states = panel.webContents.send.mock.calls.map(([, state]) => state as AssistantPanelState);
    expect(states.some(state => state.phase === 'preview')).toBe(false);
    expect(launch).toHaveBeenCalledOnce();
  });

  it('asks the model to correct a name nothing matches, and does not ask twice', async () => {
    const { owner, panel, id, asks } = say('Open vs code');
    await vi.advanceTimersByTimeAsync(0);
    expect(asks()).toEqual([{ kind: 'ask', id, appNotFound: true }]);
    send('desktop-assistant:owner-update', owner, { phase: 'propose-app', id, name: 'Visual Studio Codium' });
    await vi.advanceTimersByTimeAsync(0);
    expect(asks()).toHaveLength(1);
    expect(reply(panel).at(-1)).toBe('I couldn’t find an installed app called “visual studio codium”. Say “list my apps” to see what I can open.');
  });
  it.each([
    ['Is Wispr Flow installed?', 'Yes, Wispr Flow is installed. Say “Open Wispr Flow” to open it.'],
    ['Is Whisper Flow installed?', 'Yes, Wispr Flow is installed. Say “Open Wispr Flow” to open it.'],
    ['Do I have Typless?', 'Yes, Typeless is installed. Say “Open Typeless” to open it.'],
  ])('answers "%s" from the app list, without the model or a command', async (said, answer) => {
    mocks.classic.eligibleLabels.mockResolvedValue({ labels: ['Comet', 'Wispr Flow'], complete: true });
    mocks.registered.mockResolvedValue([{ label: 'Typeless' }]);
    const { panel, asks } = say(said);
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel).at(-1)).toBe(answer);
    expect(asks()).toEqual([]);
  });

  it('answers "is it up to date" from the installed version Windows reports, leaving only the latest release to the model', async () => {
    const { owner, panel, id, asks } = say('Is my Firefox up to date?');
    await vi.advanceTimersByTimeAsync(0);
    const explain = owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string }).filter(event => event?.kind === 'explain-command');
    expect(explain).toEqual([{ kind: 'explain-command', id, session: expect.any(String), request: 'Is my Firefox up to date?', more: false,
      fallback: 'Mozilla Firefox 162.0.1 is installed. I couldn’t check the latest release.',
      steps: [{ command: 'Yap Yap read Windows’ list of installed programs', output: 'Mozilla Firefox (x64 en-US): 162.0.1' }] }]);
    expect(asks()).toEqual([]);
    send('desktop-assistant:owner-update', owner, { phase: 'answered', id, text: 'Yes, Firefox 162.0.1 is the latest release.' });
    expect(reply(panel).at(-1)).toBe('Yes, Firefox 162.0.1 is the latest release.');
  });

  it.each(['Is Tavlis installed?', 'Is Tavlis up to date?', 'What is the version of the Nightly one?'])(
    'hands "%s" to the model when Windows lists no such app, as a follow-up may name it indirectly', async said => {
      const { panel, id, asks } = say(said);
      await vi.advanceTimersByTimeAsync(0);
      expect(asks()).toEqual([{ kind: 'ask', id }]);
      expect(reply(panel).at(-1) ?? '').not.toContain('I couldn’t find');
    });
});

describe.skipIf(process.platform !== 'win32')('Desktop Assistant: highlighting a control by description', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.calls.clear();
    mocks.events.clear();
    mocks.foreground.mockReset().mockReturnValue('999');
    mocks.bounds.mockReset().mockImplementation(async (_hwnd: string, label: string) =>
      label === 'Disconnect' ? { left: 150, top: 145, right: 210, bottom: 170, matches: 2 } : undefined);
    mocks.list.mockReset().mockResolvedValue({ title: 'Voice call - Discord', names: ['Mute', 'Deafen', 'Disconnect'], kinds: ['Button', 'Button', 'Button'] });
    windows.length = 0;
    boundsOverride = undefined;
    dipScale = 1;
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  function ask(text: string) {
    const owner = new TestWindow('owner');
    const controller = createDesktopAssistant({ owner: () => owner as unknown as Electron.BrowserWindow, isDev: false, canStart: () => true, onActiveChange: vi.fn() });
    dispose = controller.close;
    controller.install();
    send('desktop-assistant:owner-ready', owner);
    invoke('desktop-assistant:start', owner);
    const panel = windows[0];
    const { id } = invoke('desktop-assistant:panel-ready', panel) as AssistantPanelState;
    send('desktop-assistant:owner-update', owner, { phase: 'listening', id });
    send('desktop-assistant:owner-update', owner, { phase: 'thinking', id });
    send('desktop-assistant:owner-update', owner, { phase: 'transcribed', id, text });
    const picks = () => owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string })
      .filter(event => event?.kind === 'pick-control');
    return { owner, panel, id, picks };
  }

  it('lets the model pick the control the user described from what the window shows', async () => {
    const { owner, panel, id, picks } = ask('Highlight the button that ends the Discord call');
    send('desktop-assistant:owner-update', owner, { phase: 'highlight', id, label: 'End call' });
    await vi.advanceTimersByTimeAsync(0);
    expect(picks()).toEqual([{ kind: 'pick-control', id, session: expect.any(String),
      request: 'Highlight the button that ends the Discord call', window: 'Voice call - Discord', names: ['Mute', 'Deafen', 'Disconnect'], kinds: ['Button', 'Button', 'Button'] }]);
    send('desktop-assistant:owner-update', owner, { phase: 'picked-control', id, name: 'Disconnect' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.bounds).toHaveBeenLastCalledWith('999', 'Disconnect', expect.any(AbortSignal));
    const highlight = windows[1];
    expect(drawn(highlight).marks).toHaveLength(1);
    present(highlight);
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel).at(-1)).toBe('I highlighted “Disconnect”. There are 2 with that name; this is one of them.');
    // The outcome joins the follow-up history, so "highlight it again" knows what "it" is.
    expect(owner.webContents.send.mock.calls.map(([, event]) => event as { kind?: string }).filter(event => event?.kind === 'remember'))
      .toEqual([{ kind: 'remember', session: expect.any(String), question: 'Highlight the button that ends the Discord call',
        answer: 'I highlighted “Disconnect”. There are 2 with that name; this is one of them.' }]);
  });

  it('ignores a pick that is not one of the window’s controls', async () => {
    const { owner, panel, id } = ask('Highlight the button that ends the Discord call');
    send('desktop-assistant:owner-update', owner, { phase: 'highlight', id, label: 'End call' });
    await vi.advanceTimersByTimeAsync(0);
    send('desktop-assistant:owner-update', owner, { phase: 'picked-control', id, name: 'Delete server' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.bounds).not.toHaveBeenCalledWith('999', 'Delete server', expect.anything());
    expect(reply(panel).at(-1)).toBe('I couldn’t find that control in Voice call - Discord. Try the label shown on screen, or choose Mark screen.');
  });

  it('searches the app you were in when the assistant panel has focus', async () => {
    const { owner, id } = ask('How do I leave this call?');
    await vi.advanceTimersByTimeAsync(0);
    mocks.bounds.mockClear();
    mocks.foreground.mockReturnValue('101');
    send('desktop-assistant:owner-update', owner, { phase: 'highlight', id, label: 'Disconnect' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.bounds).toHaveBeenCalledWith('999', 'Disconnect', expect.any(AbortSignal));
  });
});
