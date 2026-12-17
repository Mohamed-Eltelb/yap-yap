// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopAssistantRegion } from '../components/DesktopAssistantRegion';

afterEach(cleanup);
const preview = { token: 'approved-fixture', dataUrl: 'data:image/png;base64,Ag==', width: 40, height: 50 };

function boundary(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

function fakeBridge() {
  return {
    ready: vi.fn(async () => ({ destination: 'OpenAI' })),
    capture: vi.fn(async () => preview),
    send: vi.fn(async () => true),
    cancel: vi.fn(async () => {}),
  };
}

async function draw() {
  const scene = await screen.findByRole('region', { name: 'Draw a screen region' });
  fireEvent(scene, boundary('pointerdown', 160, 140));
  fireEvent(scene, boundary('pointermove', 90, 80));
  fireEvent(scene, boundary('pointerup', 90, 80));
}

it('shows the frozen exact crop and provider before enabling a separate explicit Send', async () => {
  const api = fakeBridge();
  render(<DesktopAssistantRegion api={api} />);
  await draw();
  expect(api.capture).toHaveBeenCalledExactlyOnceWith({ left: 90, top: 80, right: 160, bottom: 140 });
  const image = await screen.findByRole('img', { name: 'Exact crop to be sent' });
  expect(image.getAttribute('src')).toBe(preview.dataUrl);
  expect(api.send).not.toHaveBeenCalled();

  const ask = screen.getByRole('textbox', { name: 'Your question' });
  expect(document.activeElement).toBe(ask);
  const submit = screen.getByRole('button', { name: 'Send to OpenAI' }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(ask, { target: { value: '  What does this button do?  ' } });
  expect(api.send).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await waitFor(() => expect(api.send).toHaveBeenCalledExactlyOnceWith(preview.token, 'What does this button do?'));
});

it('discards a preview on Cancel without calling Send', async () => {
  const api = fakeBridge();
  render(<DesktopAssistantRegion api={api} />);
  await draw();
  await screen.findByRole('img', { name: 'Exact crop to be sent' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: 'Do not send this.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel without sending' }));
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(false);
  expect(api.send).not.toHaveBeenCalled();
  expect(screen.queryByRole('img')).toBeNull();
});

it('ignores a capture resolving after the reader cancels the session with Escape', async () => {
  const api = fakeBridge();
  let resolve!: (value: typeof preview) => void;
  api.capture.mockImplementationOnce(() => new Promise(next => { resolve = next; }));
  render(<DesktopAssistantRegion api={api} />);
  await draw();
  fireEvent.keyDown(window, { key: 'Escape' });
  await act(async () => resolve(preview));
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(true);
  expect(api.send).not.toHaveBeenCalled();
  expect(screen.queryByRole('img')).toBeNull();
});
