// A picture of one window for agent mode, taken from that window alone, so nothing that overlaps it is ever captured.
import { desktopCapturer, nativeImage } from 'electron';
import type { AgentRect, AgentScreenshot } from './desktopAssistantAgentActions';
import { ASSISTANT_REGION_MAX_DATA_URL } from './desktopAssistantProtocol';
import { windowFrame } from './win32';

const MAX_SIDE = 1280;
const PATCH = 64;
const TILE = 8;

/** The window as it looks now, with its edges in physical pixels. Undefined when it cannot be matched to the screen. */
export async function captureWindow(hwnd: string): Promise<AgentScreenshot | undefined> {
  const taken = await thumbnailOf(hwnd, MAX_SIDE);
  const pngDataUrl = taken && 'data:image/png;base64,' + taken.image.toPNG().toString('base64');
  return pngDataUrl && pngDataUrl.length <= ASSISTANT_REGION_MAX_DATA_URL ? { pngDataUrl, width: taken.width, height: taken.height, window: taken.frame } : undefined;
}

/** How much of the longer side of the window a closer look shows, across and down. Text runs across, and models aim badly. */
const CLOSER_PART = [0.4, 0.3] as const;
/** The part around a place of the window, in as many pixels as the screen has. `x` and `y` go from 0 to 1. */
export async function captureCloser(hwnd: string, x: number, y: number): Promise<string | undefined> {
  const taken = await thumbnailOf(hwnd, Infinity);
  if (!taken) return undefined;
  const { image, width, height } = taken;
  const longer = Math.max(width, height);
  const [across, down] = [Math.min(width, Math.round(longer * CLOSER_PART[0])), Math.min(height, Math.round(longer * CLOSER_PART[1]))];
  const from = (at: number, size: number, part: number) => Math.round(Math.min(Math.max(at * size - part / 2, 0), size - part));
  const pngDataUrl = 'data:image/png;base64,' + image.crop({ x: from(x, width, across), y: from(y, height, down), width: across, height: down }).toPNG().toString('base64');
  return pngDataUrl.length <= ASSISTANT_REGION_MAX_DATA_URL ? pngDataUrl : undefined;
}

async function thumbnailOf(hwnd: string, longest: number) {
  try {
    const frame = windowFrame(hwnd);
    if (!frame) return undefined;
    const size = { width: frame.right - frame.left, height: frame.bottom - frame.top };
    const scale = Math.min(1, longest / Math.max(size.width, size.height));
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
    return { image: exact[0].thumbnail, width, height, frame };
  } catch {
    return undefined;
  }
}

/** The picture with these places of the screen painted over. Undefined when that did not work, so that nothing is shown by mistake. */
export function coverAreas(shot: AgentScreenshot, areas: readonly AgentRect[]): AgentScreenshot | undefined {
  try {
    const image = nativeImage.createFromDataURL(shot.pngDataUrl);
    const { width, height } = image.getSize();
    const pixels = image.toBitmap();
    if (!width || pixels.length !== width * height * 4) return undefined;
    const { left, top, right, bottom } = shot.window;
    const [across, down] = [width / (right - left), height / (bottom - top)];
    for (const area of areas) {
      const from = Math.max(0, Math.floor((area.left - left) * across) - 1);
      const to = Math.min(width, Math.ceil((area.right - left) * across) + 1);
      if (to <= from) continue;
      for (let row = Math.max(0, Math.floor((area.top - top) * down) - 1); row < Math.min(height, Math.ceil((area.bottom - top) * down) + 1); row++) {
        // Opaque grey: every fourth byte is how solid a pixel is.
        for (let at = (row * width + from) * 4; at < (row * width + to) * 4; at++) pixels[at] = at % 4 === 3 ? 255 : 128;
      }
    }
    return { ...shot, pngDataUrl: nativeImage.createFromBitmap(pixels, { width, height }).toDataURL() };
  } catch {
    return undefined;
  }
}

/**
 * Notices what is new in a window, such as "Your turn", next to things that keep moving. Called with one picture after the
 * other, it gives the middle of each 8x8 tile that differs from the first picture and has come to rest.
 */
