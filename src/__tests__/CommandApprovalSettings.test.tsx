// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/SettingsModal';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { createDefaultProviders } from '../services/providers/catalog';
import { computeInsights } from '../services/stats';
import type { SettingsState } from '../types/app';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  Element.prototype.scrollIntoView = function scrollIntoView() {};
  (window as unknown as { yapyap: unknown }).yapyap = { desktopAssistant: { configure: async () => true } };
});

afterEach(cleanup);

function show(settings: SettingsState) {
  const onUpdateSettings = vi.fn();
  render(
    <SettingsModal
      open
      openTranslationTargets={false}
      onTranslationTargetsOpened={() => {}}
      activeTab="settings"
      onChangeTab={() => {}}
      onClose={() => {}}
      settings={settings}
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
  return onUpdateSettings;
}

it('has no choice for commands, also when one was saved before', () => {
  show({ ...DEFAULT_SETTINGS, ...{ desktopAssistantCommands: false, desktopAssistantCommandApproval: 'full' } });
  expect(screen.getByText('Assistant memory')).toBeTruthy();
  expect(screen.queryByText('Assistant commands')).toBeNull();
  // There is nothing to choose, but it says what happens.
  expect(screen.getByText(/runs commands that only read information on its own/)).toBeTruthy();
  expect(screen.queryByRole('radio', { name: /Approve for me|Full access|Ask for approval/ })).toBeNull();
});
