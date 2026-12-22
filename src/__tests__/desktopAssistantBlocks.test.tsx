// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { needsSheet, overlap, placeBlocks, type ScreenScene } from '../../electron/desktopAssistantBlocksLayout';
import type { HudHitRect } from '../../electron/hudBounds';
import { calmPlaces } from '../../electron/desktopAssistantCalm';
import { DesktopAssistantBlocks } from '../components/DesktopAssistantBlocks';

const box = (left: number, top: number, width: number, height: number): HudHitRect => ({ left, top, right: left + width, bottom: top + height });
const apart = (a: HudHitRect, b: HudHitRect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
const area = { width: 1200, height: 800 };
const bar = box(364, 676, 472, 124);
const size = { width: 300, height: 60 };

describe('placeBlocks', () => {
  it('puts a block beside what it is about, on the side with room', () => {
    const left = box(100, 200, 200, 40);
    const right = box(950, 200, 200, 40);
    expect(placeBlocks([{ ...size, near: left }], [left], [bar], area)).toEqual([box(316, 200, 300, 60)]);
    expect(placeBlocks([{ ...size, near: right }], [right], [bar], area)).toEqual([box(634, 200, 300, 60)]);
  });

  it('goes below something that fills the width, and above the bar without a place', () => {
    const wide = box(20, 100, 1160, 40);
    expect(placeBlocks([{ ...size, near: wide }], [wide], [bar], area)).toEqual([box(20, 156, 300, 60)]);
    expect(placeBlocks([size], [], [bar], area)).toEqual([box(450, 600, 300, 60)]);
  });

  it.each([box(100, 200, 200, 40), box(0, 0, 60, 30), box(1150, 760, 50, 40), box(400, 640, 400, 30), undefined])(
    'keeps several blocks about %o on the screen and off each other, the frame and the bar', near => {
      const marks = near ? [near] : [];
      const placed = placeBlocks(Array.from({ length: 4 }, () => ({ ...size, near })), marks, [bar], area);
      const all = [...placed, ...marks];
      for (const [i, a] of placed.entries()) {
        expect(a.left >= 0 && a.top >= 0 && a.right <= area.width && a.bottom <= area.height).toBe(true);
        expect(apart(a, bar)).toBe(true);
        for (const b of all.slice(i + 1)) expect(apart(a, b)).toBe(true);
      }
    });

  it('covers nothing that is to be seen when there is room for it nearby', () => {
    const near = box(100, 200, 200, 40);
    const text = box(310, 190, 500, 80);
    const [placed] = placeBlocks([{ ...size, near }], [near], [bar], area, [text]);
    expect(overlap(placed, text)).toBe(0);
    expect(placed).toEqual(box(100, 124, 300, 60));
    // It stays in the window that it belongs to, also when what it is about is at the bottom.
    const window = box(100, 50, 700, 500);
    const status = box(110, 520, 60, 20);
    const [inside] = placeBlocks([{ ...size, near: status, within: window }], [], [bar], area, [box(180, 515, 400, 30)]);
    expect(inside.bottom).toBeLessThanOrEqual(window.bottom);
    // In a window that is about nothing in particular, it goes to the free part of it.
    const within = box(0, 0, 1200, 660);
    const full = box(0, 300, 1200, 360);
    expect(overlap(placeBlocks([{ ...size, within }], [], [bar], area, [full])[0], full)).toBe(0);
  });

  it('stays on the screen even when nothing is free', () => {
    const all = box(0, 0, 1200, 800);
    const [placed] = placeBlocks([{ ...size, near: all }], [all], [bar], area);
    expect(placed.left >= 0 && placed.top >= 0 && placed.right <= 1200 && placed.bottom <= 800).toBe(true);
  });
});

describe('calmPlaces', () => {
  const picture = (paint: (x: number, y: number) => number) => {
    const bitmap = new Uint8Array(64 * 32 * 4);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) bitmap.fill(paint(x, y), (y * 64 + x) * 4, (y * 64 + x) * 4 + 3);
    return bitmap;
  };
  it('finds where something is to be seen, and whether it is dark there', () => {
    const whole = { x: 0, y: 0, width: 192, height: 96 };
    const night = calmPlaces(picture(() => 20), 64, 32, 3);
    expect([night.busy, night.dark(whole)]).toEqual([[], true]);
    expect(calmPlaces(picture((x, y) => (x >= 16 && x < 32 && y < 8 && x % 2 ? 0 : 240)), 64, 32, 3).busy).toEqual([{ x: 48, y: 0, width: 48, height: 24 }]);
    // A white window on a dark desktop: only the window counts for the words in it.
    const window = calmPlaces(picture(x => (x < 16 ? 240 : 20)), 64, 32, 3);
    expect([window.dark(whole), window.dark({ x: 0, y: 0, width: 48, height: 96 })]).toEqual([true, false]);
  });
});

