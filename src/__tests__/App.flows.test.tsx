// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DictionaryEntry, HistoryItem, SettingsState, Snippet, WritingSample } from '../types/app';
import { version } from '../../package.json';

// Tests stop at the module edges: no microphone, network, sound, or saved store.
const engine = vi.hoisted(() => ({
  transcribeAudio: vi.fn(),
  processTranscriptWithLlm: vi.fn(),
  transformSelectedText: vi.fn(),
  detectWritingStyle: vi.fn(),
}));
vi.mock('../services/providers/engine', async (importActual) => ({ ...await importActual<object>(), ...engine }));

const store = vi.hoisted(() => ({ loaded: undefined as unknown, saves: [] as unknown[] }));
vi.mock('../services/storage', async (importActual) => {
  const actual = await importActual<typeof import('../services/storage')>();
  return {
    ...actual,
    loadPersistedState: vi.fn(async () => store.loaded),
    savePersistedState: vi.fn(async (state: unknown) => { store.saves.push(state); }),
  };
});

const liveService = vi.hoisted(() => ({
  startLiveTranscription: vi.fn(),
}));
vi.mock('../services/live', async (importActual) => ({ ...await importActual<object>(), ...liveService }));

vi.mock('../utils/audioRecorder', async (importActual) => ({
  ...await importActual<object>(),
  startAudioRecording: vi.fn(async () => ({
    stop: async () => ({ blob: new Blob(['audio']), durationMs: 3000, dataUrl: undefined, mimeType: 'audio/webm' }),
    cancel: vi.fn(),
  })),
}));
vi.mock('../utils/sounds', () => ({ playInteractionSound: vi.fn() }));

const { App } = await import('../App');
const { getInitialState, loadPersistedState } = await import('../services/storage');
const { startAudioRecording } = await import('../utils/audioRecorder');

type Context = { application?: string; domain?: string; textBefore?: string; textAfter?: string };
type PasteEdits = { words: string[]; edited?: string };

const desktop = {
  trigger: undefined as ((mode: string) => void) | undefined,
  phase: undefined as ((phase: string) => void) | undefined,
  action: undefined as ((action: { type: string; id?: string }) => void) | undefined,
  transform: undefined as ((id: string | null) => void) | undefined,
  context: {} as Context,
  edits: { words: [] } as PasteEdits,
  api: {} as Record<string, ReturnType<typeof vi.fn>>,
};

function installDesktop() {
  desktop.api = {
    onTriggerMode: vi.fn((callback) => { desktop.trigger = callback; return () => undefined; }),
    onHudAction: vi.fn((callback) => { desktop.action = callback; return () => undefined; }),
    onShortcutPhase: vi.fn((callback) => { desktop.phase = callback; return () => undefined; }),
    onTriggerTransform: vi.fn((callback) => { desktop.transform = callback; return () => undefined; }),
    toggleHud: vi.fn(),
    captureDictationContext: vi.fn(async () => desktop.context),
    captureSelection: vi.fn(),
    preparePaste: vi.fn(),
    pasteText: vi.fn(async () => true),
    pasteHudText: vi.fn<(_text: string, _keepOnClipboard: boolean) => Promise<'confirmed' | 'unverified' | 'not-sent'>>(async () => 'confirmed'),
    replaceSelection: vi.fn(async () => 'confirmed'),
    copyText: vi.fn(async () => undefined),
    watchPasteCorrections: vi.fn(async () => desktop.edits),
    setSystemMute: vi.fn(async () => undefined),
    setShortcutEditorOpen: vi.fn(),
  };
  (window as unknown as { yapyap: unknown }).yapyap = { ...desktop.api, platform: 'win32' };
}

const sample = (category: string, extra: Partial<WritingSample> = {}): WritingSample => ({ category, tone: 'Formal', phrasing: '', ...extra });

let nextId = 0;
function dictation(writingSample?: WritingSample, extra: Partial<HistoryItem> = {}): HistoryItem {
  nextId += 1;
  return {
    id: `h-old-${nextId}`, createdAt: new Date(Date.UTC(2026, 0, nextId)).toISOString(), mode: 'dictate',
    rawText: 'old text', text: 'Old text.', durationMs: 2000, wordCount: 2, wpm: 60, providerId: 'groq', model: 'whisper',
    writingSample, ...extra,
  } as HistoryItem;
}

function seed({ settings = {}, history = [], dictionary = [], snippets = [] }: { settings?: Partial<SettingsState>; history?: HistoryItem[]; dictionary?: DictionaryEntry[]; snippets?: Snippet[] } = {}) {
  const initial = getInitialState();
  store.loaded = {
    ...initial,
    history,
    dictionary,
    snippets,
    providers: { ...initial.providers, groq: { ...initial.providers.groq, apiKey: 'test-key' } },
    settings: {
      ...initial.settings,
      activeSttProvider: 'groq', activeLlmProvider: 'groq', interactionSounds: false, muteWhenDictating: false,
      smartCleanup: true, personalizationEnabled: true, contextAwareness: true, learnFromEdits: true,
      ...settings,
    },
  };
}

/** Records, stops, and waits until the dictation is pasted and its follow-up work has run. */
async function dictate(mode = 'dictate') {
  render(<App />);
  await waitFor(() => expect(desktop.trigger).toBeDefined());
  await act(async () => { desktop.trigger!(mode); });
  await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
  await act(async () => { desktop.action!({ type: 'stop' }); });
  await waitFor(() => expect(mode === 'ask' ? desktop.api.replaceSelection : desktop.api.pasteText).toHaveBeenCalled());
  // Learning and the paste watch run after delivery.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

const lastHud = () => desktop.api.toggleHud.mock.calls.at(-1)?.[1] as { status: string; pauseTip?: unknown } | undefined;

const lastSaved = () => store.saves.at(-1) as { history: HistoryItem[]; dictionary: { word: string }[] };
const cleanupOptions = () => engine.processTranscriptWithLlm.mock.calls[0][3];

beforeAll(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })) as unknown as typeof window.matchMedia;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  HTMLElement.prototype.showPopover = function showPopover() {};
  HTMLElement.prototype.hidePopover = function hidePopover() {};
  Element.prototype.scrollIntoView = function scrollIntoView() {};
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  store.saves = [];
  desktop.trigger = undefined;
  desktop.phase = undefined;
  desktop.action = undefined;
  desktop.transform = undefined;
  desktop.context = { domain: 'mail.google.com', textBefore: '', textAfter: '' };
  desktop.edits = { words: [] };
  installDesktop();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No network in tests'); }));
  engine.transcribeAudio.mockResolvedValue('hey sam see you soon');
  engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Hey Sam. See you soon.' });
  engine.detectWritingStyle.mockResolvedValue(sample('Email', { phrasing: 'Capitalized, periods' }));
  liveService.startLiveTranscription.mockReset();
  liveService.startLiveTranscription.mockReturnValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { yapyap?: unknown }).yapyap;
});

