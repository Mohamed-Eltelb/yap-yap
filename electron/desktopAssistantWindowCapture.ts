// A picture of one window for agent mode, taken from that window alone, so nothing that overlaps it is ever captured.
import { desktopCapturer, nativeImage } from 'electron';
import type { AgentScreenshot } from './desktopAssistantAgentActions';
import { ASSISTANT_REGION_MAX_DATA_URL } from './desktopAssistantProtocol';
import { windowFrame } from './win32';

const MAX_SIDE = 1280;
const PATCH = 64;

/** The window as it looks now, with its edges in physical pixels. Undefined when it cannot be matched to the screen. */
export async function captureWindow(hwnd: string): Promise<AgentScreenshot | undefined> {
  try {
    const frame = windowFrame(hwnd);
    if (!frame) return undefined;
    const size = { width: frame.right - frame.left, height: frame.bottom - frame.top };
    const scale = Math.min(1, MAX_SIDE / Math.max(size.width, size.height));
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) },
      fetchWindowIcons: false,
    });
    // Ids look like window:<hwnd>:<n>. Both sides hold a 32-bit handle, one of them perhaps signed.
    const handle = BigInt.asUintN(32, BigInt(hwnd));
    const exact = sources.filter((source) => {
      const id = /^window:(-?\d+):/.exec(source.id)?.[1];
      return id !== undefined && BigInt.asUintN(32, BigInt(id)) === handle;
    });
    if (exact.length !== 1 || exact[0].thumbnail.isEmpty()) return undefined;
    const { width, height } = exact[0].thumbnail.getSize();
    // A picture of another shape would put a click on the wrong place.
    if (!width || !height || Math.abs((width / height) / (size.width / size.height) - 1) > 0.01) return undefined;
    // The window may have moved while it was captured.
    const after = windowFrame(hwnd);
    if (!after || after.left !== frame.left || after.top !== frame.top || after.right !== frame.right || after.bottom !== frame.bottom) return undefined;
    const pngDataUrl = 'data:image/png;base64,' + exact[0].thumbnail.toPNG().toString('base64');
    if (pngDataUrl.length > ASSISTANT_REGION_MAX_DATA_URL) return undefined;
    return { pngDataUrl, width, height, window: frame };
  } catch {
    return undefined;
  }
}

/** Mean difference per colour channel, 0-255, of the 64x64 patches around a point. Undefined when they cannot be compared. */
export function patchDifference(before: AgentScreenshot, after: AgentScreenshot, x: number, y: number): number | undefined {
  try {
    const [a, b] = [before, after].map((shot) => nativeImage.createFromDataURL(shot.pngDataUrl));
    const { width, height } = a.getSize();
    const other = b.getSize();
    if (!width || !height || other.width !== width || other.height !== height) return undefined;
    const [first, second] = [a.toBitmap(), b.toBitmap()];
    if (first.length !== width * height * 4 || second.length !== first.length) return undefined;
    const left = Math.max(0, Math.round(x) - PATCH / 2);
    const top = Math.max(0, Math.round(y) - PATCH / 2);
    const right = Math.min(width, left + PATCH);
    const bottom = Math.min(height, top + PATCH);
    let sum = 0;
    let count = 0;
    for (let row = top; row < bottom; row++) {
      for (let column = left; column < right; column++) {
        const at = (row * width + column) * 4;
        for (let channel = 0; channel < 3; channel++) sum += Math.abs(first[at + channel] - second[at + channel]);
        count += 3;
      }
    }
    return count ? sum / count : undefined;
  } catch {
    return undefined;
  }
}