it('gives only long answers, lists and commands a sheet', () => {
  expect(needsSheet({ text: 'You are muted.', markdown: true })).toBe(false);
  expect(needsSheet({ text: 'Two things:\n- one\n- two', markdown: true })).toBe(true);
  expect(needsSheet({ text: 'a'.repeat(300) })).toBe(true);
  expect(needsSheet({ text: 'Run it?', code: 'dir' })).toBe(true);
});

describe('the page', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const scene: ScreenScene = {
    turn: 3, avoid: [], marks: [{ id: 'm1', box: box(10, 10, 50, 20), pick: 'Hard.txt' }, { id: 'm2', box: box(10, 40, 50, 20) }],
    blocks: [{ id: 'b1', title: 'Two are alike', text: 'Which <b>one</b>?' }, { id: 'b2', text: 'A note' }],
  };
  const show = async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
    let push: (next: ScreenScene | null) => void = () => {};
    const api = {
      ready: vi.fn(async () => scene), onScene: vi.fn((cb: (next: ScreenScene | null) => void) => { push = cb; return () => {}; }),
      presented: vi.fn(), hitRegions: vi.fn(), dismiss: vi.fn(), pick: vi.fn(), copy: vi.fn(async () => true),
    };
    const view = render(<DesktopAssistantBlocks api={api} />);
    await act(async () => {});
    return { api, view, push: (next: ScreenScene | null) => act(() => push(next)) };
  };

  it('shows words from the model as plain text, and says when they are on the screen', async () => {
    const { api, view } = await show();
    expect(screen.getByText('Which <b>one</b>?')).toBeTruthy();
    expect(view.container.querySelector('b')).toBeNull();
    expect(api.presented).toHaveBeenCalledWith(3);
    // Two blocks, a frame that can be chosen, an X on each of the four, and a copy button on the blocks.
    expect(api.hitRegions.mock.calls.at(-1)?.[0]).toHaveLength(9);
  });

  it('copies a text, and draws around what an answer is about', async () => {
    const { api, view, push } = await show();
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0]);
    expect(api.copy).toHaveBeenCalledExactlyOnceWith(scene.blocks[0].id);
    push({ ...scene, turn: 4, marks: [{ id: 'm9', box: box(10, 10, 50, 20), loop: true }] });
    expect(view.container.querySelectorAll('svg.yy-blocks-loop path')).toHaveLength(2);
  });

  it('has an X on every block and frame, and only a choice can be clicked', async () => {
    const { api } = await show();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove note' })[1]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove marking' })[0]);
    expect(api.dismiss.mock.calls).toEqual([['b2'], ['m1']]);
    fireEvent.click(screen.getByRole('button', { name: 'Choose Hard.txt' }));
    expect(api.pick).toHaveBeenCalledExactlyOnceWith('m1');
  });

  it('keeps the other blocks where they are when one goes, and empties the page at the end', async () => {
    const { view, push } = await show();
    const at = () => view.container.querySelector<HTMLElement>('[data-block=b2]')!.style.cssText;
    const before = at();
    push({ ...scene, blocks: [scene.blocks[1]] });
    expect(at()).toBe(before);
    push(null);
    expect(view.container.innerHTML).toBe('');
  });
});
