import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDesktopAssistant } from '../../electron/desktopAssistant';
import type { AssistantPanelState } from '../../electron/desktopAssistantProtocol';

type Ipc = (event: unknown, ...args: unknown[]) => unknown;
const mocks = vi.hoisted(() => ({
  calls: new Map<string, Ipc>(),
  events: new Map<string, Ipc>(),
  foreground: vi.fn(),
  bounds: vi.fn(),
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
  destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
  setIgnoreMouseEvents() {}
  getContentBounds() { return screenBounds; }
  getNativeWindowHandle() { return Buffer.from('6500000000000000', 'hex'); }
  async loadFile() {
    if (failHighlightLoad && this.title === 'Yap Yap Screen Markup') throw new Error('fixture load failed');
  }
}

vi.mock('electron', () => ({
  app: { on: vi.fn(), isPackaged: false },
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
    screenToDipPoint: (point: { x: number; y: number }) => ({ x: point.x / dipScale, y: point.y / dipScale }),
  },
  powerMonitor: { on: vi.fn() },
  globalShortcut: {},
  shell: {},
  clipboard: {},
}));
vi.mock('../../electron/desktopAssistantHighlight', () => ({ findDesktopAssistantHighlight: mocks.bounds }));
vi.mock('../../electron/win32', () => ({ foregroundWindow: mocks.foreground }));
vi.mock('../../electron/windowFocus', () => ({ nativeWindowId: () => '101' }));
vi.mock('../../electron/desktopAssistantGlass', () => ({ clearDesktopAssistantGlass: vi.fn(), setDesktopAssistantGlass: vi.fn() }));

const frame = (win: TestWindow, senderFrame = win.webContents.mainFrame) => ({ sender: win.webContents, senderFrame });
const invoke = (name: string, win: TestWindow) => mocks.calls.get(name)!(frame(win));
const send = (name: string, win: TestWindow, ...args: unknown[]) => mocks.events.get(name)!(frame(win), ...args);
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

  it('waits for a native visible overlay and its own renderer before reporting success', async () => {
    const { owner, panel, highlight } = await askForHighlight();
    expect(highlight.isVisible()).toBe(false);
    expect(reply(panel)).toEqual([]);
    expect(invoke('assistant-markup:ready', highlight)).toBe('highlight');
    expect(highlight.isVisible()).toBe(true);
    expect(reply(panel)).toEqual([]);
    send('assistant-markup:highlight-presented', owner);
    mocks.events.get('assistant-markup:highlight-presented')!(frame(highlight, {}));
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel)).toEqual([]);

    send('assistant-markup:highlight-presented', highlight);
    await vi.advanceTimersByTimeAsync(0);
    expect(reply(panel)).toEqual(['I highlighted the control for a few seconds.']);
    await vi.advanceTimersByTimeAsync(5999);
    expect(highlight.isVisible()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(highlight.isDestroyed()).toBe(true);
  });

  it('rejects a paint acknowledgment if a different window became foreground', async () => {
    const { panel, highlight } = await askForHighlight();
    expect(invoke('assistant-markup:ready', highlight)).toBe('highlight');
    mocks.foreground.mockReturnValue('1001');
    send('assistant-markup:highlight-presented', highlight);
    await vi.advanceTimersByTimeAsync(0);
    expect(highlight.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual(['Keep the target window active, then try highlighting again.']);
  });

  it('does not report success if the renderer is visible but never presents the ring', async () => {
    const { panel, highlight } = await askForHighlight();
    expect(invoke('assistant-markup:ready', highlight)).toBe('highlight');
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
    expect(invoke('assistant-markup:ready', highlight)).toBe('highlight');
    send('desktop-assistant:control', panel, id, 'stop');
    send('assistant-markup:highlight-presented', highlight);
    await vi.advanceTimersByTimeAsync(0);
    expect(highlight.isDestroyed()).toBe(true);
    expect(panel.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual([]);
  });

  it('snaps fractional DIP bounds to whole pixels so Electron keeps the ring on the control', async () => {
    // A 125% display turns the probe's physical pixels into fractions; Electron ignores those.
    dipScale = 1.25;
    mocks.bounds.mockResolvedValue({ left: 94, top: 60, right: 135, bottom: 100 });
    const { highlight } = await askForHighlight();
    const { x, y, width, height } = highlight.options as Record<'x' | 'y' | 'width' | 'height', number>;
    expect([x, y, width, height].every(Number.isInteger)).toBe(true);
    expect(highlight.getBounds()).toMatchObject({ x, y });
    expect(x).toBeLessThanOrEqual(94 / 1.25 - 6);
    expect(height).toBeLessThan(80);
    expect(invoke('assistant-markup:ready', highlight)).toBe('highlight');
    const { ring, tip } = invoke('assistant-markup:layout', highlight) as { ring: { x: number; y: number; width: number; height: number }; tip: { x: number; y: number } };
    // The pointer rests inside the ring, on the control (screen 75–108 DIP wide, 48–80 tall).
    expect(tip.x + x).toBeGreaterThan(94 / 1.25);
    expect(tip.x + x).toBeLessThan(135 / 1.25);
    expect(tip.y + y).toBeGreaterThan(60 / 1.25);
    expect(tip.y + y).toBeLessThan(100 / 1.25);
    expect(tip.x).toBeGreaterThan(ring.x);
    expect(tip.y).toBeLessThan(ring.y + ring.height);
  });

  it('refuses to claim a highlight when Windows places the ring somewhere else', async () => {
    boundsOverride = { x: 600, y: 150, width: 48, height: 600 };
    const { panel, highlight } = await askForHighlight();
    expect(highlight.isDestroyed()).toBe(true);
    expect(reply(panel)).toEqual(['Could not show the highlight. Try again, or choose Mark screen.']);
  });
});
