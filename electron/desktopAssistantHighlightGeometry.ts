export type HighlightBox = { x: number; y: number; width: number; height: number };
/** Ring and pointer tip in window pixels. `flipX`/`flipY` turn the pointer to fit near display edges. */
export type HighlightLayout = { ring: HighlightBox; tip: { x: number; y: number }; flipX: boolean; flipY: boolean };

const RING_PAD = 6;
// Arrow body measured from its tip, in DIP. Matches the SVG in DesktopAssistantMarkup.
const POINTER_W = 22;
const POINTER_H = 28;

/**
 * Lay out the highlight window for a control box in DIP. Electron ignores fractional
 * window bounds (it silently falls back to a centred 600px-tall window), so every
 * edge is snapped outward to whole pixels here.
 */
export function highlightGeometry(target: HighlightBox, display: HighlightBox):
  { window: HighlightBox; layout: HighlightLayout } | undefined {
  const values = [target.x, target.y, target.width, target.height, display.x, display.y, display.width, display.height];
  if (!values.every(Number.isFinite) || target.width <= 0 || target.height <= 0 || display.width <= 0 || display.height <= 0
    || target.width >= display.width * 0.85 || target.height >= display.height * 0.65) return undefined;
  const right = display.x + display.width, bottom = display.y + display.height;
  if (target.x >= right || target.y >= bottom || target.x + target.width <= display.x || target.y + target.height <= display.y) return undefined;

  const ring = {
    left: Math.max(display.x, Math.floor(target.x - RING_PAD)),
    top: Math.max(display.y, Math.floor(target.y - RING_PAD)),
    right: Math.min(right, Math.ceil(target.x + target.width + RING_PAD)),
    bottom: Math.min(bottom, Math.ceil(target.y + target.height + RING_PAD)),
  };
  // The pointer rests on the control's centre, its body down and to the right like a real cursor.
  const tipX = Math.round(target.x + target.width / 2), tipY = Math.round(target.y + target.height / 2);
  const flipX = tipX + POINTER_W > right, flipY = tipY + POINTER_H > bottom;
  const pointer = {
    left: flipX ? tipX - POINTER_W : tipX, top: flipY ? tipY - POINTER_H : tipY,
    right: flipX ? tipX : tipX + POINTER_W, bottom: flipY ? tipY : tipY + POINTER_H,
  };
  const left = Math.max(display.x, Math.min(ring.left, pointer.left));
  const top = Math.max(display.y, Math.min(ring.top, pointer.top));
  const window = {
    x: left, y: top,
    width: Math.min(right, Math.max(ring.right, pointer.right)) - left,
    height: Math.min(bottom, Math.max(ring.bottom, pointer.bottom)) - top,
  };
  return {
    window,
    layout: {
      ring: { x: ring.left - left, y: ring.top - top, width: ring.right - ring.left, height: ring.bottom - ring.top },
      tip: { x: tipX - left, y: tipY - top },
      flipX, flipY,
    },
  };
}

export function isHighlightLayout(value: unknown): value is HighlightLayout {
  if (!value || typeof value !== 'object') return false;
  const { ring, tip, flipX, flipY } = value as Partial<HighlightLayout>;
  return Boolean(ring && tip && typeof flipX === 'boolean' && typeof flipY === 'boolean'
    && [ring.x, ring.y, ring.width, ring.height, tip.x, tip.y].every(Number.isFinite));
}