export function changeWatch(before: AgentScreenshot, different: number): (now: AgentScreenshot) => { x: number; y: number }[] {
  const bitmapOf = (shot: AgentScreenshot) => { const image = nativeImage.createFromDataURL(shot.pngDataUrl); return { ...image.getSize(), data: image.toBitmap() }; };
  const first = bitmapOf(before);
  const [across, down] = [Math.floor(first.width / TILE), Math.floor(first.height / TILE)];
  const differs = (a: Buffer, b: Buffer, tile: number) => {
    let sum = 0;
    const [left, top] = [(tile % across) * TILE, Math.floor(tile / across) * TILE];
    for (let row = top; row < top + TILE; row++) {
      for (let at = (row * first.width + left) * 4, end = at + TILE * 4; at < end; at += 4) sum += Math.abs(a[at] - b[at]) + Math.abs(a[at + 1] - b[at + 1]) + Math.abs(a[at + 2] - b[at + 2]);
    }
    return sum / (TILE * TILE * 3) > different;
  };
  const place = (tile: number) => ({ x: ((tile % across) + 0.5) * TILE, y: (Math.floor(tile / across) + 0.5) * TILE });
  const moved = new Uint16Array(across * down);
  let last: Buffer | undefined;
  return (shot) => {
    const now = bitmapOf(shot);
    if (now.width !== first.width || now.height !== first.height || now.data.length !== first.data.length) return Array.from(moved.keys(), place);
    const found: { x: number; y: number }[] = [];
    for (let tile = 0; tile < moved.length; tile++) {
      const moves = last !== undefined && differs(last, now.data, tile);
      if (moves) moved[tile]++;
      if (last && !moves && moved[tile] < 2 && differs(first.data, now.data, tile)) found.push(place(tile));
    }
    last = now.data;
    return found;
  };
}

/** Half the side of the square that has to be empty, and how much its colors may differ. */
const BLANK = 48;
const BLANK_SPREAD = 6;
/** Whether a picture shows one plain color all around a point: no text, no edge. */
export function isBlank(shot: AgentScreenshot, x: number, y: number): boolean {
  try {
    const image = nativeImage.createFromDataURL(shot.pngDataUrl);
    const { width, height } = image.getSize();
    const pixels = image.toBitmap();
    if (!width || pixels.length !== width * height * 4) return false;
    const [low, high] = [[255, 255, 255], [0, 0, 0]];
    for (let row = Math.max(0, Math.round(y) - BLANK); row < Math.min(height, Math.round(y) + BLANK); row++) {
      for (let column = Math.max(0, Math.round(x) - BLANK); column < Math.min(width, Math.round(x) + BLANK); column++) {
        for (let channel = 0; channel < 3; channel++) {
          const value = pixels[(row * width + column) * 4 + channel];
          if (value < low[channel]) low[channel] = value;
          if (value > high[channel]) high[channel] = value;
          if (high[channel] - low[channel] > BLANK_SPREAD) return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * How much the 64x64 patch around a point changed: the mean difference per colour channel, 0-255, of its most changed
 * 8x8 tile. A new label on a button touches few pixels, so a mean over the whole patch would hide it. Undefined when the
 * pictures cannot be compared.
 */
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
    let worst: number | undefined;
    for (let tileTop = top; tileTop < bottom; tileTop += TILE) {
      for (let tileLeft = left; tileLeft < right; tileLeft += TILE) {
        let sum = 0;
        let count = 0;
        for (let row = tileTop; row < Math.min(bottom, tileTop + TILE); row++) {
          for (let column = tileLeft; column < Math.min(right, tileLeft + TILE); column++) {
            const at = (row * width + column) * 4;
            for (let channel = 0; channel < 3; channel++) sum += Math.abs(first[at + channel] - second[at + channel]);
            count += 3;
          }
        }
        worst = Math.max(worst ?? 0, sum / count);
      }
    }
    return worst;
  } catch {
    return undefined;
  }
}
