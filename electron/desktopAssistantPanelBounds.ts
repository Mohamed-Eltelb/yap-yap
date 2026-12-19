import type { Rect, Size } from './hudBounds';

/** Enough for the whole offer at normal text size, also with the longest model names. What the card leaves over stays clear and lets clicks through. */
export const OFFER_PANEL_HEIGHT = 640;

/**
 * The panel while it shows the offer to turn tasks on, so that the text fits. It grows upwards only: the orb sits at the
 * bottom edge and must not move.
 */
export function offerPanelBounds(usual: Rect, workArea: Rect): Rect {
  const bottom = usual.y + usual.height;
  const height = Math.max(usual.height, Math.min(OFFER_PANEL_HEIGHT, bottom - workArea.y));
  return { ...usual, y: bottom - height, height };
}

/**
 * The usual bounds again. `now` can be a pixel off at scaling like 125%, so it only counts when Windows really moved the
 * panel, as it does when a screen is unplugged. Then the panel keeps its new place.
 */
export function usualPanelBounds(usual: Rect, now: Rect): Rect {
  const bottom = now.y + now.height;
  if (Math.abs(now.x - usual.x) <= 2 && Math.abs(bottom - (usual.y + usual.height)) <= 2) return usual;
  const size: Size = { width: usual.width, height: usual.height };
  return { x: now.x, y: bottom - size.height, ...size };
}
