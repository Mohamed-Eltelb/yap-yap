import { desktopCapturer, screen, type Display, type Rectangle } from 'electron';
import { assistantRegionPixelCrop } from './desktopAssistantRegionGeometry';
import { ASSISTANT_REGION_MAX_DATA_URL } from './desktopAssistantProtocol';

const MAX_SIDE = 1920;
const THUMB_W = 160;
const THUMB_H = 96;

const sameDisplay = (a: Display, b: Display) => a.id === b.id && a.scaleFactor === b.scaleFactor
  && a.bounds.x === b.bounds.x && a.bounds.y === b.bounds.y && a.bounds.width === b.bounds.width && a.bounds.height === b.bounds.height;

/**
 * Capture one area of a display (screen DIP), exactly as it looks now, as a PNG plus a
 * small thumbnail for the panel. Rounds inward so no pixel outside the area is sent.
 */
export async function captureScreenArea(display: Display, area: Rectangle): Promise<{ png: string; thumb: string } | null> {
  const view = display.bounds;
  const selection = { left: area.x - view.x, top: area.y - view.y, right: area.x - view.x + area.width, bottom: area.y - view.y + area.height };
  if (!assistantRegionPixelCrop(selection, view, view)) return null;
  try {
    const scale = Math.min(display.scaleFactor, MAX_SIDE / Math.max(view.width, view.height));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(view.width * scale), height: Math.round(view.height * scale) },
      fetchWindowIcons: false,
    });
    // A display change mid-capture would map the area onto the wrong pixels.
    if (!screen.getAllDisplays().some(current => sameDisplay(current, display))) return null;
    const exact = sources.filter(source => source.display_id === String(display.id));
    if (exact.length !== 1 || exact[0].thumbnail.isEmpty()) return null;
    const bitmap = exact[0].thumbnail;
    const rect = assistantRegionPixelCrop(selection, view, bitmap.getSize());
    if (!rect) return null;
    const crop = bitmap.crop(rect);
    if (crop.isEmpty()) return null;
    const png = 'data:image/png;base64,' + crop.toPNG().toString('base64');
    if (png.length > ASSISTANT_REGION_MAX_DATA_URL) return null;
    const { width, height } = crop.getSize();
    const fit = Math.min(1, THUMB_W / width, THUMB_H / height);
    const thumb = crop.resize({ width: Math.max(1, Math.round(width * fit)), height: Math.max(1, Math.round(height * fit)), quality: 'good' });
    return { png, thumb: thumb.toDataURL() };
  } catch {
    return null;
  }
}
