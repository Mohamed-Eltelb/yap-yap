// The black pointer that the mouse has while Yap Yap uses it, so that it is plain whose hand it is. It replaces the pointers of
// Windows until it is taken off again. Nothing is written to the user's settings: Windows loads the user's own set again.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { loadUserPointers, replacePointer } from './win32';

type Point = readonly [number, number];
/** An arrow with its tip at the top left, in a square of 32 units. The round corners come from the radius. */
const ARROW: readonly Point[] = [[5, 5], [26, 13.2], [16.6, 16.6], [13.2, 26]];
const ROUND = 1.9;
const EDGE = 1.7;
/** Where the tip is, with its round corner and edge. */
const TIP = 3;
const UNITS = 32;
/** A little larger than the pointer of Windows. */
const BASE_SIZE = 40;

/** Distance to the shape, negative inside it. */
function distance(x: number, y: number): number {
  let nearest = Infinity;
  let inside = false;
  ARROW.forEach(([ax, ay], i) => {
    const [bx, by] = ARROW[(i + 1) % ARROW.length];
    const along = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    nearest = Math.min(nearest, Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay)));
    if ((ay > y) !== (by > y) && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  });
  return (inside ? -nearest : nearest) - ROUND;
}

/** Black with a white edge, which keeps it visible on black, and a soft shadow for white. Rows of BGRA from the top. */
export function pointerPixels(size: number): Buffer {
  const pixels = Buffer.alloc(size * size * 4);
  const unit = UNITS / size;
  const cover = (d: number) => Math.min(1, Math.max(0, 0.5 - d / unit));
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const [x, y] = [(column + 0.5) * unit, (row + 0.5) * unit];
      const d = distance(x, y);
      const black = cover(d);
      const shape = cover(d - EDGE);
      const shadow = 0.32 * Math.min(1, Math.max(0, 1 - (distance(x - 0.4, y - 1.2) - EDGE + 0.6) / 2.4));
      const alpha = shape + shadow * (1 - shape);
      const light = alpha ? (255 * (shape - black * 0.94)) / alpha : 0;
      const at = (row * size + column) * 4;
      pixels.fill(Math.round(Math.max(0, light)), at, at + 3);
      pixels[at + 3] = Math.round(alpha * 255);
    }
  }
  return pixels;
}

/** The pointer as Windows reads one from a program: the hot spot, a bitmap header, the rows from the bottom up, and an empty mask. */
export function pointerResource(size: number): Buffer {
  const header = Buffer.alloc(44);
  const tip = Math.round((TIP * size) / UNITS);
  header.writeUInt16LE(tip, 0);
  header.writeUInt16LE(tip, 2);
  header.writeUInt32LE(40, 4);
  header.writeInt32LE(size, 8);
  header.writeInt32LE(size * 2, 12);
  header.writeUInt16LE(1, 16);
  header.writeUInt16LE(32, 18);
  const pixels = pointerPixels(size);
  const rows = Array.from({ length: size }, (_, i) => pixels.subarray((size - 1 - i) * size * 4, (size - i) * size * 4));
  return Buffer.concat([header, ...rows, Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}

/** Arrow, text, busy, cross, hand and arrow with busy. */
const POINTERS = [32512, 32513, 32514, 32515, 32649, 32650];

/** `marker`: a file that is there while the pointer is black, so that after a crash the next start puts the user's back. */
export function createAssistantPointer(marker: () => string, scale: () => number, api = { replacePointer, loadUserPointers }) {
  let shown = false;
  function show(on: boolean) {
    if (process.platform !== 'win32' || on === shown) return;
    try {
      if (on) {
        // First the marker: without it a crash could leave the black one for good.
        writeFileSync(marker(), '');
        shown = true;
        const size = Math.round(BASE_SIZE * Math.min(4, Math.max(1, scale())));
        const resource = pointerResource(size);
        for (const id of POINTERS) api.replacePointer(resource, size, id);
      } else {
        if (!api.loadUserPointers()) return;
        shown = false;
        rmSync(marker(), { force: true });
      }
    } catch (error) {
      // The task matters more than its pointer.
      console.warn('Yap Yap could not change the mouse pointer', error);
    }
  }
  return {
    show,
    /** At the start of the app. */
    recover() {
      if (process.platform !== 'win32' || shown || !existsSync(marker())) return;
      shown = true;
      show(false);
    },
  };
}
