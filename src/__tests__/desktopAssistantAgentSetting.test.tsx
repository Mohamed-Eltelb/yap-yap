// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopAssistantPanelView } from '../components/DesktopAssistantPanel';
import { SettingsModal } from '../components/SettingsModal';
import { DEFAULT_SETTINGS } from '../data/seedData';
import { createDefaultProviders } from '../services/providers/catalog';
import { computeInsights } from '../services/stats';
import type { ProviderConfig, ProviderId, SettingsState } from '../types/app';

const LABEL = 'Let the assistant use my mouse and keyboard';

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
const toggle = () => screen.getByRole('switch', { name: LABEL });
const disclosure = () => document.getElementById(toggle().getAttribute('aria-describedby')!)!;

describe('the setting', () => {
  it.each([[undefined, 'false'], ['true', 'false'], [1, 'false'], [false, 'false'], [true, 'true']])('shows a saved %s as %s', (value, checked) => {
    show({ desktopAssistantAgent: value });
    expect(toggle().getAttribute('aria-checked')).toBe(checked);
  });

  it('saves true when turned on and false when turned off', () => {
    const update = show();
    fireEvent.click(toggle());
    expect(update).toHaveBeenCalledExactlyOnceWith({ desktopAssistantAgent: true });
    cleanup();
    const off = show({ desktopAssistantAgent: true });
    fireEvent.click(toggle());
    expect(off).toHaveBeenCalledExactlyOnceWith({ desktopAssistantAgent: false });
  });

  it('names everything that is sent, and where, from the providers in use', () => {
    show({ imageProvider: 'gemini' });
    const [sent, microphone, acts, picture, rest, hidden] = [...disclosure().querySelectorAll('p')].map(p => p.textContent!);
    expect(sent).toMatch(/^For every request and every step, Yap Yap sends this to Google Gemini · gemini-3\.8-flash: your request, recent questions and answers, also from earlier days, the steps so far/);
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
    expect([...disclosure().querySelectorAll('strong')].map(s => s.textContent)).toEqual(['Google Gemini · gemini-3.8-flash', 'picture of the window in front']);
  });

  it('says nothing about pictures without an image model', () => {
    show();
    expect(disclosure().querySelectorAll('p')).toHaveLength(4);
    expect(disclosure().textContent).not.toMatch(/screenshot|picture/i);
    expect(disclosure().textContent).toMatch(/are left out\.$/);
  });

  it.each([['no AI provider', { activeLlmProvider: 'none' }, models()], ['an AI provider without a key', {}, models({ groq: { apiKey: '' } })]])(
    'cannot be turned on with %s, names no destination, and can still be turned off', (_name, settings, providers) => {
      const update = show(settings, providers);
      expect(disclosure().textContent).toBe('Set up an AI model in Providers to use this.');
      // Still reachable, so that a screen reader can read why.
      expect(toggle().getAttribute('aria-disabled')).toBe('true');
      expect(toggle().hasAttribute('disabled')).toBe(false);
      toggle().focus();
      expect(document.activeElement).toBe(toggle());
      fireEvent.click(toggle());
      expect(update).not.toHaveBeenCalled();
      cleanup();
      const off = show({ ...settings, desktopAssistantAgent: true }, providers);
      expect(toggle().hasAttribute('aria-disabled')).toBe(false);
      fireEvent.click(toggle());
      expect(off).toHaveBeenCalledExactlyOnceWith({ desktopAssistantAgent: false });
    });

  it.each([['on macOS', { platform: 'darwin' }], ['on macOS, whatever the app exposes', { platform: 'darwin', desktopAssistant: { configure: async () => true } }], ['in a browser', undefined]])('is not there %s', (_name, value) => {
    desktop(value);
    show({ desktopAssistantAgent: true });
    expect(screen.queryByRole('switch', { name: LABEL })).toBeNull();
  });
});

describe('the offer card', () => {
  const offer = (destinations: { text: string; image?: string }) => {
    const control = vi.fn();
    render(<DesktopAssistantPanelView control={control} state={{ phase: 'preview', id: 't', token: 'grant', command: '',
      title: 'Let Yap Yap use your mouse and keyboard?', agent: { kind: 'offer', destinations } }} />);
    return control;
  };

  it('says the same as the setting, word for word', () => {
    show({ imageProvider: 'gemini' });
    const said = disclosure().textContent;
    const [image, , text] = [...disclosure().querySelectorAll('strong')].map(s => s.textContent!);
    cleanup();
    offer({ text, image });
    const region = screen.getByRole('region', { name: 'What is sent' });
    expect(region.textContent).toBe(said);
  });

  it.each([
    [{ text: 'Groq · a', image: 'Gemini · b' }, 'Sees your screen when you ask it something and while it works: sends what’s in the window in front, with a picture of it, to Gemini · b, and what you say to Groq · a. It clicks and types without asking for each step.'],
    [{ text: 'Groq · a' }, 'Sees your screen when you ask it something and while it works: sends what’s in the window in front to Groq · a. It clicks and types without asking for each step.'],
  ])('says the main thing above the text that scrolls', (destinations, summary) => {
    offer(destinations);
    const said = screen.getByText((_, element) => element?.tagName === 'P' && element.textContent === summary);
    const region = screen.getByRole('region', { name: 'What is sent' });
    expect(region.contains(said)).toBe(false);
    expect(said.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const yes = screen.getByRole('button', { name: 'Turn on' });
    expect(yes.getAttribute('aria-describedby')!.split(' ')[0]).toBe(said.id);
  });

  it('is announced by its own title', () => {
    offer({ text: 'Groq · a' });
    expect(screen.getByRole('status').textContent).toBe('Let Yap Yap use your mouse and keyboard? Microphone off.');
  });

  it('keeps its two buttons outside the text that scrolls, which the keyboard can reach', () => {
    const control = offer({ text: 'Groq · a', image: 'Gemini · b' });
    const region = screen.getByRole('region', { name: 'What is sent' });
    expect(region.tabIndex).toBe(0);
    const no = screen.getByRole('button', { name: 'Not now' });
    const yes = screen.getByRole('button', { name: 'Turn on' });
    expect(region.contains(no) || region.contains(yes)).toBe(false);
    for (const id of yes.getAttribute('aria-describedby')!.split(' ')) expect(document.getElementById(id)!.textContent).toContain('Groq · a');
    fireEvent.click(no);
    fireEvent.click(yes);
    expect(control.mock.calls).toEqual([['reject', 'grant'], ['approve', 'grant']]);
  });

  it('does not mention screenshots without an image model', () => {
    offer({ text: 'Groq · a' });
    expect(document.body.textContent).toContain('Groq · a');
    expect(document.body.textContent).not.toMatch(/screenshot/i);
  });

  it('shows a destination as text only', () => {
    offer({ text: '<img src=x> **x** [y](https://example.com)' });
    const region = screen.getByRole('region', { name: 'What is sent' });
    expect(region.textContent).toContain('<img src=x> **x** [y](https://example.com)');
    expect(document.querySelector('main img, main a')).toBeNull();
  });
});
