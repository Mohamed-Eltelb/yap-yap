import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, expect, it, vi } from 'vitest';

const frame = { left: -1920, top: 0, right: 0, bottom: 1080 };
const mocks = vi.hoisted(() => ({ getSources: vi.fn(), createFromDataURL: vi.fn(), windowFrame: vi.fn() }));
vi.mock('electron', () => ({ desktopCapturer: { getSources: mocks.getSources }, nativeImage: { createFromDataURL: mocks.createFromDataURL } }));
vi.mock('../../electron/win32', () => ({ windowFrame: mocks.windowFrame, foregroundWindow: () => '', releaseMouseButton: () => {} }));
import { MAX_PATCH_DIFFERENCE } from '../../electron/desktopAssistantAgentDriver';
import { desktopAssistantPowerShell } from '../../electron/desktopAssistantWindowsInventory';
import { captureWindow, changeWatch, patchDifference } from '../../electron/desktopAssistantWindowCapture';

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

const bitmap = (width: number, height: number, change?: (x: number, y: number) => number) => {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(change?.(x, y) ?? 0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  return { getSize: () => ({ width, height }), toBitmap: () => data };
};
const shot = { pngDataUrl: 'x', width: 200, height: 100, window: frame };
const compare = (before: ReturnType<typeof bitmap>, after: ReturnType<typeof bitmap>, x: number, y: number) => {
  mocks.createFromDataURL.mockReturnValueOnce(before).mockReturnValueOnce(after);
  return patchDifference(shot, shot, x, y);
};

it('gives the difference of the most changed tile around the point', () => {
  const plain = bitmap(200, 100);
  expect(compare(plain, bitmap(200, 100), 100, 50)).toBe(0);
  expect(compare(plain, bitmap(200, 100, () => 20), 100, 50)).toBe(20);
  // One changed tile is enough, however quiet the rest is. A change outside the patch does not matter.
  expect(compare(plain, bitmap(200, 100, (x, y) => (x >= 100 && x < 108 && y >= 50 && y < 58 ? 90 : 0)), 100, 50)).toBe(90);
  expect(compare(plain, bitmap(200, 100, (x) => (x < 60 ? 255 : 0)), 100, 50)).toBe(0);
  expect(compare(plain, bitmap(200, 100, (x, y) => (x < 8 && y < 8 ? 10 : 0)), 0, 0)).toBe(10);
  expect(compare(plain, bitmap(100, 100), 50, 50)).toBeUndefined();
});

it('notices something new that has come to rest, and not what blinks or keeps moving', () => {
  const words = (x: number, y: number) => x >= 40 && x < 104 && y >= 40 && y < 56;
  const watched = (pictures: ((x: number, y: number) => number)[]) => {
    mocks.createFromDataURL.mockReturnValueOnce(bitmap(200, 100));
    const watch = changeWatch(shot, MAX_PATCH_DIFFERENCE);
    return pictures.map((picture) => { mocks.createFromDataURL.mockReturnValueOnce(bitmap(200, 100, picture)); return watch(shot).length; });
  };
  const text = (x: number, y: number) => (words(x, y) ? 200 : 0);
  // It may be there already in the first look, or come later. Two looks that are the same make it certain.
  expect(watched([text, text])).toEqual([0, 16]);
  expect(watched([() => 0, text, text])).toEqual([0, 0, 16]);
  // A blinking cursor is too small. Something that keeps moving never rests.
  expect(watched([(x, y) => (x < 8 && y < 24 ? 200 : 0), (x, y) => (x < 8 && y < 24 ? 200 : 0)])).toEqual([0, 0]);
  const moving = Array.from({ length: 6 }, (_, i) => (x: number) => (Math.floor(x / 40) === i % 5 ? 200 : 0));
  expect(watched(moving)).toEqual([0, 0, 0, 0, 0, 0]);
});

it.skipIf(process.platform !== 'win32')('notices that a button got another label', async () => {
  // Labels as Windows draws them, 64x64, black on white and grey on grey.
  const script = String.raw`
Add-Type -AssemblyName System.Drawing
foreach ($colors in @(@(255, 0), @(243, 110))) { foreach ($size in 10, 12, 14) { foreach ($label in 'Next', 'Pay', 'Cancel', 'Delete') {
  $picture = [Drawing.Bitmap]::new(64, 64, [Drawing.Imaging.PixelFormat]::Format32bppRgb)
  $paint = [Drawing.Graphics]::FromImage($picture)
  $paint.Clear([Drawing.Color]::FromArgb($colors[0], $colors[0], $colors[0])); $paint.TextRenderingHint = 'ClearTypeGridFit'
  $format = [Drawing.StringFormat]::new([Drawing.StringFormat]::GenericTypographic); $format.Alignment = 'Center'; $format.LineAlignment = 'Center'
  $ink = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb($colors[1], $colors[1], $colors[1]))
  $paint.DrawString($label, [Drawing.Font]::new('Segoe UI', $size, [Drawing.GraphicsUnit]::Pixel), $ink, [Drawing.RectangleF]::new(-100, 0, 264, 64), $format)
  $file = [IO.MemoryStream]::new(); $picture.Save($file, [Drawing.Imaging.ImageFormat]::Bmp)
  $bytes = $file.ToArray(); [Convert]::ToBase64String($bytes, $bytes.Length - 16384, 16384)
} } }`;
  const { stdout } = await promisify(execFile)(desktopAssistantPowerShell()!, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, maxBuffer: 4_000_000 });
  const labels = stdout.trim().split(/\r?\n/).map((line) => ({ getSize: () => ({ width: 64, height: 64 }), toBitmap: () => Buffer.from(line, 'base64') }));
  expect(labels).toHaveLength(24);
  for (let i = 0; i < labels.length; i += 2) {
    expect(compare(labels[i], labels[i], 32, 32)).toBe(0);
    expect(compare(labels[i], labels[i + 1], 32, 32), `pair ${i / 2}`).toBeGreaterThan(MAX_PATCH_DIFFERENCE * 2);
  }
}, 20_000);
