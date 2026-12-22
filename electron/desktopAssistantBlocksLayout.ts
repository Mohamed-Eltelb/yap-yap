// What the assistant writes on the screen: separate blocks of text, each next to what it is about, and frames around
// controls. The renderer knows how big a block is, so it places them. All boxes are in the blocks window's own pixels.
import type { HudHitRect } from './hudBounds';

export type ScreenBlock = { id: string; title?: string; text: string;
  /** A command, as it will run. */
  code?: string;
  /** What it is about. Without it the block goes above the assistant's bar. */
  near?: HudHitRect };
/** `pick`: the user can click the frame to choose this one. It names the control for them. */
export type ScreenMark = { id: string; box: HudHitRect; pick?: string };
/** `turn` comes back when the scene is on the screen. `avoid` holds the assistant's bar first. */
export type ScreenScene = { turn: number; blocks: ScreenBlock[]; marks: ScreenMark[]; avoid: HudHitRect[] };

export interface AssistantBlocksBridge {
  ready(): Promise<ScreenScene | null>;
  onScene(cb: (scene: ScreenScene | null) => void): () => void;
  presented(turn: number): void;
  /** Where the mouse belongs to the blocks. Everywhere else it goes to the app below. */
  hitRegions(rects: HudHitRect[]): void;
  dismiss(id: string): void;
  pick(id: string): void;
}

export type BlockSize = { width: number; height: number; near?: HudHitRect };
/** Between a block and what it is about. Leaves room for the X on the corner. */
const GAP = 16;
const EDGE = 12;
const STEP = 24;

const at = (left: number, top: number, { width, height }: BlockSize): HudHitRect => ({ left, top, right: left + width, bottom: top + height });
const overlap = (a: HudHitRect, b: HudHitRect) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/**
 * One place per block, in order: beside what it is about, below or above it, then the nearest free spot. A block covers
 * another block, a frame or the bar only when there is no room at all, and then as little as possible.
 */
export function placeBlocks(blocks: readonly BlockSize[], marks: readonly HudHitRect[], avoid: readonly HudHitRect[], area: { width: number; height: number }): HudHitRect[] {
  const placed: HudHitRect[] = [];
  const clamp = (value: number, max: number) => Math.round(Math.max(EDGE, Math.min(max - EDGE, value)));
  const inside = (box: HudHitRect, size: BlockSize) => at(clamp(box.left, area.width - size.width), clamp(box.top, area.height - size.height), size);
  for (const block of blocks) {
    const { near, width, height } = block;
    const taken = [...placed, ...marks, ...avoid, ...(near ? [near] : [])];
    const bar = avoid[0] ?? { left: area.width / 2, top: area.height, right: area.width / 2, bottom: area.height };
    const wanted = near
      ? [at(near.right + GAP, near.top, block), at(near.left - GAP - width, near.top, block), at(near.left, near.bottom + GAP, block), at(near.left, near.top - GAP - height, block)]
      : [at((bar.left + bar.right - width) / 2, bar.top - GAP - height, block)];
    const beside = placed.flatMap(other => [at(other.left, other.bottom + GAP, block), at(other.left, other.top - GAP - height, block)]);
    const free = (box: HudHitRect) => box.left >= EDGE && box.top >= EDGE && box.right <= area.width - EDGE && box.bottom <= area.height - EDGE
      && taken.every(other => overlap(box, other) === 0);
    let spot = [...wanted, ...beside].find(free);
    if (!spot) {
      const goal = inside(wanted[0], block);
      let least = Infinity;
      const consider = (box: HudHitRect) => {
        // Covering something is always worse than being far away.
        const cost = taken.reduce((sum, other) => sum + overlap(box, other), 0) * 1_000 + Math.hypot(box.left - goal.left, box.top - goal.top);
        if (cost < least) { least = cost; spot = box; }
      };
      consider(goal);
      for (let top = EDGE; top + height <= area.height - EDGE; top += STEP) {
        for (let left = EDGE; left + width <= area.width - EDGE; left += STEP) consider(at(left, top, block));
      }
    }
    placed.push(inside(spot!, block));
  }
  return placed;
}
