import { beforeEach, expect, it, vi } from 'vitest';

const frame = { left: -1920, top: 0, right: 0, bottom: 1080 };
const mocks = vi.hoisted(() => ({ getSources: vi.fn(), createFromDataURL: vi.fn(), windowFrame: vi.fn() }));
vi.mock('electron', () => ({ desktopCapturer: { getSources: mocks.getSources }, nativeImage: { createFromDataURL: mocks.createFromDataURL } }));
vi.mock('../../electron/win32', () => ({ windowFrame: mocks.windowFrame }));
import { captureWindow, patchDifference } from '../../electron/desktopAssistantWindowCapture';

const picture = (width: number, height: number, empty = false) => ({ isEmpty: () => empty, getSize: () => ({ width, height }), toPNG: () => Buffer.from('png') });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.windowFrame.mockReturnValue(frame);
});

it('captures only the window that was asked for', async () => {
  mocks.getSources.mockResolvedValue([
    { id: 'window:43:0', thumbnail: picture(1, 1) },
    { id: 'window:42:0', thumbnail: picture(1280, 720) },
    { id: 'screen:42:0', thumbnail: picture(1, 1) },
  ]);
  expect(await captureWindow('42')).toEqual({ pngDataUrl: `data:image/png;base64,${Buffer.from('png').toString('base64')}`, width: 1280, height: 720, window: frame });
  expect(mocks.getSources).toHaveBeenCalledWith({ types: ['window'], thumbnailSize: { width: 1280, height: 720 }, fetchWindowIcons: false });
  expect(await captureWindow('44')).toBeUndefined();
});

it('gives no picture when it would not line up with the screen', async () => {
  const take = async (thumbnail: unknown) => {
    mocks.getSources.mockResolvedValue([{ id: 'window:42:0', thumbnail }]);
    return captureWindow('42');
  };
  expect(await take(picture(1280, 715))).toBeDefined();
  expect(await take(picture(1280, 700))).toBeUndefined();
  expect(await take(picture(1280, 720, true))).toBeUndefined();
  mocks.windowFrame.mockReturnValueOnce(frame).mockReturnValueOnce({ ...frame, left: -1900 });
  expect(await take(picture(1280, 720))).toBeUndefined();
  mocks.windowFrame.mockReturnValue(undefined);
  expect(await take(picture(1280, 720))).toBeUndefined();
  mocks.windowFrame.mockReturnValue(frame);
  mocks.getSources.mockRejectedValue(new Error('no'));
  expect(await captureWindow('42')).toBeUndefined();
});

it('compares the patch around the point', () => {
  const bitmap = (width: number, height: number, change?: (x: number, y: number) => number) => {
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(change?.(x, y) ?? 0, (y * width + x) * 4, (y * width + x) * 4 + 3);
    return { getSize: () => ({ width, height }), toBitmap: () => data };
  };
  const shot = { pngDataUrl: 'x', width: 200, height: 100, window: frame };
  const compare = (other: ReturnType<typeof bitmap>, x: number, y: number) => {
    mocks.createFromDataURL.mockReturnValueOnce(bitmap(200, 100)).mockReturnValueOnce(other);
    return patchDifference(shot, shot, x, y);
  };
  expect(compare(bitmap(200, 100), 100, 50)).toBe(0);
  expect(compare(bitmap(200, 100, () => 20), 100, 50)).toBe(20);
  // A change elsewhere in the window does not matter, one in half of the patch does.
  expect(compare(bitmap(200, 100, (x) => (x < 60 ? 255 : 0)), 100, 50)).toBe(0);
  expect(compare(bitmap(200, 100, (x) => (x < 100 ? 40 : 0)), 100, 50)).toBe(20);
  // At a corner only the part inside the picture counts.
  expect(compare(bitmap(200, 100, (x, y) => (x < 32 && y < 32 ? 10 : 0)), 0, 0)).toBeCloseTo(10 * (32 * 32) / (64 * 64));
  expect(compare(bitmap(100, 100), 50, 50)).toBeUndefined();
});