it('lets the floating dictation HUD retry a paste after delivery fails', async () => {
  seed({ settings: { keepOnClipboard: false } });
  Object.assign(window.yapyap!, { isElectron: true });
  desktop.api.pasteText.mockResolvedValueOnce(false);
  await dictate();
  expect(lastHud()).toMatchObject({ status: 'result' });
  expect(desktop.api.preparePaste).toHaveBeenCalledTimes(2);

  desktop.api.pasteHudText.mockResolvedValueOnce('not-sent');
  await act(async () => { desktop.action!({ type: 'paste-result' }); });
  expect(lastHud()).toMatchObject({ status: 'result', resultPaste: 'not-sent' });
  expect(desktop.api.preparePaste).toHaveBeenCalledTimes(3);

  await act(async () => { desktop.action!({ type: 'paste-result' }); });
  expect(desktop.api.pasteHudText).toHaveBeenLastCalledWith('Hey Sam. See you soon.', false);
  expect(lastHud()).toMatchObject({ status: 'idle' });
  expect(lastHud()).not.toHaveProperty('resultText');
});

it('warms manual Windows paste while dictation is transcribing with auto-paste off', async () => {
  seed({ settings: { autoPaste: false } });
  Object.assign(window.yapyap!, { isElectron: true });
  let finish!: (transcript: string) => void;
  engine.transcribeAudio.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  render(<App />);
  await waitFor(() => expect(desktop.trigger).toBeDefined());
  await act(async () => { desktop.trigger!('dictate'); });
  await act(async () => { desktop.action!({ type: 'stop' }); });
  await waitFor(() => expect(finish).toBeDefined());
  expect(lastHud()).toMatchObject({ status: 'processing' });
  expect(desktop.api.preparePaste).toHaveBeenCalledOnce();
  expect(desktop.api.pasteText).not.toHaveBeenCalled();
  await act(async () => { finish('hey sam see you soon'); });
  expect(lastHud()).toMatchObject({ status: 'result' });
});

it('keeps unverified deliveries available without treating them as failed', async () => {
  seed();
  desktop.api.pasteText.mockResolvedValueOnce(false);
  await dictate();
  desktop.api.pasteHudText.mockResolvedValueOnce('unverified');
  await act(async () => { desktop.action!({ type: 'paste-result' }); });
  expect(lastHud()).toMatchObject({ status: 'result', resultPaste: 'unverified' });
});

it('accepts one HUD paste at a time and keeps a dismissed card closed', async () => {
  seed();
  desktop.api.pasteText.mockResolvedValueOnce(false);
  await dictate();
  let finish!: (outcome: 'not-sent') => void;
  desktop.api.pasteHudText.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => {
    desktop.action!({ type: 'paste-result' });
    desktop.action!({ type: 'paste-result' });
  });
  expect(desktop.api.pasteHudText).toHaveBeenCalledTimes(1);
  expect(lastHud()).toMatchObject({ status: 'result', resultPaste: 'pending' });
  await act(async () => { desktop.action!({ type: 'dismiss' }); });
  await act(async () => { finish('not-sent'); });
  expect(lastHud()).toMatchObject({ status: 'idle' });
});

