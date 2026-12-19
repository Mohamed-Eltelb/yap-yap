import type { ShortcutGroup } from '../../electron/shortcutBindings';
import type { TransformPreset } from '../services/transforms';

export type ProviderId =
  | 'openai'
  | 'groq'
  | 'gemini'
  | 'anthropic'
  | 'deepgram'
  | 'elevenlabs'
  | 'custom';

export type DictationMode = 'dictate' | 'translate' | 'ask';

export type AppearanceMode = 'light' | 'dark' | 'system';

export type RetentionPolicy = 'forever' | '1y' | '90d' | '30d' | '7d' | '24h' | 'never';

export type PersonalizationCategory =
  | 'AI assistants'
  | 'Messaging'
  | 'Social platforms'
  | 'Development tools';

export interface ProviderModel {
  id: string;
  label: string;
  /** Whether the provider reports that this model reads images; unset when it doesn't say. */
  vision?: boolean;
}

export interface ProviderModels {
  speech: ProviderModel[];
  ai: ProviderModel[];
}

export interface ProviderConfig {
  id: ProviderId;
  name: string;
  apiKey: string;
  baseUrl?: string;
  sttModel: string;
  llmModel: string;
  status: 'idle' | 'testing' | 'connected' | 'error';
  statusMessage?: string;
  lastTestedAt?: string;
  discoveredModels?: ProviderModels;
  /** Model that answers questions about a screen area; empty uses the AI model when it reads images. */
  imageModel?: string;
  modelsSelected?: boolean;
}

export type CleanupLevel = 'light' | 'medium';

export interface HistoryItem {
  id: string;
  createdAt: string; // ISO string
  mode: DictationMode;
  rawText: string;
  text: string;
  answer?: string;
  /** The Ask anything answer used a web search. */
  searchedWeb?: boolean;
  /** Ask anything: the text the user selected and asked about, kept so a retry asks about it again. */
  selectedText?: string;
  /** The selected text was cut at the length Yap Yap reads. */
  selectionTruncated?: boolean;
  /** Ask anything: the answer was a rewrite of the selection, made to replace it. */
  rewroteSelection?: boolean;
  /** Ask anything: the website the user asked to open, opened instead of pasting an answer. */
  openedUrl?: string;
  targetLanguage?: string;
  durationMs: number;
  wordCount: number;
  wpm: number;
  providerId: ProviderId;
  model: string;
  audioDataUrl?: string;
  /** The recording is in the desktop store; fetch it with loadHistoryAudio when needed. */
  audioSaved?: boolean;
  audioMimeType?: string;
  flagged?: boolean;
  category?: PersonalizationCategory;
  isSample?: boolean;
  writingSample?: WritingSample;
  writingCorrection?: boolean;
  /** When the user edited this dictation by hand. Later than createdAt for an older dictation. */
  writingCorrectedAt?: string;
  /** Set when a recording produced no transcript. The audio is kept so it can be retried. */
  outcome?: 'silent' | 'cancelled';
  /** Site or app the dictation was written into. */
  writingSource?: string;
  /**
   * A dictation's text without the AI edit, saved when it was made: the recognizer's words with the
   * dictionary spellings and snippets of that time. What "Undo AI edit" shows.
   */
  plainText?: string;
  /** The cleaned-up text, kept while the user has undone the AI edit, so it can be redone. */
  aiText?: string;
}

/**
 * A learned style sample kept after its History item was deleted or expired, so clearing History
 * does not erase what Yap Yap learned. Holds no transcript text or audio.
 */
export interface RetainedStyleSample {
  /** The History item it came from. */
  id: string;
  createdAt: string;
  writingSample: WritingSample;
  writingCorrection?: boolean;
  writingCorrectedAt?: string;
}

export interface WritingSample {
  category: string;
  tone: string;
  phrasing: string;
  /**
   * The phrasing was read from text the user wrote at the destination. Otherwise it describes the
   * speech recognizer's output, so only the tone and category count.
   */
  fromUserText?: boolean;
  /** Read from a fix the user made right after a paste. Counts once another sample agrees. */
  fromEdit?: boolean;
}

export interface DictionaryEntry {
  id: string;
  word: string;
  source: 'auto' | 'manual';
  createdAt: string;
  /** How the recognizer tends to write the word, such as "hand of" for "handoff". Replaced after cleanup. */
  heardAs?: string;
}

