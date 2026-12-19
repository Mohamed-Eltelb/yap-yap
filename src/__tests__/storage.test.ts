import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInitialState, hasHistoryAudio, loadHistoryAudio, loadPersistedState, sanitizeLoadedState, savePersistedState } from '../services/storage';
import type { HistoryItem } from '../types/app';

type Saved = { history: Array<Partial<HistoryItem> & { audioSaved?: boolean }> };

function desktopStore(loaded: unknown, result: boolean | undefined = true) {
  const saves: Saved[] = [];
  vi.stubGlobal('window', {
    yapyap: {
      loadStore: vi.fn(async () => loaded),
      saveStore: vi.fn(async (data: Saved) => { saves.push(data); return result; }),
      loadAudio: vi.fn(async (id: string) => ({ e: 'data:audio/webm;base64,EEE', k: 'data:audio/webm;base64,KKK' })[id] ?? null),
    },
  });
  return saves;
}

const item = (id: string, audioDataUrl?: string) =>
  ({ id, text: id, audioDataUrl, createdAt: new Date().toISOString() }) as unknown as HistoryItem;

describe('Desktop store saves', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends a recording once and a marker after that', async () => {
    const saves = desktopStore(null);
    const state = { ...getInitialState(), history: [item('a', 'data:audio/webm;base64,AAA')] };
    await savePersistedState(state);
    await savePersistedState(state);
    expect(saves[0].history[0].audioDataUrl).toBe('data:audio/webm;base64,AAA');
    expect(saves[1].history[0]).toMatchObject({ audioDataUrl: undefined, audioSaved: true });
  });

  it('treats recordings loaded from disk as already saved', async () => {
    const loaded = { ...getInitialState(), history: [item('b', 'data:audio/webm;base64,BBB')] };
    const saves = desktopStore(loaded);
    const state = await loadPersistedState();
    await savePersistedState({ ...state, history: [...state.history, item('c', 'data:audio/webm;base64,CCC')] });
    expect(saves[0].history.find((h) => h.id === 'b')).toMatchObject({ audioDataUrl: undefined, audioSaved: true });
    expect(saves[0].history.find((h) => h.id === 'c')?.audioDataUrl).toBe('data:audio/webm;base64,CCC');
  });

  it('resends a recording when the store could not write it', async () => {
    const saves = desktopStore(null, false);
    const state = { ...getInitialState(), history: [item('d', 'data:audio/webm;base64,DDD')] };
    await savePersistedState(state);
    await savePersistedState(state);
    expect(saves[1].history[0].audioDataUrl).toBe('data:audio/webm;base64,DDD');
  });
});

describe('Recordings loaded on demand', () => {
  afterEach(() => vi.unstubAllGlobals());

  // The desktop store sends a marker instead of each recording, so startup does not move them all.
  it('keeps the marker when saving, so the store never deletes recordings it did not send', async () => {
    const loaded = { ...getInitialState(), history: [{ ...item('e'), audioSaved: true }] };
    const saves = desktopStore(loaded);
    const state = await loadPersistedState();
    expect(hasHistoryAudio(state.history[0])).toBe(true);
    await savePersistedState(state);
    expect(saves[0].history[0]).toMatchObject({ id: 'e', audioSaved: true });
  });

  it('loads stored recordings in the background while starting, outside the saved state', async () => {
    const loaded = { ...getInitialState(), history: [{ ...item('k'), audioSaved: true }, item('h')] };
    const saves = desktopStore(loaded);
    const loadAudio = (window as unknown as { yapyap: { loadAudio: ReturnType<typeof vi.fn> } }).yapyap.loadAudio;
    const state = await loadPersistedState();
    expect(loadAudio).toHaveBeenCalledTimes(1);
    expect(state.history[0].audioDataUrl).toBeUndefined();
    expect(await loadHistoryAudio(state.history[0])).toBe('data:audio/webm;base64,KKK');
    expect(loadAudio).toHaveBeenCalledTimes(1);
    await savePersistedState(state);
    expect(saves[0].history[0].audioDataUrl).toBeUndefined();
  });

  it('fetches a stored recording only when asked', async () => {
    desktopStore(null);
    expect(await loadHistoryAudio({ ...item('e'), audioSaved: true })).toBe('data:audio/webm;base64,EEE');
    expect(await loadHistoryAudio(item('f', 'data:audio/webm;base64,FFF'))).toBe('data:audio/webm;base64,FFF');
    expect(await loadHistoryAudio(item('g'))).toBeUndefined();
    expect(hasHistoryAudio(item('g'))).toBe(false);
  });
});

describe('Whether a save reached the desktop store', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is true only when the store says so', async () => {
    const state = getInitialState();
    desktopStore(null);
    expect(await savePersistedState(state)).toBe(true);
    desktopStore(null, false);
    expect(await savePersistedState(state)).toBe(false);
    desktopStore(null);
    vi.mocked(window.yapyap!.saveStore!).mockRejectedValueOnce(new Error('closed'));
    expect(await savePersistedState(state)).toBe(false);
    vi.stubGlobal('window', {});
    expect(await savePersistedState(state)).toBe(false);
  });
});

describe('Using the mouse and keyboard, as loaded', () => {
  const loaded = (value?: unknown) => sanitizeLoadedState({ settings: { ...getInitialState().settings, ...(value === undefined ? {} : { desktopAssistantAgent: value }) } as never }).settings.desktopAssistantAgent;

  it('is off for a new install, an older file, and anything but exactly true', () => {
    expect(getInitialState().settings.desktopAssistantAgent).toBeUndefined();
    for (const value of [undefined, null, false, 'true', 'on', 1, {}, [true]]) expect(loaded(value)).toBeUndefined();
    expect(loaded(true)).toBe(true);
  });
});
