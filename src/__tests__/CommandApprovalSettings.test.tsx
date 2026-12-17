// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

it('asks before each command by default, and offers Off, Approve for me and Full access', () => {
  const update = show(DEFAULT_SETTINGS);
  expect(screen.getByRole('radio', { name: /Ask for approval/ })).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: /Approve for me/ }));
  expect(update).toHaveBeenLastCalledWith({ desktopAssistantCommands: true, desktopAssistantCommandApproval: 'safe' });
  fireEvent.click(screen.getByRole('radio', { name: /Full access/ }));
  expect(update).toHaveBeenLastCalledWith({ desktopAssistantCommands: true, desktopAssistantCommandApproval: 'full' });
  fireEvent.click(screen.getByRole('radio', { name: /^Off/ }));
  expect(update).toHaveBeenLastCalledWith({ desktopAssistantCommands: false });
});

it('shows Off when commands were turned off with the old switch', () => {
  show({ ...DEFAULT_SETTINGS, desktopAssistantCommands: false, desktopAssistantCommandApproval: 'full' });
  expect(screen.getByRole('radio', { name: /^Off/ })).toHaveProperty('checked', true);
});
