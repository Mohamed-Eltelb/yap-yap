// Where on a display text can go without covering anything. Works from a small picture of it, so it holds for any app,
// also for one that tells Windows nothing about its controls. The picture stays in memory and goes nowhere.
import type { Rectangle } from 'electron';

export type Calm = {
  /** Where something is to be seen, in DIP from the corner of the display. */
  busy: Rectangle[];
  /** Whether it is dark there, so that white stands out. */
  dark(place: Rectangle): boolean;
};

/** Pixels of the small picture on each side of one cell. */
const CELL = 8;
/** Differences of brightness inside a cell that are more than a gentle background. */
const DETAIL = 20;

/** `bitmap`: four bytes for each pixel, blue first. `scale`: DIP for each pixel. */
export function calmPlaces(bitmap: Uint8Array, width: number, height: number, scale: number): Calm {
  const busy: Rectangle[] = [];
  const columns = Math.floor(width / CELL);
  const light: boolean[] = [];
  for (let top = 0; top + CELL <= height; top += CELL) {
    let from = -1;
    const close = (to: number) => {
      if (from >= 0) busy.push({ x: from * scale, y: top * scale, width: (to - from) * scale, height: CELL * scale });
      from = -1;
    };
    let left = 0;
    for (; left + CELL <= width; left += CELL) {
      let least = 255;
      let most = 0;
      let sum = 0;
      for (let y = top; y < top + CELL; y++) {
        for (let x = left; x < left + CELL; x++) {
          const at = (y * width + x) * 4;
          const bright = (bitmap[at] * 29 + bitmap[at + 1] * 150 + bitmap[at + 2] * 77) >> 8;
          if (bright < least) least = bright;
          if (bright > most) most = bright;
          sum += bright;
        }
      }
      light.push(sum / (CELL * CELL) > 128);
      if (most - least > DETAIL) { if (from < 0) from = left; } else close(left);
    }
    close(left);
  }
  const size = CELL * scale;
  return { busy, dark: (place) => {
    const there = light.filter((_, i) => {
      const [x, y] = [((i % columns) + 0.5) * size, (Math.floor(i / columns) + 0.5) * size];
      return x >= place.x && x < place.x + place.width && y >= place.y && y < place.y + place.height;
    });
    return there.filter(Boolean).length * 2 <= there.length;
  } };
}
