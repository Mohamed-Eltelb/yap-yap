// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Sidebar } from '../components/Sidebar';
import { getInitialState } from '../services/storage';

const noop = () => {};
const sidebar = (onStartDictation = noop) => render(
  <Sidebar activeNav="home" onSelectNav={noop} onOpenModal={noop} onStartDictation={onStartDictation} appearance="light"
    onChangeAppearance={noop} providers={getInitialState().providers} activeSttProvider="groq"
    activeLlmProvider="groq" smartCleanup cleanupLevel="light" onUpdateSettings={noop} onUpdateProvider={noop}
    dismissedQuickCard={false} onDismissQuickCard={noop} isRecording={false} />,
);

afterEach(() => {
  cleanup();
  delete (window as { yapyap?: unknown }).yapyap;
});

it('offers Ask assistant in place of Quick dictate when the assistant is available', async () => {
  const start = vi.fn().mockResolvedValue(true);
  (window as { yapyap?: unknown }).yapyap = { desktopAssistant: { start } };
  sidebar();
  expect(screen.queryByText('Quick dictate')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Ask assistant/ }));
  expect(start).toHaveBeenCalledOnce();
});

it('keeps Quick dictate where there is no assistant', () => {
  const onStartDictation = vi.fn();
  sidebar(onStartDictation);
  expect(screen.queryByText('Ask assistant')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Quick dictate' }));
  expect(onStartDictation).toHaveBeenCalledWith('dictate');
});
