// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopAssistantMarkup } from '../components/DesktopAssistantMarkup';

afterEach(cleanup);

function markupBridge() {
  return { ready: vi.fn(async () => 'draw' as const), layout: vi.fn(async () => null), pin: vi.fn(), close: vi.fn(), cancelSession: vi.fn(), highlightPresented: vi.fn() };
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