/** Saved text inserted when the user says its trigger phrase while dictating. */
export interface Snippet {
  id: string;
  /** What the user says, such as "my signature". */
  trigger: string;
  /** What is pasted instead, exactly as saved, line breaks included. */
  expansion: string;
  createdAt: string;
}

/** Per category, only the parts the user corrected. The rest of the style keeps learning. */
export type StyleCorrections = Record<string, {
  tone?: string;
  phrasing?: string;
  /** When the user last corrected or confirmed it. Later dictations can suggest an update. */
  since?: string;
  /**
   * Styles the user turned down: what was learned before the correction, and suggestions they
   * declined. Speech keeps showing those habits, so they are never suggested again.
   */
  rejected?: { tones?: string[]; phrasings?: string[] };
}>;

export interface SettingsState {
  shortcuts: ShortcutGroup;
  transforms: TransformPreset[];
  transformPickerShortcut: string[];
  interfaceLanguage: string;
  translationTargets: string[];
  languageVariants: string[];
  /** Languages the user speaks, by name ('Arabic'); empty means auto-detect. */
  spokenLanguages: string[];
  microphoneId: string;
  interactionSounds: boolean;
  muteWhenDictating: boolean;
  /** Runs the microphone through RNNoise, for noisy places. Off by default. */
  strongNoiseReduction: boolean;
  /** Streams audio to the speech provider while recording. Off by default. */
  liveTranscription: boolean;
  appearance: AppearanceMode;
  launchAtLogin: boolean;
  desktopAssistantShortcut?: import('../../electron/desktopAssistantProtocol').DesktopAssistantShortcut;
  /** Lets the Desktop Assistant suggest PowerShell commands. Each one still needs approval. On unless turned off. */
  desktopAssistantCommands?: boolean;
  /** Ask before each command, run read-only ones on their own, or run every command without asking. */
  desktopAssistantCommandApproval?: 'ask' | 'safe' | 'full';
  /** Lets the Desktop Assistant use the mouse and keyboard for a task. Only exactly `true` is on; Windows only. */
  desktopAssistantAgent?: boolean;
  autoPaste: boolean;
  /** Leaves the dictation on the clipboard after delivery. Off restores what was there before. */
  keepOnClipboard: boolean;
  /** Whether AI cleanup runs on dictations. Off is the "None" level. */
  smartCleanup: boolean;
  /** How much cleanup edits when on: Light fixes, Medium may also reword for clarity. */
  cleanupLevel: CleanupLevel;
  personalizationEnabled: boolean;
  writingPreferences: string;
  /** The user's corrections to learned styles, by category. They replace what was learned. */
  styleCorrections: StyleCorrections;
  /** Learned style samples whose History items are gone. Kept until the user resets learned style. */
  retainedStyleSamples: RetainedStyleSample[];
  /**
   * The user's category for an app or site (by domain or app name), or "off" to not learn style
   * there. Wins over the built-in rules and over what was learned.
   */
  sourceCategories: Record<string, string>;
  contextAwareness: boolean;
  /** Ask anything reads the text selected in the app in front and answers about it. */
  askAboutSelection: boolean;
  retryEditorCopy: boolean;
  /** Watch fixes made right after a paste to learn style and dictionary words. */
  learnFromEdits: boolean;
  /** A style preset id for places with no style picked or learned, or '' to learn only. */
  defaultStyle: string;
  /** First-run setup was finished or skipped. */
  onboardingDone: boolean;
  floatingHud: boolean;
  historyRetention: RetentionPolicy;
  cloudSyncMock: boolean;
  activeSttProvider: ProviderId;
  activeLlmProvider: ProviderId | 'none';
  /** Answers questions about a screen area. Unset uses the AI provider when its model reads images. */
  imageProvider?: ProviderId | 'none';
  dismissedQuickCard: boolean;
  /** The sidebar offer to import from Wispr Flow or Typeless was dismissed or used. */
  dismissedImportCard: boolean;
  /** Last app version whose release notes were seen (or installed fresh). */
  lastSeenVersion?: string;
}

export type ActiveNav = 'home' | 'history' | 'dictionary' | 'snippets' | 'transforms';

export type SettingsModalTab =
  | 'providers'
  | 'settings'
  | 'personalization'
  | 'about'
  | 'help';
