// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeBlocks, type ScreenScene } from '../../electron/desktopAssistantBlocksLayout';
import type { HudHitRect } from '../../electron/hudBounds';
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

  it('stays on the screen even when nothing is free', () => {
    const all = box(0, 0, 1200, 800);
    const [placed] = placeBlocks([{ ...size, near: all }], [all], [bar], area);
    expect(placed.left >= 0 && placed.top >= 0 && placed.right <= 1200 && placed.bottom <= 800).toBe(true);
  });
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
      presented: vi.fn(), hitRegions: vi.fn(), dismiss: vi.fn(), pick: vi.fn(),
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
    // Two blocks, a frame that can be chosen, and an X on each of the four.
    expect(api.hitRegions.mock.calls.at(-1)?.[0]).toHaveLength(7);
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