describe('Transforms', () => {
  const selection = { text: 'a roug draft', editable: true, truncated: false };

  it('rewrites through the picker without recording and uses the verified selection paste', async () => {
    seed();
    desktop.api.captureSelection.mockResolvedValue(selection);
    engine.transformSelectedText.mockResolvedValue('A rough draft.');
    render(<App />);
    await waitFor(() => expect(desktop.transform).toBeDefined());
    await act(async () => { desktop.transform!(null); });
    await userEvent.click(await screen.findByRole('button', { name: 'Polish' }));
    await waitFor(() => expect(desktop.api.replaceSelection).toHaveBeenCalledWith(selection, 'A rough draft.', expect.any(Boolean), true));
    expect(startAudioRecording).not.toHaveBeenCalled();
    expect(desktop.api.pasteText).not.toHaveBeenCalled();
  });

  it('shows a copyable result when a direct shortcut cannot replace the original selection', async () => {
    seed();
    desktop.api.captureSelection.mockResolvedValue(selection);
    desktop.api.replaceSelection.mockResolvedValue('not-sent');
    engine.transformSelectedText.mockResolvedValue('A rough draft.');
    render(<App />);
    await waitFor(() => expect(desktop.transform).toBeDefined());
    await act(async () => { desktop.transform!('polish'); });
    expect(await screen.findByText('A rough draft.')).toBeTruthy();
    expect(screen.getByText('The selection couldn’t be replaced.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Copy result' }));
    expect(desktop.api.copyText).toHaveBeenCalledWith('A rough draft.');
  });

  it('offers Copy without a paste error when the selection is read-only', async () => {
    seed();
    desktop.api.captureSelection.mockResolvedValue({ ...selection, editable: false });
    engine.transformSelectedText.mockResolvedValue('A rough draft.');
    render(<App />);
    await waitFor(() => expect(desktop.transform).toBeDefined());
    await act(async () => { desktop.transform!('polish'); });
    expect(await screen.findByText('Copy the rewrite to use it elsewhere.')).toBeTruthy();
    expect(desktop.api.replaceSelection).not.toHaveBeenCalled();
    const copy = screen.getByRole('button', { name: 'Copy result' });
    expect(copy.textContent).toBe('Copy');
    await userEvent.click(copy);
    expect(desktop.api.copyText).toHaveBeenCalledWith('A rough draft.');
  });

  it.each(['confirmed', 'unverified'] as const)('closes the HUD silently after a %s Prompt Engineer paste', async (delivery) => {
    seed();
    desktop.api.captureSelection.mockResolvedValue(selection);
    desktop.api.replaceSelection.mockResolvedValue(delivery);
    const prompt = '**Objective**\n\nHelp the user.\n\n1. Explain the term.';
    engine.transformSelectedText.mockResolvedValue(prompt);
    render(<App />);
    await waitFor(() => expect(desktop.transform).toBeDefined());
    await act(async () => { desktop.transform!('prompt-engineer'); });
    expect(desktop.api.replaceSelection).toHaveBeenCalledWith(selection, prompt, expect.any(Boolean), true);
    expect(lastHud()).toMatchObject({ status: 'idle' });
    expect(screen.queryByRole('region', { name: 'Transform result' })).toBeNull();
  });

  it('does not send a truncated selection to the provider', async () => {
    seed();
    desktop.api.captureSelection.mockResolvedValue({ ...selection, truncated: true });
    render(<App />);
    await waitFor(() => expect(desktop.transform).toBeDefined());
    await act(async () => { desktop.transform!('polish'); });
    expect(await screen.findByText('Select a shorter passage and try again.')).toBeTruthy();
    expect(engine.transformSelectedText).not.toHaveBeenCalled();
  });

  it('discards a reply that arrives after cancellation', async () => {
    seed();
    desktop.api.captureSelection.mockResolvedValue(selection);
    let finish!: (text: string) => void;
    engine.transformSelectedText.mockReturnValue(new Promise<string>((resolve) => { finish = resolve; }));
    render(<App />);
    await waitFor(() => expect(desktop.transform).toBeDefined());
    await act(async () => { desktop.transform!('polish'); });
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel transform' }));
    await act(async () => { finish('A rough draft.'); });
    expect(desktop.api.replaceSelection).not.toHaveBeenCalled();
    expect(screen.queryByText('A rough draft.')).toBeNull();
  });

  it('persists a custom prompt with its recorded shortcut', async () => {
    seed();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Transforms' }));
    await user.click(screen.getByRole('button', { name: 'New transform' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Make a list');
    await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Turn the selection into a list.');
    await user.click(screen.getByRole('button', { name: 'Set shortcut' }));
    await user.keyboard('{Control>}{Shift>}{F9}{/Shift}{/Control}');
    expect(screen.getByRole('alert').textContent).toContain('already in use');
    await user.click(screen.getByRole('button', { name: 'Set shortcut' }));
    await user.keyboard('{Control>}{Shift>}{F8}{/Shift}{/Control}');
    await user.click(screen.getByRole('button', { name: 'Save transform' }));
    const saved = store.saves.at(-1) as { settings: SettingsState };
    expect(saved.settings.transforms.at(-1)).toMatchObject({
      name: 'Make a list',
      prompt: 'Turn the selection into a list.',
      shortcut: ['Left Ctrl', 'Left Shift', 'F8'],
    });
  });
});

describe('Startup updates', () => {
  it.each(['retry', 'dismiss'] as const)('keeps offline notes unread until %s', async (action) => {
    seed({ settings: { lastSeenVersion: '0.0.1' } });
    const getReleaseNotes = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ version, body: 'Recovered release notes', url: 'https://yapyapapp.site/release-notes.html' });
    Object.assign(window.yapyap!, {
      updates: { get: vi.fn(async () => ({ status: 'idle' })), onState: vi.fn(() => () => undefined), getReleaseNotes },
    });
    render(<App />);
    await screen.findByText(/Couldn’t load the release notes/);
    const seenVersion = () => (store.saves.at(-1) as { settings: SettingsState }).settings.lastSeenVersion;
    expect(seenVersion()).toBe('0.0.1');
    await userEvent.click(screen.getByRole('button', { name: action === 'retry' ? 'Try again' : 'Got it' }));
    await waitFor(() => expect(seenVersion()).toBe(version));
  });

  it('waits for saved preferences before offering the floating update HUD', async () => {
    seed({ settings: { floatingHud: false, lastSeenVersion: version } });
    let finishLoading!: (state: Awaited<ReturnType<typeof loadPersistedState>>) => void;
    vi.mocked(loadPersistedState).mockImplementationOnce(() => new Promise(resolve => { finishLoading = resolve; }));
    const get = vi.fn(async () => ({ status: 'available', method: 'install', version: '9.0.0', fromStartup: true }));
    Object.assign(window.yapyap!, { isElectron: true, updates: { get, onState: vi.fn(() => () => undefined) } });
    await act(async () => { render(<App />); });
    expect(get).toHaveBeenCalled();
    expect(lastHud()?.status).toBe('idle');
    await act(async () => { finishLoading(store.loaded as Awaited<ReturnType<typeof loadPersistedState>>); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    expect(desktop.api.toggleHud.mock.calls.some(([visible]) => visible)).toBe(false);
  });
});

describe('Ask anything rewrite', () => {
  it.each([false, true])('uses the current preview retry preference (%s) even when the old switches were off', async (retryEditorCopy) => {
    const savedSettings = { retryEditorCopy, askAboutSelection: true, askCopySelection: false, askReplaceSelection: false, askOpenWebsites: false };
    seed({ settings: savedSettings });
    const selection = { text: 'Original', truncated: false, editable: true, viaCopy: true, windowId: '42' };
    desktop.api.captureSelection.mockResolvedValue(selection);
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Rewritten', replaceSelection: true });

    await dictate('ask');

    expect(desktop.api.captureSelection).toHaveBeenCalledExactlyOnceWith(true, retryEditorCopy);
    expect(cleanupOptions()).toMatchObject({ canOpenWebsites: true, canReplaceSelection: true });
    expect(desktop.api.replaceSelection).toHaveBeenCalledExactlyOnceWith(selection, 'Rewritten', false, true);
    expect(lastHud()?.status).toBe('idle');
  });

  it.each(['forever', 'never'] as const)('closes the HUD after an unverified paste with %s history', async (historyRetention) => {
    seed({ settings: { historyRetention } });
    desktop.api.captureSelection.mockResolvedValue({ text: 'Original', truncated: false, editable: true, windowId: '42' });
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: '**Rewritten**', replaceSelection: true });
    desktop.api.replaceSelection.mockResolvedValue('unverified');

    await dictate('ask');

    expect(lastHud()?.status).toBe('idle');
    if (historyRetention === 'forever') {
      expect(lastSaved().history[0]).toMatchObject({ text: '**Rewritten**', rewroteSelection: true });
    }
  });

  it.each([true, false])('keeps the rewrite card when paste was unsent and clipboard retention is %s', async (keepOnClipboard) => {
    seed({ settings: { keepOnClipboard } });
    desktop.api.captureSelection.mockResolvedValue({ text: 'Original', truncated: false, editable: true, windowId: '42' });
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: '**Rewritten**', replaceSelection: true });
    desktop.api.replaceSelection.mockResolvedValue('not-sent');

    await dictate('ask');

    expect(lastHud()).toMatchObject({ status: 'result', rewritePaste: 'not-sent', resultText: '**Rewritten**' });
    expect(desktop.api.replaceSelection).toHaveBeenCalledTimes(1);
    expect(desktop.api.pasteText).not.toHaveBeenCalled();
    expect(desktop.api.copyText.mock.calls).toEqual(keepOnClipboard ? [['**Rewritten**']] : []);
  });

  it('hands a Linux editable selection rewrite to desktop.replaceSelection', async () => {
    (window as unknown as { yapyap: Record<string, unknown> }).yapyap.platform = 'linux';
    seed();
    const selection = { text: 'Original', truncated: false, editable: true };
    desktop.api.captureSelection.mockResolvedValue(selection);
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Rewritten', replaceSelection: true });

    await dictate('ask');

    expect(desktop.api.replaceSelection).toHaveBeenCalledExactlyOnceWith(selection, 'Rewritten', false, true);
    expect(desktop.api.pasteText).not.toHaveBeenCalled();
    expect(lastHud()?.status).toBe('idle');
  });

  it('delegates macOS rewrites to the guarded desktop replacement', async () => {
    (window as unknown as { yapyap: Record<string, unknown> }).yapyap.platform = 'darwin';
    seed();
    const selection = { text: 'Original', truncated: false, editable: true, macTarget: 'field identity' };
    desktop.api.captureSelection.mockResolvedValue(selection);
    desktop.api.replaceSelection.mockResolvedValue('not-sent');
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Rewritten', replaceSelection: true });

    await dictate('ask');

    expect(desktop.api.replaceSelection).toHaveBeenCalledExactlyOnceWith(selection, 'Rewritten', false, true);
    expect(desktop.api.pasteText).not.toHaveBeenCalled();
    expect(lastHud()).toMatchObject({ status: 'result', rewritePaste: 'not-sent' });
  });
});

