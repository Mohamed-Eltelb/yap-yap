// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/SettingsModal';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { createDefaultProviders } from '../services/providers/catalog';
import { computeInsights } from '../services/stats';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  Element.prototype.scrollIntoView = function scrollIntoView() {};
});

afterEach(cleanup);

it('defaults liveTranscription to false and toggles it from Audio settings', () => {
  expect(DEFAULT_SETTINGS.liveTranscription).toBe(false);

  const onUpdateSettings = vi.fn();
  render(
    <SettingsModal
      open
      openTranslationTargets={false}
      onTranslationTargetsOpened={() => {}}
      activeTab="settings"
      onChangeTab={() => {}}
      onClose={() => {}}
      settings={DEFAULT_SETTINGS}
      onUpdateSettings={onUpdateSettings}
      providers={createDefaultProviders()}
      onUpdateProvider={() => {}}
      onRemoveProvider={() => {}}
      recentStyleSamples={{}}
      onForgetLearnedStyle={() => ({ samples: {}, styleCorrections: {} })}
      onRestoreLearnedStyle={() => {}}
      onResetLearnedStyle={() => {}}
      destinations={[]}
      stats={computeInsights([])}
      toast={null}
      importApps={[]}
      onOpenImport={() => {}}
      onRunSetup={() => {}}
    />,
  );

  const toggle = screen.getByRole('switch', { name: 'Transcribe while you speak' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  fireEvent.click(toggle);
  expect(onUpdateSettings).toHaveBeenCalledWith({ liveTranscription: true });
});
