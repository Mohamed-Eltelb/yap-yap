// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopAssistantMarkup } from '../components/DesktopAssistantMarkup';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('acknowledges highlight after a mounted, nonempty ring has had a paint opportunity', async () => {
  let next = 1;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = next++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const stepFrame = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(cb => cb(0));
  };
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(30);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30);
  const api = {
    ready: vi.fn(async () => 'highlight' as const),
    layout: vi.fn(async () => ({ ring: { x: 0, y: 0, width: 53, height: 52 }, tip: { x: 26, y: 26 }, flipX: false, flipY: false })),
    highlightPresented: vi.fn(),
    ask: vi.fn(),
    pin: vi.fn(),
    close: vi.fn(),
    cancelSession: vi.fn(),
  };
  const view = render(<DesktopAssistantMarkup api={api} />);
  await act(async () => {});
  expect(view.container.querySelector('.yy-markup-focus')).not.toBeNull();
  expect(api.highlightPresented).not.toHaveBeenCalled();
  stepFrame();
  expect(api.highlightPresented).not.toHaveBeenCalled();
  stepFrame();
  expect(api.highlightPresented).toHaveBeenCalledTimes(1);
});