describe('Dictation flow', () => {
  it('leaves the clipboard alone when a paste fails and Keep on clipboard is off', async () => {
    seed();
    desktop.api.pasteText.mockResolvedValue(false);
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('Hey Sam. See you soon.', false);
    expect(desktop.api.copyText).not.toHaveBeenCalled();
  });

  it('keeps the result on the clipboard when Keep on clipboard is on', async () => {
    seed({ settings: { keepOnClipboard: true } });
    desktop.api.pasteText.mockResolvedValue(false);
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('Hey Sam. See you soon.', true);
    await waitFor(() => expect(desktop.api.copyText).toHaveBeenCalledWith('Hey Sam. See you soon.'));
  });

  it('cleans up, pastes, and learns the style of a dictation', async () => {
    seed();
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('Hey Sam. See you soon.', false);
    expect(engine.detectWritingStyle).toHaveBeenCalledWith('hey sam see you soon', expect.anything(), expect.objectContaining({ category: 'Email' }));
    await waitFor(() => expect(lastSaved().history[0]).toMatchObject({ text: 'Hey Sam. See you soon.', writingSource: 'mail.google.com', writingSample: { category: 'Email' } }));
  });

  it('drops a dictation cancelled while it is still processing', async () => {
    seed();
    let finish: (text: string) => void = () => undefined;
    engine.transcribeAudio.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(engine.transcribeAudio).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'cancel' }); });
    await act(async () => {
      finish('hey sam see you soon');
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(desktop.api.pasteText).not.toHaveBeenCalled();
    expect(lastSaved().history).toHaveLength(0);
    expect(lastHud()?.status).toBe('cancelled');
  });

  it('brings back a dictation cancelled while processing with Undo', async () => {
    seed();
    engine.transcribeAudio.mockReturnValueOnce(new Promise<string>(() => undefined));
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(engine.transcribeAudio).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'cancel' }); });
    expect(lastHud()?.status).toBe('cancelled');
    await act(async () => {
      desktop.action!({ type: 'undo' });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(engine.transcribeAudio).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(desktop.api.pasteText).toHaveBeenCalledWith('Hey Sam. See you soon.', false));
  });

  it('pauses and resumes the recording, and finishing clears the pause', async () => {
    seed();
    const session = {
      stop: async () => ({ blob: new Blob(['audio']), durationMs: 3000, dataUrl: undefined, mimeType: 'audio/webm' }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    vi.mocked(startAudioRecording).mockResolvedValueOnce(session as unknown as Awaited<ReturnType<typeof startAudioRecording>>);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'pause' }); });
    expect(session.pause).toHaveBeenCalledTimes(1);
    expect(lastHud()).toMatchObject({ status: 'recording', paused: true });
    await act(async () => { desktop.action!({ type: 'resume' }); });
    expect(session.resume).toHaveBeenCalledTimes(1);
    expect(lastHud()).toMatchObject({ status: 'recording', paused: false });
    await act(async () => { desktop.action!({ type: 'pause' }); });
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(desktop.api.pasteText).toHaveBeenCalled());
    const sent = desktop.api.toggleHud.mock.calls.map((call) => call[1] as { status: string; paused?: boolean });
    expect(sent.some((hud) => hud.status === 'processing' && hud.paused)).toBe(false);
  });

  it('shows the pause tip on the first recording only, until the user pauses', async () => {
    seed();
    const session = () => ({
      stop: async () => ({ blob: new Blob(['audio']), durationMs: 3000, dataUrl: undefined, mimeType: 'audio/webm' }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    }) as unknown as Awaited<ReturnType<typeof startAudioRecording>>;
    vi.mocked(startAudioRecording).mockResolvedValueOnce(session()).mockResolvedValueOnce(session());
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    expect(lastHud()).toMatchObject({ status: 'recording', pauseTip: { keys: ['Right Alt'] } });
    await act(async () => { desktop.action!({ type: 'pause' }); });
    expect(lastHud()?.pauseTip).toBeUndefined();
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(desktop.api.pasteText).toHaveBeenCalled());
    await waitFor(() => expect(lastHud()?.status).not.toBe('processing'));
    // Triggers within 350ms of each other count as one press.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(lastHud()?.status).toBe('recording'));
    expect(lastHud()?.pauseTip).toBeUndefined();
  });

  it('quietly drops a recording stopped right after it started', async () => {
    seed();
    vi.mocked(startAudioRecording).mockResolvedValueOnce({
      stop: async () => ({ blob: new Blob([]), durationMs: 150, dataUrl: undefined, mimeType: 'audio/webm' }),
      cancel: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof startAudioRecording>>);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(engine.transcribeAudio).not.toHaveBeenCalled();
    expect(lastHud()?.status).toBe('processing');
    await waitFor(() => expect(lastHud()).toMatchObject({ status: 'notice', noticeText: 'No speech detected' }), { timeout: 1500 });
  });

  it('drops a recording in which nothing was said', async () => {
    seed();
    vi.mocked(startAudioRecording).mockResolvedValueOnce({
      stop: async () => ({ blob: new Blob(['audio']), durationMs: 4000, dataUrl: undefined, mimeType: 'audio/webm', heardSpeech: false }),
      cancel: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof startAudioRecording>>);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(engine.transcribeAudio).not.toHaveBeenCalled();
    expect(lastHud()?.status).toBe('processing');
    await waitFor(() => expect(lastHud()).toMatchObject({ status: 'notice', noticeText: 'No speech detected' }), { timeout: 1500 });
  });

  it('records with strong noise reduction only when it is on', async () => {
    seed({ settings: { strongNoiseReduction: true } });
    await dictate();
    expect(vi.mocked(startAudioRecording).mock.calls[0][2]).toEqual({ strongNoiseReduction: true });
  });

  it('transcribes in the languages the user speaks, auto-detecting by default', async () => {
    expect(getInitialState().settings.spokenLanguages).toEqual([]);
    seed({ settings: { spokenLanguages: ['Arabic'] } });
    await dictate();
    expect(engine.transcribeAudio.mock.calls[0][2]).toMatchObject({ spokenLanguages: ['Arabic'] });
  });

  it('keeps strong noise reduction off by default', () => {
    expect(getInitialState().settings.strongNoiseReduction).toBe(false);
  });

  it('closes the shortcut placeholder when no API key is set', async () => {
    seed();
    const loaded = store.loaded as { providers: Record<string, { apiKey: string }> };
    loaded.providers.groq.apiKey = '';
    render(<App />);
    await waitFor(() => expect(desktop.phase).toBeDefined());
    await act(async () => { desktop.phase!('armed'); });
    expect(lastHud()?.status).toBe('armed');
    await act(async () => { desktop.trigger!('dictate'); });
    expect(lastHud()?.status).toBe('idle');
  });

  it('keeps an error on screen when Alt is pressed without a shortcut', async () => {
    seed();
    engine.transcribeAudio.mockRejectedValueOnce(new Error('Network down'));
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(lastHud()?.status).toBe('error'));
    await act(async () => { desktop.phase!('armed'); desktop.phase!('closed'); });
    expect(lastHud()?.status).toBe('error');
  });

  it('dictates into Yap Yap while Settings is open', async () => {
    seed();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(desktop.api.pasteText).toHaveBeenCalledWith('Hey Sam. See you soon.', false));
    expect(desktop.api.setShortcutEditorOpen).not.toHaveBeenCalledWith(true);
  });

  it('ignores the dictation shortcut while a shortcut field is recording keys', async () => {
    seed();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<App />);
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.click(screen.getAllByRole('button', { name: /^Edit Dictate shortcut 1/ })[0]);
    expect(desktop.api.setShortcutEditorOpen).toHaveBeenLastCalledWith(true);
    await act(async () => { desktop.trigger!('dictate'); });
    expect(desktop.api.onHudAction).toHaveBeenCalled();
    expect(lastHud()?.status ?? 'idle').not.toBe('recording');
    expect(engine.transcribeAudio).not.toHaveBeenCalled();
  });

  it('does not apply a style learned from a single dictation', async () => {
    seed({ history: [dictation(sample('Email'))] });
    await dictate();
    expect(cleanupOptions().writingStyles).toEqual([]);
  });

  it('applies a learned style after 3 dictations', async () => {
    seed({ history: [1, 2, 3].map(() => dictation(sample('Email'))) });
    await dictate();
    expect(cleanupOptions().writingStyles).toEqual([expect.objectContaining({ category: 'Email', count: 3 })]);
  });

  it('counts a hand-corrected dictation right away', async () => {
    seed({ history: [dictation(sample('Email', { phrasing: 'Sentence case' }), { writingCorrection: true, writingCorrectedAt: '2026-01-02T00:00:00.000Z' })] });
    await dictate();
    expect(cleanupOptions().writingStyles).toEqual([expect.objectContaining({ category: 'Email', corrections: 1 })]);
  });

  it('cleans up but learns nothing where the user chose Don\'t learn here', async () => {
    seed({ settings: { sourceCategories: { 'mail.google.com': 'off' } } });
    desktop.edits = { words: [], edited: 'hey sam see you soon' };
    await dictate();

    expect(engine.processTranscriptWithLlm).toHaveBeenCalled();
    expect(engine.detectWritingStyle).not.toHaveBeenCalled();
    expect(lastSaved().history[0].writingSample).toBeUndefined();
  });

  it('keeps applying writing rules with personalization off, but learns and watches nothing', async () => {
    seed({ settings: { personalizationEnabled: false, writingPreferences: 'Write numbers as digits' } });
    await dictate();

    expect(cleanupOptions()).toMatchObject({ writingPreferences: 'Write numbers as digits', writingStyles: undefined });
    expect(engine.detectWritingStyle).not.toHaveBeenCalled();
    expect(desktop.api.watchPasteCorrections).not.toHaveBeenCalled();
  });

  it('does not read the text after a paste with Learn from my edits off', async () => {
    seed({ settings: { learnFromEdits: false } });
    await dictate();
    expect(desktop.api.watchPasteCorrections).not.toHaveBeenCalled();
  });

  it('sends the text near the caret only with context awareness on', async () => {
    seed({ settings: { contextAwareness: false } });
    desktop.context = { domain: 'mail.google.com', textBefore: 'Hi Sam,', textAfter: 'Thanks' };
    await dictate();

    expect(cleanupOptions().destination).toEqual({ domain: 'mail.google.com', application: undefined, textBefore: undefined, textAfter: undefined });
    expect(engine.detectWritingStyle.mock.calls[0][2].existingWriting).toBeUndefined();
  });

  it('tells cleanup when the focused field is empty', async () => {
    seed();
    await dictate();

    expect(cleanupOptions().destination).toMatchObject({ textBefore: '', textAfter: '' });
    expect(desktop.api.pasteText).toHaveBeenCalledWith('Hey Sam. See you soon.', false);
  });

  it('inserts a dictated word between the two sides of the caret', async () => {
    seed();
    desktop.context = { textBefore: "It doesn't open for ", textAfter: ' if it pasted.' };
    engine.transcribeAudio.mockResolvedValue('Polishing.');
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'polishing' });
    await dictate();

    expect(cleanupOptions().destination).toMatchObject(desktop.context);
    expect(desktop.api.pasteText).toHaveBeenCalledWith('polishing', false);
  });

  it('keeps a space between a mid-caret insertion and the following word', async () => {
    seed();
    desktop.context = { textBefore: 'Hello ', textAfter: 'brave world.' };
    engine.transcribeAudio.mockResolvedValue('Very.');
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Very' });
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('very ', false);
  });

  it('pastes the raw transcript at the caret with cleanup set to None', async () => {
    seed({ settings: { smartCleanup: false } });
    desktop.context = { textBefore: 'It does not open for', textAfter: ' if it pasted.' };
    engine.transcribeAudio.mockResolvedValue('Polishing');
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('Polishing', false);
  });
});

