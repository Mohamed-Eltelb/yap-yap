// What the assistant writes on the screen: words next to what they are about, and frames around controls. The renderer
// knows how big a text is, so it places them. All boxes are in the blocks window's own pixels.
import type { HudHitRect } from './hudBounds';

export type ScreenBlock = { id: string; title?: string; text: string;
  /** A command, as it will run. */
  code?: string;
  /** The text is Markdown that the model wrote for the user. */
  markdown?: true;
  /** What it is about. */
  near?: HudHitRect;
  /** The window it belongs to, which it leaves only when there is no good place in it. Without this and `near` it goes above the assistant's bar. */
  within?: HudHitRect;
  /** It is light behind it, so it is written on black. */
  light?: true };
/** `pick`: the user can click the frame to choose this one. It names the control for them. `loop`: drawn by hand around it. */
export type ScreenMark = { id: string; box: HudHitRect; pick?: string; loop?: true };
/**
 * `turn` comes back when the scene is on the screen. `avoid` holds the assistant's bar first. `busy`: where something is to
 * be seen, which is covered only when there is no better place.
 */
export type ScreenScene = { turn: number; blocks: ScreenBlock[]; marks: ScreenMark[]; avoid: HudHitRect[]; busy?: HudHitRect[] };

export interface AssistantBlocksBridge {
  ready(): Promise<ScreenScene | null>;
  onScene(cb: (scene: ScreenScene | null) => void): () => void;
  presented(turn: number): void;
  /** Where the mouse belongs to the blocks. Everywhere else it goes to the app below. */
  hitRegions(rects: HudHitRect[]): void;
  dismiss(id: string): void;
  pick(id: string): void;
  copy(id: string): Promise<boolean>;
}

export type BlockSize = { width: number; height: number; near?: HudHitRect; within?: HudHitRect };
/** Between a block and what it is about. Leaves room for the X on the corner. */
const GAP = 16;
const EDGE = 12;
const STEP = 24;
/** Covering this many pixels of something is as bad as being one pixel further away. */
const BUSY_PER_PIXEL = 20;
/** Going outside the window that a text belongs to is as bad as being this far away. */
const OUTSIDE = 400;

const at = (left: number, top: number, { width, height }: BlockSize): HudHitRect => ({ left, top, right: left + width, bottom: top + height });
export const overlap = (a: HudHitRect, b: HudHitRect) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/** Keeps a box of this size on the screen. */
export const insideArea = (box: { left: number; top: number }, size: BlockSize, area: { width: number; height: number }): HudHitRect => {
  const clamp = (value: number, max: number) => Math.round(Math.max(EDGE, Math.min(max - EDGE, value)));
  return at(clamp(box.left, area.width - size.width), clamp(box.top, area.height - size.height), size);
};

/**
 * One place per block, in order: beside what it is about, below or above it, then the nearest free spot. A block covers
 * another block, a frame or the bar only when there is no room at all, and then as little as possible. What is to be seen
 * on the screen is left free where that is possible nearby.
 */
export function placeBlocks(blocks: readonly BlockSize[], marks: readonly HudHitRect[], avoid: readonly HudHitRect[], area: { width: number; height: number }, busy: readonly HudHitRect[] = []): HudHitRect[] {
  const placed: HudHitRect[] = [];
  for (const block of blocks) {
    const { near, within, width, height } = block;
    const taken = [...placed, ...marks, ...avoid, ...(near ? [near] : [])];
    const bar = avoid[0] ?? { left: area.width / 2, top: area.height, right: area.width / 2, bottom: area.height };
    const wanted = near
      ? [at(near.right + GAP, near.top, block), at(near.left - GAP - width, near.top, block), at(near.left, near.bottom + GAP, block), at(near.left, near.top - GAP - height, block)]
      // In the lower half of the window, where most pages have room and the eye finds it.
      : [within ? at((within.left + within.right - width) / 2, within.top + (within.bottom - within.top) * 0.68 - height / 2, block)
        : at((bar.left + bar.right - width) / 2, bar.top - GAP - height, block)];
    const beside = placed.flatMap(other => [at(other.left, other.bottom + GAP, block), at(other.left, other.top - GAP - height, block)]);
    const fits = (box: HudHitRect) => box.left >= EDGE && box.top >= EDGE && box.right <= area.width - EDGE && box.bottom <= area.height - EDGE
      && taken.every(other => overlap(box, other) === 0);
    const outside = (box: HudHitRect) => Boolean(within && (box.left < within.left || box.top < within.top || box.right > within.right || box.bottom > within.bottom));
    let spot = [...wanted, ...beside].find(box => fits(box) && !outside(box) && busy.every(other => overlap(box, other) === 0));
    if (!spot) {
      const goal = insideArea(wanted[0], block, area);
      let least = Infinity;
      const consider = (box: HudHitRect) => {
        const far = Math.hypot(box.left - goal.left, box.top - goal.top);
        if (far >= least) return;
        // Covering another text, a frame or the bar is always worse than being far away.
        let cost = taken.reduce((sum, other) => sum + overlap(box, other), 0) * 1_000 + far + (outside(box) ? OUTSIDE : 0);
        for (let i = 0; i < busy.length && cost < least; i++) cost += overlap(box, busy[i]) / BUSY_PER_PIXEL;
        if (cost < least) { least = cost; spot = box; }
      };
      for (const box of [...wanted, ...beside]) if (fits(box)) consider(box);
      consider(goal);
      for (let top = EDGE; top + height <= area.height - EDGE; top += STEP) {
        for (let left = EDGE; left + width <= area.width - EDGE; left += STEP) consider(at(left, top, block));
      }
    }
    placed.push(insideArea(spot!, block, area));
  }
  return placed;
}

/** Short words hug their lines. A list, a command or a long answer needs a sheet to be read from. */
export const needsSheet = ({ text, code, markdown }: Pick<ScreenBlock, 'text' | 'code' | 'markdown'>) =>
  Boolean(code) || text.length > 280 || text.split('\n').length > 6 || (markdown === true && /```|^\s*(?:[-*+]|\d+[.)])\s/m.test(text));
