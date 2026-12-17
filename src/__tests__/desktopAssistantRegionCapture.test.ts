import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDesktopAssistantRegion } from '../../electron/desktopAssistantRegion';
import { assistantRegionPixelCrop } from '../../electron/desktopAssistantRegionGeometry';
import type { AssistantRegionPreview } from '../../electron/desktopAssistantProtocol';

type IPC = (event: unknown, ...args: unknown[]) => unknown;
const mock = vi.hoisted(() => ({ ipc: new Map<string, IPC>(), sources: vi.fn(), displays: vi.fn() }));
const display = { id: 23, bounds: { x: -400, y: 50, width: 400, height: 300 }, scaleFactor: 1.5 };
const selected = { left: 200.2, top: 150.2, right: 220.9, bottom: 174.8 };
const previewPixels = Buffer.from('synthetic bottom-right quadrant');
let win: FakeWindow;
class FakeWindow extends EventEmitter {
  visible = false;
  gone = false;
  webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler: vi.fn() });
  isDestroyed() { return this.gone; }
  isVisible() { return this.visible; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  destroy() { this.gone = true; this.visible = false; this.emit('closed'); }
  getContentBounds() { return display.bounds; }
  async loadFile() {}
}
vi.mock('electron', () => ({
  BrowserWindow: function () { win = new FakeWindow(); return win; },
  desktopCapturer: { getSources: mock.sources },
  ipcMain: { handle: (name: string, cb: IPC) => mock.ipc.set(name, cb) },
  screen: {
    getCursorScreenPoint: () => ({ x: -300, y: 75 }),
    getDisplayNearestPoint: () => display,
    getAllDisplays: mock.displays,
    on: vi.fn(),
  },
}));
let region: ReturnType<typeof createDesktopAssistantRegion>;
const receive = (name: string, ...input: unknown[]) => mock.ipc.get('assistant-region:' + name)!(
  { sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...input);
function begin() {
  const callbacks = { send: vi.fn(), dismiss: vi.fn(), cancelSession: vi.fn() };
  region.show('OpenAI', callbacks);
  expect(receive('ready')).toEqual({ destination: 'OpenAI' });
  return callbacks;
}
function thumbnail() {
  const crop = vi.fn((rect: { x: number; y: number; width: number; height: number }) => ({
    getSize: () => ({ width: rect.width, height: rect.height }),
    isEmpty: () => false,
    toPNG: () => rect.x >= 300 && rect.y >= 225 ? previewPixels : Buffer.from('wrong quadrant'),
  }));
  return { isEmpty: () => false, getSize: () => ({ width: 600, height: 450 }), crop };
}
async function capture() {
  const pending = receive('capture', selected) as Promise<AssistantRegionPreview | null>;
  await vi.advanceTimersByTimeAsync(100);
  return pending;
}
beforeEach(() => {
  vi.useFakeTimers();
  mock.ipc.clear();
  mock.displays.mockReset().mockReturnValue([display]);
  mock.sources.mockReset();
  region = createDesktopAssistantRegion(false);
  region.install();
});
afterEach(() => { region.close(); vi.useRealTimers(); });

it('rounds high DPI inward and rejects out-of-bounds selections or a letterboxed source', () => {
  expect(assistantRegionPixelCrop(selected, display.bounds, { width: 600, height: 450 }))
    .toEqual({ x: 301, y: 226, width: 30, height: 36 });
  expect(assistantRegionPixelCrop({ ...selected, left: -1 }, display.bounds, { width: 600, height: 450 })).toBeNull();
  expect(assistantRegionPixelCrop(selected, display.bounds, { width: 600, height: 400 })).toBeNull();
});

it('matches display ID, previews only the crop, then sends those exact bytes once', async () => {
  const callbacks = begin();
  const wrong = thumbnail();
  const right = thumbnail();
  mock.sources.mockResolvedValue([{ display_id: '88', thumbnail: wrong }, { display_id: '23', thumbnail: right }]);
  const preview = await capture();
  expect(wrong.crop).not.toHaveBeenCalled();
  expect(right.crop).toHaveBeenCalledExactlyOnceWith({ x: 301, y: 226, width: 30, height: 36 });
  expect(preview).toMatchObject({ dataUrl: 'data:image/png;base64,' + previewPixels.toString('base64'), width: 30, height: 36 });
  expect(callbacks.send).not.toHaveBeenCalled();
  expect(receive('send', 'wrong token', 'Question')).toBe(false);
  expect(receive('send', preview?.token, '   ')).toBe(false);
  expect(mock.ipc.get('assistant-region:send')!({ sender: win.webContents, senderFrame: {} }, preview?.token, 'Question')).toBe(false);
  expect(receive('send', preview?.token, ' Question ')).toBe(true);
  expect(receive('send', preview?.token, 'Question')).toBe(false);
  expect(callbacks.send).toHaveBeenCalledExactlyOnceWith('Question', preview?.dataUrl);
});

it('discards the preview on cancel, and never sends its bytes', async () => {
  const callbacks = begin();
  mock.sources.mockResolvedValue([{ display_id: '23', thumbnail: thumbnail() }]);
  const preview = await capture();
  expect(preview).not.toBeNull();
  receive('cancel', false);
  expect(callbacks.dismiss).toHaveBeenCalledOnce();
  expect(receive('send', preview?.token, 'Question')).toBe(false);
  expect(callbacks.send).not.toHaveBeenCalled();
});

it('does not substitute another monitor, or use a display that changed mid-capture', async () => {
  const callbacks = begin();
  const wrong = thumbnail();
  mock.sources.mockResolvedValueOnce([{ display_id: '88', thumbnail: wrong }]);
  expect(await capture()).toBeNull();
  expect(wrong.crop).not.toHaveBeenCalled();
  const stale = thumbnail();
  mock.sources.mockImplementationOnce(async () => {
    mock.displays.mockReturnValue([{ ...display, scaleFactor: 2 }]);
    return [{ display_id: '23', thumbnail: stale }];
  });
  expect(await capture()).toBeNull();
  expect(stale.crop).not.toHaveBeenCalled();
  expect(callbacks.send).not.toHaveBeenCalled();
});

