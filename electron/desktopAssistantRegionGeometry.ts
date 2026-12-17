import type { HudHitRect } from './hudBounds';

type Size = { width: number; height: number };
type AssistantRegionRect = { x: number; y: number; width: number; height: number };

/** Validate the visible selection and round inward so capture never adds pixels outside it. */
export function assistantRegionPixelCrop(selection: unknown, view: Size, bitmap: Size): AssistantRegionRect | null {
  if (!selection || typeof selection !== 'object') return null;
  const { left, top, right, bottom } = selection as Partial<HudHitRect>;
  if (typeof left !== 'number' || typeof top !== 'number' || typeof right !== 'number' || typeof bottom !== 'number'
    || ![left, top, right, bottom, view.width, view.height, bitmap.width, bitmap.height].every(Number.isFinite)
    || view.width <= 0 || view.height <= 0 || bitmap.width <= 0 || bitmap.height <= 0
    || left < 0 || top < 0 || right > view.width || bottom > view.height || right - left < 12 || bottom - top < 12) return null;

  // A different aspect ratio may indicate padding or a rotated source. Never guess which pixels were selected.
  if (Math.abs(bitmap.height - bitmap.width * view.height / view.width) > 2) return null;

  const x = Math.ceil(left * bitmap.width / view.width);
  const y = Math.ceil(top * bitmap.height / view.height);
  const endX = Math.floor(right * bitmap.width / view.width);
  const endY = Math.floor(bottom * bitmap.height / view.height);
  if (endX - x < 8 || endY - y < 8) return null;
  return { x, y, width: endX - x, height: endY - y };
}
