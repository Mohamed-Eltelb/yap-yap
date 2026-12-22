// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/SettingsModal';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { createDefaultProviders } from '../services/providers/catalog';
import { computeInsights } from '../services/stats';
import type { ProviderConfig, ProviderId, SettingsState } from '../types/app';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  Element.prototype.scrollIntoView = function scrollIntoView() {};
});
const desktop = (value: unknown) => { (window as unknown as { yapyap: unknown }).yapyap = value; };
beforeEach(() => desktop({ platform: 'win32', desktopAssistant: { configure: async () => true } }));
afterEach(() => { cleanup(); delete window.yapyap; });

/** Groq answers and cannot read images; Gemini reads them. */
function models(patch: Partial<Record<ProviderId, Partial<ProviderConfig>>> = {}) {
  const all = createDefaultProviders();
  all.groq = { ...all.groq, apiKey: 'secret-groq-key', llmModel: 'openai/gpt-oss-20b' };
  all.gemini = { ...all.gemini, apiKey: 'secret-gemini-key', llmModel: 'gemini-3.8-flash' };
  for (const [id, value] of Object.entries(patch)) all[id as ProviderId] = { ...all[id as ProviderId], ...value };
  return all;
}

function show(settings: object = {}, providers = models()) {
  const onUpdateSettings = vi.fn();
  render(
    <SettingsModal
      open openTranslationTargets={false} onTranslationTargetsOpened={() => {}} activeTab="settings" onChangeTab={() => {}} onClose={() => {}}
      settings={{ ...DEFAULT_SETTINGS, activeLlmProvider: 'groq', ...settings } as SettingsState} onUpdateSettings={onUpdateSettings}
      providers={providers} onUpdateProvider={() => {}} onRemoveProvider={() => {}} recentStyleSamples={{}}
      onForgetLearnedStyle={() => ({ samples: {}, styleCorrections: {} })} onRestoreLearnedStyle={() => {}} onResetLearnedStyle={() => {}}
      destinations={[]} stats={computeInsights([])} toast={null} importApps={[]} onOpenImport={() => {}} onRunSetup={() => {}}
    />,
  );
  return onUpdateSettings;
}
const part = () => screen.getByText('What the assistant sees').parentElement!;
const everything = () => part().querySelector('details')!;

it.each([undefined, false, true])('has no switch for the mouse and keyboard, whatever was saved (%s)', (value) => {
  show({ desktopAssistantAgent: value });
  expect(screen.queryByRole('switch', { name: /mouse|keyboard/i })).toBeNull();
  expect(part().querySelector('button, input, [role=switch]')).toBeNull();
});

it('says in short what it sees and where that goes, and the rest on request', () => {
  show({ imageProvider: 'gemini' });
  expect(part().querySelector('p')!.textContent).toBe('Sees your screen when you ask it something and while it works: sends what’s in the window in front, with a picture of it, to Google Gemini · gemini-3.8-flash, and what you say to Groq · openai/gpt-oss-20b. It clicks and types without asking for each step.');
  expect(everything().open).toBe(false);
  expect(everything().querySelector('summary')!.textContent).toBe('Everything it sends');
});

it('names everything that is sent, and where, from the providers in use', () => {
  show({ imageProvider: 'gemini' });
  const [sent, microphone, acts, picture, rest, hidden] = [...everything().querySelectorAll('p')].map(p => p.textContent!);
  expect(sent).toMatch(/^For every request and every step, Yap Yap sends this to Google Gemini · gemini-3\.8-flash: your request, your instructions, recent questions and answers, also from earlier days, the steps so far/);
  expect(microphone).toContain('goes to your speech provider');
  expect(acts).toContain('clicks and types without asking');
  for (const item of ['text it typed', 'what the microphone hears', 'your answers to its questions', 'title, text, buttons', 'whichever window is in front', 'That can include parts scrolled out of view', 'internal names', 'field contents', 'names of your open apps']) expect(sent).toContain(item);
  expect(picture).toContain('picture of the window in front goes along each time');
  expect(rest).toContain('go to Groq · openai/gpt-oss-20b');
  expect(hidden).toContain('painted over in the picture. Everything else you can see there is in it');
  expect(document.body.textContent).not.toMatch(/secret-\w+-key/);
});

it('says that a model that reads pictures gets one with every step', () => {
  show({ activeLlmProvider: 'gemini' });
  expect([...everything().querySelectorAll('strong')].map(s => s.textContent)).toEqual(['Google Gemini · gemini-3.8-flash', 'picture of the window in front']);
});

it('says nothing about pictures without an image model', () => {
  show();
  expect(everything().querySelectorAll('p')).toHaveLength(4);
  expect(part().textContent).not.toMatch(/screenshot|picture/i);
  expect(everything().textContent).toMatch(/are left out\.$/);
});

it.each([['no AI provider', { activeLlmProvider: 'none' }, models()], ['an AI provider without a key', {}, models({ groq: { apiKey: '' } })]])(
  'names no destination with %s', (_name, settings, providers) => {
    show(settings, providers);
    expect(part().textContent).toBe('What the assistant seesSet up an AI model in Providers to use the assistant.');
  });

it.each([['on macOS', { platform: 'darwin' }], ['on macOS, whatever the app exposes', { platform: 'darwin', desktopAssistant: { configure: async () => true } }], ['in a browser', undefined]])('is not there %s', (_name, value) => {
  desktop(value);
  show();
  expect(screen.queryByText('What the assistant sees')).toBeNull();
});
