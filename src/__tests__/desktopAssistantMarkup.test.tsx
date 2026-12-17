// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DesktopAssistantMarkup } from '../components/DesktopAssistantMarkup';

it('moves the toolbar with arrow keys, keeps it on screen, and resets on double-click', async () => {
  const api = { ready: vi.fn(async () => 'draw' as const), pin: vi.fn(), close: vi.fn() };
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