describe('Live transcription flow', () => {
  function makeLive(overrides: Partial<import('../services/live').LiveTranscription> = {}) {
    return {
      providerId: 'groq' as const,
      input: { kind: 'container' as const },
      push: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      finish: vi.fn(async () => 'live words'),
      abort: vi.fn(),
      ...overrides,
    };
  }

  it('streams when the setting is on', async () => {
    seed({ settings: { liveTranscription: true, smartCleanup: false } });
    const live = makeLive();
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    await dictate();

    const options = vi.mocked(startAudioRecording).mock.calls[0][2] as { taps?: { onChunk?: (c: Blob) => void } };
    expect(options?.taps?.onChunk).toEqual(expect.any(Function));
    const chunk = new Blob(['chunk']);
    options.taps!.onChunk!(chunk);
    expect(live.push).toHaveBeenCalledWith(chunk);
    expect(desktop.api.pasteText).toHaveBeenCalledWith('live words', false);
    expect(engine.transcribeAudio).not.toHaveBeenCalled();
  });

  it('does not stream when the setting is off', async () => {
    seed({ settings: { liveTranscription: false } });
    await dictate();

    expect(liveService.startLiveTranscription).not.toHaveBeenCalled();
    expect(vi.mocked(startAudioRecording).mock.calls[0][2]).toEqual({ strongNoiseReduction: false });
  });

  it('uploads when live fails', async () => {
    seed({ settings: { liveTranscription: true } });
    const live = makeLive({ finish: vi.fn(async () => { throw new Error('socket dropped'); }) });
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    engine.transcribeAudio.mockResolvedValueOnce('uploaded words');
    engine.processTranscriptWithLlm.mockResolvedValueOnce({ finalText: 'Uploaded words.' });
    await dictate();

    expect(live.abort).toHaveBeenCalled();
    expect(engine.transcribeAudio).toHaveBeenCalledTimes(1);
    expect(desktop.api.pasteText).toHaveBeenCalledWith('Uploaded words.', false);
  });

  it('pause and resume reach the live session', async () => {
    seed({ settings: { liveTranscription: true } });
    const live = makeLive();
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    const session = {
      stop: async () => ({ blob: new Blob(['audio']), durationMs: 3000, dataUrl: undefined, mimeType: 'audio/webm' }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    vi.mocked(startAudioRecording).mockResolvedValueOnce(session as unknown as Awaited<ReturnType<typeof startAudioRecording>>);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'pause' }); });
    expect(live.pause).toHaveBeenCalledTimes(1);
    await act(async () => { desktop.action!({ type: 'resume' }); });
    expect(live.resume).toHaveBeenCalledTimes(1);
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(desktop.api.pasteText).toHaveBeenCalled());
  });

  it('cancel aborts the live session and Undo uploads', async () => {
    let clock = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      seed({ settings: { liveTranscription: true } });
      const live = makeLive();
      liveService.startLiveTranscription.mockReturnValueOnce(live);
      engine.transcribeAudio.mockResolvedValueOnce('undo uploaded words');
      engine.processTranscriptWithLlm.mockResolvedValueOnce({ finalText: 'Undo uploaded words.' });
      render(<App />);
      await waitFor(() => expect(desktop.trigger).toBeDefined());
      await act(async () => { desktop.trigger!('dictate'); });
      await waitFor(() => expect(lastHud()?.status).toBe('recording'));
      clock += 1500;
      await act(async () => { desktop.action!({ type: 'cancel' }); });
      expect(live.abort).toHaveBeenCalledTimes(1);
      expect(lastHud()?.status).toBe('cancelled');
      await act(async () => {
        desktop.action!({ type: 'undo' });
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      await waitFor(() => expect(desktop.api.pasteText).toHaveBeenCalledWith('Undo uploaded words.', false));
      expect(engine.transcribeAudio).toHaveBeenCalledTimes(1);
      expect(live.finish).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('a failed start aborts the live session', async () => {
    seed({ settings: { liveTranscription: true } });
    const live = makeLive();
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    vi.mocked(startAudioRecording).mockRejectedValueOnce(new Error('Mic denied'));
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(lastHud()?.status).toBe('error'));
    expect(live.abort).toHaveBeenCalledTimes(1);
  });

  it('cancelling mid-processing aborts pending live finish and never calls transcribeAudio', async () => {
    seed({ settings: { liveTranscription: true } });
    const live = makeLive({ finish: vi.fn(() => new Promise<string>(() => undefined)) });
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(live.finish).toHaveBeenCalledTimes(1));

    await act(async () => { desktop.action!({ type: 'cancel' }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(live.abort).toHaveBeenCalledTimes(1);
    expect(engine.transcribeAudio).not.toHaveBeenCalled();
    expect(desktop.api.pasteText).not.toHaveBeenCalled();
    expect(lastHud()?.status).toBe('cancelled');
  });

  it('aborts the socket immediately when cancelled while the recorder is still flushing', async () => {
    seed({ settings: { liveTranscription: true } });
    const live = makeLive();
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    type Recorder = Awaited<ReturnType<typeof startAudioRecording>>;
    let finishStop!: (value: Awaited<ReturnType<Recorder['stop']>>) => void;
    const stop = vi.fn(() => new Promise<Awaited<ReturnType<Recorder['stop']>>>((resolve) => {
      finishStop = resolve;
    }));
    vi.mocked(startAudioRecording).mockResolvedValueOnce({ stop, cancel: vi.fn(), pause: vi.fn(), resume: vi.fn() });
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await act(async () => { desktop.action!({ type: 'stop' }); });
    expect(stop).toHaveBeenCalledTimes(1);

    await act(async () => { desktop.action!({ type: 'cancel' }); });
    expect(live.abort).toHaveBeenCalledTimes(1);
    await act(async () => finishStop({
      blob: new Blob(['recording']),
      durationMs: 2000,
      dataUrl: 'data:audio/webm;base64,YQ==',
      mimeType: 'audio/webm',
    }));
    expect(live.finish).not.toHaveBeenCalled();
    expect(engine.transcribeAudio).not.toHaveBeenCalled();
  });

  it('wires pcm16 tap and aborts live when taps.pcm.onError fires', async () => {
    seed({ settings: { liveTranscription: true, smartCleanup: false } });
    const live = makeLive({ input: { kind: 'pcm16', sampleRate: 16000 } });
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(lastHud()?.status).toBe('recording'));

    const options = vi.mocked(startAudioRecording).mock.calls[0][2] as {
      taps?: {
        pcm?: {
          sampleRate: number;
          onFrame: (samples: Int16Array) => void;
          onError?: (err: unknown) => void;
        };
      };
    };
    expect(options.taps?.pcm?.sampleRate).toBe(16000);
    const frame = Int16Array.of(10, -20);
    options.taps!.pcm!.onFrame(frame);
    expect(live.push).toHaveBeenCalledWith(frame);

    options.taps!.pcm!.onError?.(new Error('worklet failed'));
    expect(live.abort).toHaveBeenCalledTimes(1);

    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(engine.transcribeAudio).toHaveBeenCalledTimes(1));
    expect(live.finish).not.toHaveBeenCalled();
  });

  it('aborts the live session for an empty recording', async () => {
    seed({ settings: { liveTranscription: true } });
    const live = makeLive();
    liveService.startLiveTranscription.mockReturnValueOnce(live);
    vi.mocked(startAudioRecording).mockResolvedValueOnce({
      stop: async () => ({ blob: new Blob([]), durationMs: 150, dataUrl: undefined, mimeType: 'audio/webm' }),
      cancel: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof startAudioRecording>>);
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    await act(async () => { desktop.trigger!('dictate'); });
    await waitFor(() => expect(desktop.api.onHudAction).toHaveBeenCalled());
    await act(async () => { desktop.action!({ type: 'stop' }); });
    await waitFor(() => expect(lastHud()).toMatchObject({ status: 'notice', noticeText: 'No speech detected' }), { timeout: 1500 });

    expect(live.abort).toHaveBeenCalledTimes(1);
    expect(live.finish).not.toHaveBeenCalled();
    expect(engine.transcribeAudio).not.toHaveBeenCalled();
  });

  it('aborts the live session on a <1 s slip-cancel', async () => {
    let clock = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      seed({ settings: { liveTranscription: true } });
      const live = makeLive();
      liveService.startLiveTranscription.mockReturnValueOnce(live);
      const cancel = vi.fn();
      vi.mocked(startAudioRecording).mockResolvedValueOnce({
        stop: async () => ({ blob: new Blob(['audio']), durationMs: 300, dataUrl: undefined, mimeType: 'audio/webm' }),
        cancel,
      } as unknown as Awaited<ReturnType<typeof startAudioRecording>>);
      render(<App />);
      await waitFor(() => expect(desktop.trigger).toBeDefined());
      await act(async () => { desktop.trigger!('dictate'); });
      await waitFor(() => expect(lastHud()?.status).toBe('recording'));
      clock += 300;
      await act(async () => { desktop.action!({ type: 'cancel' }); });

      expect(live.abort).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(live.finish).not.toHaveBeenCalled();
      expect(engine.transcribeAudio).not.toHaveBeenCalled();
      expect(lastHud()?.status).toBe('idle');
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('Starting styles', () => {
  it('applies a picked style from the first dictation in that kind of place', async () => {
    seed({ settings: { styleCorrections: { Messaging: { tone: 'Casual', phrasing: 'all lowercase, light punctuation, no period at the end' } } } });
    desktop.context = { domain: 'web.whatsapp.com', textBefore: '', textAfter: '' };
    await dictate();
    expect(cleanupOptions().writingStyles).toEqual([expect.objectContaining({ category: 'Messaging', phrasing: 'all lowercase, light punctuation, no period at the end' })]);
  });
});

describe('Default writing style', () => {
  it('applies the default style in a kind of place with nothing picked or learned', async () => {
    seed({ settings: { defaultStyle: 'very-casual' } });
    desktop.context = { domain: 'app.slack.com', textBefore: '', textAfter: '' };
    await dictate();
    expect(cleanupOptions().writingStyles).toEqual([expect.objectContaining({ category: 'Work messaging', phrasing: expect.stringMatching(/lowercase/) })]);
  });
});

describe('Snippets', () => {
  const signature: Snippet = { id: 's-1', trigger: 'my signature', expansion: 'best,\nSam Lee', createdAt: '2026-01-01T00:00:00.000Z' };

  it('pastes a snippet exactly as saved when only its trigger is said, with no cleanup or learning', async () => {
    seed({ snippets: [signature] });
    engine.transcribeAudio.mockResolvedValue('My signature.');
    desktop.context = { domain: 'mail.google.com', textBefore: 'Thanks for the help. ', textAfter: '' };
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('best,\nSam Lee', false);
    expect(engine.processTranscriptWithLlm).not.toHaveBeenCalled();
    expect(engine.detectWritingStyle).not.toHaveBeenCalled();
    await waitFor(() => expect(lastSaved().history[0].text).toBe('best,\nSam Lee'));
  });

  it('expands a trigger inside a sentence after cleanup and learns nothing from it', async () => {
    seed({ snippets: [signature] });
    desktop.edits = { words: [], edited: 'talk soon, best, sam lee' };
    engine.transcribeAudio.mockResolvedValue('talk soon my signature');
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Talk soon. My signature.' });
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('Talk soon. best,\nSam Lee', false);
    expect(engine.processTranscriptWithLlm.mock.calls[0][0]).toBe('talk soon my signature');
    // Cleanup is asked to keep the phrase, and never sees the text it inserts.
    const options = engine.processTranscriptWithLlm.mock.calls[0][3];
    expect(options.keepPhrases).toEqual(['my signature']);
    expect(JSON.stringify(options)).not.toContain('Sam Lee');
    expect(engine.detectWritingStyle).not.toHaveBeenCalled();
    expect(lastSaved().dictionary.map((entry) => entry.word)).not.toContain('Sam Lee');
  });

  it('leaves a trigger the recognizer punctuated inside, even when cleanup drops that punctuation', async () => {
    seed({ snippets: [{ ...signature, trigger: 'my address12', expansion: 'egypt' }] });
    engine.transcribeAudio.mockResolvedValue('My address: 12 October City.');
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'My address 12 October City.' });
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('My address 12 October City.', false);
    expect(engine.processTranscriptWithLlm.mock.calls[0][3].keepPhrases).toEqual([]);
  });

  it('expands a trigger cleanup wrote plainly when the recognizer wrote it in words the app cannot read', async () => {
    seed({ snippets: [{ ...signature, trigger: 'عنوان 121', expansion: 'مثر' }] });
    engine.transcribeAudio.mockResolvedValue('عنوان مية وواحد وعشرين، مصر');
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'عنوان 121، مصر' });
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('مثر، مصر', false);
  });

  it('undoes and redoes the AI edit of a dictation, keeping dictionary spellings and snippets', async () => {
    seed({
      history: [dictation(undefined, { rawText: 'um send it to my address 12 please, yep yep', text: 'Send it to egypt, please, Yap Yap.', plainText: 'um send it to egypt please, Yap Yap' })],
      snippets: [{ ...signature, trigger: 'my address12', expansion: 'egypt' }],
      dictionary: [{ id: 'd1', word: 'Yap Yap', heardAs: 'yep yep', source: 'manual', createdAt: '2026-01-01T00:00:00.000Z' }],
    });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^History$/ }));
    const menu = async () => user.click(screen.getAllByRole('button', { name: 'More actions' })[0]);

    await menu();
    await user.click(screen.getByRole('button', { name: 'Undo AI edit' }));
    await waitFor(() => expect(lastSaved().history[0]).toMatchObject({ text: 'um send it to egypt please, Yap Yap', aiText: 'Send it to egypt, please, Yap Yap.' }));

    await menu();
    await user.click(screen.getByRole('button', { name: 'Redo AI edit' }));
    await waitFor(() => expect(lastSaved().history[0].text).toBe('Send it to egypt, please, Yap Yap.'));
    expect(lastSaved().history[0].aiText).toBeUndefined();
  });

  it('saves the text without the AI edit with each dictation, and undo uses it as saved', async () => {
    seed({ dictionary: [{ id: 'd1', word: 'Sam', heardAs: 'sem', source: 'manual', createdAt: '2026-01-01T00:00:00.000Z' }] });
    engine.transcribeAudio.mockResolvedValue('hey sem see you soon');
    await dictate();
    await waitFor(() => expect(lastSaved().history[0].plainText).toBe('hey Sam see you soon'));
    cleanup();

    // A later dictionary change does not alter what undo shows.
    seed({ history: [dictation(undefined, { rawText: 'hey sem', text: 'Hey Sam.', plainText: 'hey Sam' })] });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^History$/ }));
    await user.click(screen.getAllByRole('button', { name: 'More actions' })[0]);
    await user.click(screen.getByRole('button', { name: 'Undo AI edit' }));
    await waitFor(() => expect(lastSaved().history[0].text).toBe('hey Sam'));
  });

  it('offers no AI edit to undo when cleanup changed nothing, or for a dictation saved before undo existed', async () => {
    seed({ history: [dictation(undefined, { rawText: 'Hello there.', text: 'Hello there.', plainText: 'Hello there.' }), dictation(undefined, { rawText: 'hi', text: 'Hi.' })] });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^History$/ }));
    await user.click(screen.getAllByRole('button', { name: 'More actions' })[0]);
    expect(screen.queryByRole('button', { name: 'Undo AI edit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'More actions' })[1]);
    expect(screen.queryByRole('button', { name: 'Undo AI edit' })).toBeNull();
  });

  it('retries a cancelled dictation with its recording fetched from the desktop store', async () => {
    seed({ history: [dictation(undefined, { rawText: '', text: '', outcome: 'cancelled', audioSaved: true })] });
    const loadAudio = vi.fn(async () => 'data:audio/webm;base64,AAAA');
    (window as unknown as { yapyap: Record<string, unknown> }).yapyap.loadAudio = loadAudio;
    // The recording comes back as a data URL, which the app turns into audio with fetch.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('audio')));
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^History$/ }));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(loadAudio).toHaveBeenCalledWith(lastSaved().history[0].id));
    await waitFor(() => expect(engine.transcribeAudio).toHaveBeenCalled());
  });

  it('expands with cleanup off and with personalization off', async () => {
    seed({ snippets: [signature], settings: { smartCleanup: false, personalizationEnabled: false } });
    engine.transcribeAudio.mockResolvedValue('talk soon my signature');
    await dictate();
    expect(desktop.api.pasteText).toHaveBeenCalledWith('talk soon best,\nSam Lee', false);
  });

  it('does not expand a translation', async () => {
    seed({ snippets: [signature], settings: { translationTargets: ['Spanish'] } });
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'my signature' });
    await dictate('translate');
    expect(desktop.api.pasteText).toHaveBeenCalledWith('my signature', false);
  });
});

