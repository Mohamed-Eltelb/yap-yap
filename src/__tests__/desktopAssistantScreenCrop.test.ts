import { beforeEach, expect, it, vi } from 'vitest';
import { captureScreenArea } from '../../electron/desktopAssistantScreenCrop';
import { assistantRegionPixelCrop } from '../../electron/desktopAssistantRegionGeometry';

const mock = vi.hoisted(() => ({ sources: vi.fn(), displays: vi.fn() }));
vi.mock('electron', () => ({
  desktopCapturer: { getSources: mock.sources },
  screen: { getAllDisplays: mock.displays },
}));
const display = { id: 23, bounds: { x: -400, y: 50, width: 400, height: 300 }, scaleFactor: 1.5 } as Electron.Display;
// Screen DIP; the display starts at x -400, so this is its bottom-right corner area.
const area = { x: -199.8, y: 200.2, width: 20.7, height: 24.6 };
const pixels = Buffer.from('synthetic bottom-right quadrant');

function thumbnail() {
  const crop = vi.fn((rect: { x: number; y: number; width: number; height: number }) => ({
    getSize: () => ({ width: rect.width, height: rect.height }),
    isEmpty: () => false,
    toPNG: () => rect.x >= 300 && rect.y >= 225 ? pixels : Buffer.from('wrong quadrant'),
    resize: vi.fn(() => ({ toDataURL: () => 'data:image/png;base64,dGh1bWI=' })),
  }));
  return { isEmpty: () => false, getSize: () => ({ width: 600, height: 450 }), crop };
}
beforeEach(() => {
  mock.displays.mockReset().mockReturnValue([display]);
  mock.sources.mockReset();
});

it('rounds high DPI inward and rejects out-of-bounds selections or a letterboxed source', () => {
  const selected = { left: 200.2, top: 150.2, right: 220.9, bottom: 174.8 };
  expect(assistantRegionPixelCrop(selected, display.bounds, { width: 600, height: 450 })).toEqual({ x: 301, y: 226, width: 30, height: 36 });
  expect(assistantRegionPixelCrop({ ...selected, left: -1 }, display.bounds, { width: 600, height: 450 })).toBeNull();
  expect(assistantRegionPixelCrop(selected, display.bounds, { width: 600, height: 400 })).toBeNull();
});

it('crops exactly the area from the matching display and returns a thumbnail for the panel', async () => {
  const wrong = thumbnail();
  const right = thumbnail();
  mock.sources.mockResolvedValue([{ display_id: '88', thumbnail: wrong }, { display_id: '23', thumbnail: right }]);
  const result = await captureScreenArea(display, area);
  expect(wrong.crop).not.toHaveBeenCalled();
  expect(right.crop).toHaveBeenCalledExactlyOnceWith({ x: 301, y: 226, width: 30, height: 36 });
  expect(result).toEqual({ png: 'data:image/png;base64,' + pixels.toString('base64'), thumb: 'data:image/png;base64,dGh1bWI=' });
});

it('does not substitute another monitor, or use a display that changed mid-capture', async () => {
  const wrong = thumbnail();
  mock.sources.mockResolvedValueOnce([{ display_id: '88', thumbnail: wrong }]);
  expect(await captureScreenArea(display, area)).toBeNull();
  expect(wrong.crop).not.toHaveBeenCalled();
  const stale = thumbnail();
  mock.sources.mockImplementationOnce(async () => {
    mock.displays.mockReturnValue([{ ...display, scaleFactor: 2 }]);
    return [{ display_id: '23', thumbnail: stale }];
  });
  expect(await captureScreenArea(display, area)).toBeNull();
  expect(stale.crop).not.toHaveBeenCalled();
});

it('refuses areas outside the display without reading the screen', async () => {
  expect(await captureScreenArea(display, { ...area, x: 10 })).toBeNull();
  expect(mock.sources).not.toHaveBeenCalled();
});
