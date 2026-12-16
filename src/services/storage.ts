import { removeDuplicateShortcuts } from '../../electron/shortcutBindings';
import { readTransforms, readTransformShortcut } from './transforms';
import {
  DEFAULT_SETTINGS,
  PC_SHORTCUTS,
  defaultShortcuts,
  INITIAL_DICTIONARY,
  createInitialHistory,
} from '../data/seedData';
import { createDefaultProviders, PROVIDER_CATALOG } from './providers/catalog';
import { assignHistoryIds } from './historyImport';
import { parseRetainedStyles, parseSnippets, readHeardAs, STYLE_PRESETS, parseSourceCategories, parseStyleCorrections, parseWritingPreferences } from './personalization';
import {
  DictionaryEntry,
  HistoryItem,
  StyleCorrections,
  ProviderConfig,
  ProviderId,
  SettingsState,
  Snippet,
} from '../types/app';

export interface PersistedAppState {
  settings: SettingsState;
  providers: Record<ProviderId, ProviderConfig>;
  history: HistoryItem[];
  dictionary: DictionaryEntry[];
  snippets: Snippet[];
}

const STORAGE_KEY = 'yapyap_app_state_v2';
const LEGACY_STORAGE_KEY = 'yapyap_app_state_v1';
const IDB_NAME = 'yapyap_local_db';
const IDB_STORE = 'app_state';
const IDB_KEY = 'root';

const LEGACY_SEED_DICT_IDS = new Set([
  'd1',
  'd2',
  'd3',
  'd4',
  'd5',
  'd6',
  'd7',
  'd8',
]);

function currentPlatform(): string | undefined {
  return typeof window === 'undefined' ? undefined : window.yapyap?.platform;
}

/**
 * Mac shortcuts still on the Right Alt defaults (Yap Yap 1.6.1 and earlier) move to Fn,
 * which a Mac keyboard has. Shortcuts the user chose are kept.
 */
export function withPlatformShortcuts(
  shortcuts: SettingsState['shortcuts'],
  platform: string | undefined,
): SettingsState['shortcuts'] {
  if (platform !== 'darwin') return shortcuts;
  const mac = defaultShortcuts(platform);
  const same = (a: string[][], b: string[][]) => JSON.stringify(a) === JSON.stringify(b);
  return {
    dictate: same(shortcuts.dictate, PC_SHORTCUTS.dictate) ? mac.dictate : shortcuts.dictate,
    translate: same(shortcuts.translate, PC_SHORTCUTS.translate) ? mac.translate : shortcuts.translate,
    ask: same(shortcuts.ask, PC_SHORTCUTS.ask) ? mac.ask : shortcuts.ask,
  };
}

/** Moves a Mac's old defaults to Fn once; after that the user's shortcuts are left alone. */
export function migrateMacShortcuts(
  shortcuts: SettingsState['shortcuts'],
  platform: string | undefined,
  migrated: boolean,
): SettingsState['shortcuts'] {
  return migrated ? shortcuts : withPlatformShortcuts(shortcuts, platform);
}

export function getInitialState(): PersistedAppState {
  return {
    settings: {
      ...DEFAULT_SETTINGS,
      shortcuts: defaultShortcuts(currentPlatform()),
      macShortcutsMigrated: currentPlatform() === 'darwin' ? true : undefined,
    },
    providers: createDefaultProviders(),
    history: createInitialHistory(),
    dictionary: INITIAL_DICTIONARY,
    snippets: [],
  };
}

function openLocalIndexedDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readFromIndexedDb(): Promise<Partial<PersistedAppState> | null> {
  const db = await openLocalIndexedDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as Partial<PersistedAppState>) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeToIndexedDb(state: PersistedAppState): Promise<void> {
  const db = await openLocalIndexedDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(state, IDB_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

const DEPRECATED_STT_MIGRATIONS: Partial<Record<ProviderId, Record<string, string>>> = {
  openai: {
    'whisper-1': 'gpt-transcribe',
    'gpt-4o-mini-transcribe': 'gpt-transcribe',
    'gpt-4o-transcribe': 'gpt-transcribe',
  },
  elevenlabs: {
    scribe_v1: 'scribe_v3',
  },
  gemini: {
    'gemini-1.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.0-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
    'gemini-3.5-flash': 'gemini-3.5-flash-lite',
    'gemini-3.7-flash': 'gemini-3.8-flash',
  },
};

const DEPRECATED_LLM_MIGRATIONS: Partial<Record<ProviderId, Record<string, string>>> = {
  openai: {
    'gpt-4o-mini': 'gpt-6-luna',
    'gpt-4o': 'gpt-6-luna',
    'gpt-4.1-mini': 'gpt-6-luna',
    'gpt-4.1': 'gpt-6.1-terra',
    'gpt-5-mini': 'gpt-6-luna',
    'gpt-6.1-sol': 'gpt-6.2-sol',
    'gpt-6-astra': 'gpt-6.2-astra',
  },
  groq: {
    'llama-3.3-70b-versatile': 'openai/gpt-oss-20b',
    'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
    'qwen-qwq-32b': 'openai/gpt-oss-20b',
    'qwen/qwen3-32b': 'qwen/qwen3.8-27b',
    'qwen/qwen3.6-27b': 'qwen/qwen3.8-27b',
    'meta-llama/llama-4-scout-17b-16e-instruct': 'openai/gpt-oss-20b',
    'meta-llama/llama-4-maverick-17b-128e-instruct': 'openai/gpt-oss-120b',
  },
  gemini: {
    'gemini-1.5-pro': 'gemini-3.8-flash',
    'gemini-2.0-flash': 'gemini-3.8-flash',
    'gemini-2.5-flash': 'gemini-3.8-flash',
    'gemini-2.5-pro': 'gemini-3.8-flash',
    'gemini-3.5-flash': 'gemini-3.8-flash',
    'gemini-3.7-flash': 'gemini-3.8-flash',
  },
  anthropic: {
    'claude-3-5-haiku-latest': 'claude-haiku-5-5',
    'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
    'claude-3-7-sonnet-latest': 'claude-sonnet-5-5',
    'claude-3-7-sonnet-20250219': 'claude-sonnet-5-5',
    'claude-sonnet-4-20250514': 'claude-sonnet-5-5',
    'claude-opus-4-20250514': 'claude-opus-5-5',
    'claude-haiku-4-5': 'claude-haiku-5-5',
    'claude-sonnet-4-5': 'claude-sonnet-5-5',
  },
  custom: {
    'meta-llama/llama-3.3-70b-instruct:free': 'openrouter/free',
    'openai/gpt-4o-mini': 'openai/gpt-6-luna',
  },
};

function migrateModelId(
  map: Record<string, string> | undefined,
  currentModel: string | undefined,
  fallbackModel: string
): string {
  const model = currentModel?.trim();
  if (!model) return fallbackModel;
  return map?.[model] ?? model;
}

export function sanitizeLoadedState(
  raw: Partial<PersistedAppState> | null
): PersistedAppState {
  const fallback = getInitialState();
  if (!raw) return fallback;

  const defaultProviders = createDefaultProviders();
  const mergedProviders = { ...defaultProviders };
  if (raw.providers) {
    for (const id of Object.keys(defaultProviders) as ProviderId[]) {
      if (raw.providers[id]) {
        const stored = raw.providers[id];
        mergedProviders[id] = {
          ...defaultProviders[id],
          ...stored,
          sttModel: migrateModelId(
            stored.modelsSelected ? undefined : DEPRECATED_STT_MIGRATIONS[id],
            stored.sttModel,
            defaultProviders[id].sttModel
          ),
          llmModel: migrateModelId(
            stored.modelsSelected ? undefined : DEPRECATED_LLM_MIGRATIONS[id],
            stored.llmModel,
            defaultProviders[id].llmModel
          ),
          status: stored.status !== 'testing' && (stored.apiKey?.trim() || !PROVIDER_CATALOG[id].requiresKey)
            ? stored.status ?? 'idle'
            : 'idle',
        };
      }
    }
  }

  // Strip any legacy sample history items so only real user dictations are kept
  const realHistory = Array.isArray(raw.history)
    ? raw.history.filter(
        (item) =>
          item &&
          !item.isSample &&
          !String(item.id).startsWith('h-seed-') &&
          !String(item.id).startsWith('h-today-') &&
          !String(item.id).startsWith('h-prev')
      )
    : [];

  // Strip any legacy sample dictionary items (d1..d8)
  const realDictionary = Array.isArray(raw.dictionary)
    ? raw.dictionary
        .filter((entry) => entry && !LEGACY_SEED_DICT_IDS.has(String(entry.id)))
        .map(({ heardAs, ...entry }) => {
          const heard = readHeardAs(heardAs);
          return heard ? { ...entry, heardAs: heard } : entry;
        })
    : [];

  return {
    settings: {
      ...DEFAULT_SETTINGS,
      ...(raw.settings ?? {}),
      transforms: readTransforms(raw.settings?.transforms),
      transformPickerShortcut: readTransformShortcut(raw.settings?.transformPickerShortcut, DEFAULT_SETTINGS.transformPickerShortcut),
      writingPreferences: parseWritingPreferences(raw.settings?.writingPreferences).join('\n'),
      styleCorrections: stampStyleCorrections(parseStyleCorrections(raw.settings?.styleCorrections)),
      retainedStyleSamples: parseRetainedStyles(raw.settings?.retainedStyleSamples),
      sourceCategories: parseSourceCategories(raw.settings?.sourceCategories),
      defaultStyle: STYLE_PRESETS.some((preset) => preset.id === raw.settings?.defaultStyle) ? String(raw.settings?.defaultStyle) : '',
      cleanupLevel: raw.settings?.cleanupLevel === 'medium' ? 'medium' : 'light',
      lastSeenVersion: typeof raw.settings?.lastSeenVersion === 'string' && /^\d+\.\d+\.\d+$/.test(raw.settings.lastSeenVersion.trim())
        ? raw.settings.lastSeenVersion.trim()
        : undefined,
      shortcuts: removeDuplicateShortcuts(migrateMacShortcuts({
        ...defaultShortcuts(currentPlatform()),
        ...(raw.settings?.shortcuts ?? {}),
      }, currentPlatform(), raw.settings?.macShortcutsMigrated === true), currentPlatform()),
      macShortcutsMigrated: currentPlatform() === 'darwin' ? true : raw.settings?.macShortcutsMigrated,
    },
    providers: mergedProviders,
    history: assignHistoryIds(realHistory),
    dictionary: realDictionary,
    snippets: parseSnippets(raw.snippets),
  };
}

/**
 * Corrections saved before they carried a date count from now, so update suggestions only
 * look at dictations made after this point, never at the habits that were corrected.
 */
function stampStyleCorrections(corrections: StyleCorrections): StyleCorrections {
  const now = new Date().toISOString();
  return Object.fromEntries(Object.entries(corrections).map(([category, correction]) => [category, { since: now, ...correction }]));
}

// Audio the desktop store already has on disk, by dictation id.
const audioOnDisk = new Map<string, string>();

function rememberAudioOnDisk(history: unknown) {
  if (!Array.isArray(history)) return;
  for (const item of history as Array<{ id?: unknown; audioDataUrl?: unknown }>) {
    if (typeof item?.id === 'string' && typeof item.audioDataUrl === 'string') audioOnDisk.set(item.id, item.audioDataUrl);
  }
}

/**
 * Sending every recording on each save froze the desktop app's main process for a
 * quarter of a second, long enough for a lone Alt press to reach the focused app
 * and open its menu. Audio already on disk is sent as a marker instead.
 */
export function withoutSavedAudio(state: PersistedAppState): PersistedAppState {
  return {
    ...state,
    history: state.history.map((item) =>
      item.audioDataUrl && audioOnDisk.get(item.id) === item.audioDataUrl
        ? { ...item, audioDataUrl: undefined, audioSaved: true }
        : item,
    ),
  };
}

/** Whether a dictation has a recording, in memory or in the desktop store. */
export function hasHistoryAudio(item: HistoryItem): boolean {
  return Boolean(item.audioDataUrl || item.audioSaved);
}

/**
 * Recordings from the desktop store, by dictation id. They are kept here rather than in
 * the app state, so saving never copies them: a save holding every recording stalled the
 * window that also drives the recording meter.
 */
const audioCache = new Map<string, string>();

/** A dictation's recording, from memory or else fetched from the desktop store. */
export async function loadHistoryAudio(item: HistoryItem): Promise<string | undefined> {
  if (item.audioDataUrl) return item.audioDataUrl;
  if (!item.audioSaved || typeof window === 'undefined') return undefined;
  const cached = audioCache.get(item.id);
  if (cached) return cached;
  const audio = (await window.yapyap?.loadAudio?.(item.id)) ?? undefined;
  if (audio) audioCache.set(item.id, audio);
  return audio;
}

/** How many recordings are fetched at once while starting. */
const PRELOAD_BATCH = 12;

/**
 * Fetches the stored recordings a few at a time while the splash shows. Each fetch is a
 * small message, so neither process freezes, unlike sending them all in one go.
 */
async function preloadStoredAudio(history: unknown): Promise<void> {
  if (!Array.isArray(history) || !window.yapyap?.loadAudio) return;
  const stored = (history as HistoryItem[]).filter((item) => item?.audioSaved && !item.audioDataUrl && typeof item.id === 'string');
  for (let start = 0; start < stored.length; start += PRELOAD_BATCH) {
    await Promise.all(stored.slice(start, start + PRELOAD_BATCH).map((item) => loadHistoryAudio(item).catch(() => undefined)));
  }
}

export async function loadPersistedState(): Promise<PersistedAppState> {
  try {
    let raw: Partial<PersistedAppState> | null = null;

    if (typeof window !== 'undefined' && window.yapyap?.loadStore) {
      raw = (await window.yapyap.loadStore()) as Partial<PersistedAppState> | null;
      rememberAudioOnDisk(raw?.history);
      await preloadStoredAudio(raw?.history);
    }

    if (!raw) {
      raw = await readFromIndexedDb();
    }

    if (!raw && typeof localStorage !== 'undefined') {
      const local =
        localStorage.getItem(STORAGE_KEY) ??
        localStorage.getItem(LEGACY_STORAGE_KEY);
      if (local) {
        raw = JSON.parse(local) as Partial<PersistedAppState>;
      }
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    }

    return sanitizeLoadedState(raw);
  } catch {
    return getInitialState();
  }
}

export async function savePersistedState(state: PersistedAppState): Promise<void> {
  // 1. Save full state (including audio blobs) to IndexedDB in browser
  await writeToIndexedDb(state);

  // 2. Save lightweight copy to localStorage as instant fallback
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      const lightHistory = state.history.map((h) => ({
        ...h,
        audioDataUrl: undefined,
      }));
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ ...state, history: lightHistory })
        );
      } catch {
        // ignore quota error
      }
    }
  }

  // 3. Save to Electron userData filesystem store when running as desktop app
  if (typeof window !== 'undefined' && window.yapyap?.saveStore) {
    try {
      const saved = await window.yapyap.saveStore(withoutSavedAudio(state) as unknown as Record<string, unknown>);
      if (saved !== false) rememberAudioOnDisk(state.history);
    } catch {
      // ignore
    }
  }
}
