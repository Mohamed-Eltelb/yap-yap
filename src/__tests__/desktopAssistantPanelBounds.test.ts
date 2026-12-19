import { expect, it } from 'vitest';
import { offerPanelBounds, OFFER_PANEL_HEIGHT, usualPanelBounds } from '../../electron/desktopAssistantPanelBounds';

const usual = { x: 484, y: 664, width: 472, height: 352 };
const bottom = (b: typeof usual) => b.y + b.height;

it('grows upwards only, so the orb at the bottom stays where it is', () => {
  const taller = offerPanelBounds(usual, { x: 0, y: 0, width: 1440, height: 1040 });
  expect(taller).toEqual({ x: 484, y: 1016 - OFFER_PANEL_HEIGHT, width: 472, height: OFFER_PANEL_HEIGHT });
  expect(bottom(taller)).toBe(bottom(usual));
});

it.each([
  ['a low screen', { x: 0, y: 0, width: 1440, height: 400 }, { ...usual, y: 24 }],
  ['a screen above the main one', { x: 0, y: -1080, width: 1440, height: 400 }, { ...usual, y: -1056 }],
  ['a screen with no room at all', { x: 0, y: 24, width: 1440, height: 352 }, { ...usual, y: 24 }],
])('stays on %s', (_name, workArea, from) => {
  const taller = offerPanelBounds(from, workArea);
  expect(taller.y).toBe(workArea.y);
  expect(bottom(taller)).toBe(bottom(from));
});

it('never makes the panel smaller', () => {
  expect(offerPanelBounds(usual, { x: 0, y: 800, width: 1440, height: 240 })).toEqual(usual);
});

it('goes back exactly, also when Windows reports a size one pixel off', () => {
  const taller = offerPanelBounds(usual, { x: 0, y: 0, width: 1440, height: 1040 });
  expect(usualPanelBounds(usual, taller)).toEqual(usual);
  expect(usualPanelBounds(usual, { ...taller, y: taller.y - 1, height: taller.height + 2 })).toEqual(usual);
});

it('keeps its place when Windows moved it to another screen meanwhile', () => {
  expect(usualPanelBounds(usual, { x: 100, y: 50, width: 472, height: 700 })).toEqual({ x: 100, y: 398, width: 472, height: 352 });
});