describe('Dictionary replacements', () => {
  const handoff: DictionaryEntry = { id: 'd-1', word: 'handoff', source: 'manual', createdAt: '2026-01-01T00:00:00.000Z', heardAs: 'hand of' };

  it('replaces a heard-as spelling after cleanup, in History and the paste', async () => {
    seed({ dictionary: [handoff] });
    engine.processTranscriptWithLlm.mockResolvedValue({ finalText: 'Hand of is done.' });
    await dictate();

    expect(desktop.api.pasteText).toHaveBeenCalledWith('Handoff is done.', false);
    expect(engine.transcribeAudio.mock.calls[0][2].dictionaryWords).toEqual(['handoff']);
    await waitFor(() => expect(lastSaved().history[0].text).toBe('Handoff is done.'));
  });

  it('replaces a heard-as spelling with cleanup off', async () => {
    seed({ dictionary: [handoff], settings: { smartCleanup: false } });
    engine.transcribeAudio.mockResolvedValue('the hand of is done');
    await dictate();

    expect(engine.processTranscriptWithLlm).not.toHaveBeenCalled();
    expect(desktop.api.pasteText).toHaveBeenCalledWith('the handoff is done', false);
  });
});

describe('Learning from edits after a paste', () => {
  it('learns the style of the corrected text and adds respelled words to the dictionary', async () => {
    seed();
    desktop.edits = { words: ['Supabase'], edited: 'hey sam see you soon' };
    engine.detectWritingStyle
      .mockResolvedValueOnce(sample('Email', { phrasing: 'Capitalized, periods' }))
      .mockResolvedValueOnce(sample('Email', { phrasing: 'all lowercase, no punctuation', fromUserText: true }));
    await dictate();

    expect(desktop.api.watchPasteCorrections).toHaveBeenCalledWith('Hey Sam. See you soon.');
    await waitFor(() => expect(engine.detectWritingStyle).toHaveBeenCalledTimes(2));
    expect(engine.detectWritingStyle.mock.calls[1]).toEqual(['hey sam see you soon', expect.anything(), expect.objectContaining({ before: 'Hey Sam. See you soon.' })]);
    await waitFor(() => expect(lastSaved().history[0].writingSample).toMatchObject({ phrasing: 'all lowercase, no punctuation', fromUserText: true, fromEdit: true }));
    expect(lastSaved().dictionary.map((entry) => entry.word)).toContain('Supabase');
  });

  it('ignores an edit that only changes words', async () => {
    seed();
    desktop.edits = { words: [], edited: 'Hey Sam. See you tomorrow.' };
    await dictate();
    expect(engine.detectWritingStyle).toHaveBeenCalledTimes(1);
  });
});

describe('First-run setup', () => {
  it('shows on a fresh install and is saved as done when skipped', async () => {
    seed();
    (store.loaded as { providers: Record<string, { apiKey: string }> }).providers.groq.apiKey = '';
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Talk. Yap Yap types.' })).toBeTruthy();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Skip setup' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Talk. Yap Yap types.' })).toBeNull());
    await waitFor(() => expect((store.saves.at(-1) as { settings: SettingsState }).settings.onboardingDone).toBe(true));
  });

  it('never shows for someone who already set up a provider', async () => {
    seed();
    render(<App />);
    await waitFor(() => expect(desktop.trigger).toBeDefined());
    expect(screen.queryByRole('heading', { name: 'Talk. Yap Yap types.' })).toBeNull();
  });
});
