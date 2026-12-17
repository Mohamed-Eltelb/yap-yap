import { expect, it } from 'vitest';
import { highlightGeometry } from '../../electron/desktopAssistantHighlightGeometry';

const display = { x: 0, y: 0, width: 1600, height: 900 };

it('snaps every window edge outward to whole pixels', () => {
  const result = highlightGeometry({ x: 75.2, y: 48, width: 32.8, height: 32.4 }, display)!;
  const { x, y, width, height } = result.window;
  expect([x, y, width, height].every(Number.isInteger)).toBe(true);
  expect(x).toBeLessThanOrEqual(75.2 - 6);
  expect(x + result.layout.ring.x + result.layout.ring.width).toBeGreaterThanOrEqual(75.2 + 32.8 + 6);
  expect(result.layout.flipX).toBe(false);
});

it('turns the pointer back toward the screen near the right and bottom edges', () => {
  const corner = highlightGeometry({ x: 1580, y: 880, width: 16, height: 16 }, display)!;
  expect(corner.layout).toMatchObject({ flipX: true, flipY: true });
  expect(corner.window.x + corner.window.width).toBeLessThanOrEqual(1600);
  expect(corner.window.y + corner.window.height).toBeLessThanOrEqual(900);
});

it('rejects boxes that are implausibly large, empty or off the display', () => {
  expect(highlightGeometry({ x: 0, y: 0, width: 1400, height: 40 }, display)).toBeUndefined();
  expect(highlightGeometry({ x: 0, y: 0, width: 40, height: 600 }, display)).toBeUndefined();
  expect(highlightGeometry({ x: 10, y: 10, width: 0, height: 20 }, display)).toBeUndefined();
  expect(highlightGeometry({ x: 2000, y: 10, width: 20, height: 20 }, display)).toBeUndefined();
  expect(highlightGeometry({ x: Number.NaN, y: 10, width: 20, height: 20 }, display)).toBeUndefined();
});
