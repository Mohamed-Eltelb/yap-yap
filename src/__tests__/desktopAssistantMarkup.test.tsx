// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopAssistantMarkup } from '../components/DesktopAssistantMarkup';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function markupBridge() {
  return { ready: vi.fn(async () => 'draw' as const), layout: vi.fn(async () => null), ask: vi.fn(async (_area: unknown) => true), pin: vi.fn(), close: vi.fn(), cancelSession: vi.fn(), highlightPresented: vi.fn() };
}

it('Escape in the drawing window cancels the assistant, not just markup', async () => {
  const api = markupBridge();
  render(<DesktopAssistantMarkup api={api} />);
  await screen.findByRole('group', { name: 'Screen markup' });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(api.cancelSession).toHaveBeenCalledOnce();
  expect(api.close).not.toHaveBeenCalled();
});

it('the Close markup button returns to the assistant without canceling its session', async () => {
  const api = markupBridge();
  render(<DesktopAssistantMarkup api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Close markup' }));
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.cancelSession).not.toHaveBeenCalled();
});

it('moves the toolbar with arrow keys, keeps it on screen, and resets on double-click', async () => {
  const api = markupBridge();
  render(<DesktopAssistantMarkup api={api} />);
  const grip = await screen.findByRole('button', { name: 'Move toolbar' });
  const toolbar = screen.getByRole('group', { name: 'Screen markup' });

  fireEvent.keyDown(grip, { key: 'ArrowRight' });
  fireEvent.keyDown(grip, { key: 'ArrowDown', shiftKey: true });
  expect(toolbar.style.left).toBe('10px');
  expect(toolbar.style.top).toBe('40px');

  fireEvent.keyDown(grip, { key: 'ArrowLeft', shiftKey: true });
  expect(toolbar.style.left).toBe('0px');

  fireEvent.doubleClick(grip);
  expect(toolbar.style.left).toBe('');
  expect(toolbar.dataset.placed).toBe('false');
});

it('asks about the last box, inside its stroke, with the toolbar hidden while the screen is read', async () => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} });
  Object.assign(Element.prototype, { setPointerCapture() {}, releasePointerCapture() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  const api = markupBridge();
  let finishAsk!: (sent: boolean) => void;
  api.ask.mockImplementationOnce(() => new Promise(resolve => { finishAsk = resolve; }));
  const view = render(<DesktopAssistantMarkup api={api} />);
  const askButton = await screen.findByRole('button', { name: 'Ask' });
  expect(askButton).toHaveProperty('disabled', true);

  fireEvent.click(screen.getByRole('button', { name: 'Box an area' }));
  const canvas = view.container.querySelector('.yy-markup-canvas')!;
  fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 100, clientY: 120 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 300, clientY: 220 });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 300, clientY: 220 });
  expect(askButton).toHaveProperty('disabled', false);

  fireEvent.click(askButton);
  const main = view.container.querySelector('.yy-markup') as HTMLElement;
  expect(main.dataset.capturing).toBe('true');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(api.ask).toHaveBeenCalledExactlyOnceWith({ left: 103, top: 123, right: 297, bottom: 217 });
  await act(async () => finishAsk(false));
  expect(main.dataset.capturing).toBeUndefined();
  expect(screen.getByRole('status').textContent).toBe('Couldn’t capture that area. Try again.');
  vi.unstubAllGlobals();
});
