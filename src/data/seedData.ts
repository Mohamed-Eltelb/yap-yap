import {
  DictionaryEntry,
  HistoryItem,
  SettingsState,
} from '../types/app';
import { BUILT_IN_TRANSFORMS, DEFAULT_TRANSFORM_PICKER } from '../services/transforms';

/** Windows and Linux shortcuts start with Right Alt. */
export const PC_SHORTCUTS: SettingsState['shortcuts'] = {
  dictate: [['Right Alt']],
  translate: [['Right Alt', 'Right Shift']],
  ask: [['Right Alt', 'Space']],
};

/**
 * A Mac has no Right Alt, and Option + Space types a non-breaking space. Fn (the Globe key)
 * types nothing, and Yap Yap's own macOS hook keeps it and the keys pressed with it from apps.
 */
export const MAC_SHORTCUTS: SettingsState['shortcuts'] = {
  dictate: [['Fn']],
  translate: [['Fn', 'Shift']],
  ask: [['Fn', 'Space']],
};

export function defaultShortcuts(platform?: string): SettingsState['shortcuts'] {
  return platform === 'darwin' ? MAC_SHORTCUTS : PC_SHORTCUTS;
}

export const DEFAULT_SETTINGS: SettingsState = {
  shortcuts: PC_SHORTCUTS,
  transforms: BUILT_IN_TRANSFORMS,
  transformPickerShortcut: DEFAULT_TRANSFORM_PICKER,
  interfaceLanguage: 'English (US)',
  translationTargets: ['Arabic (Egypt)', 'English (US)'],
  languageVariants: ['English (US)', 'Arabic (Egypt)'],
  spokenLanguages: [],
  microphoneId: 'default',
  interactionSounds: true,
  muteWhenDictating: false,
  strongNoiseReduction: false,
  liveTranscription: false,
  appearance: 'light',
  launchAtLogin: true,
  autoPaste: true,
  keepOnClipboard: false,
  smartCleanup: true,
  cleanupLevel: 'light',
  personalizationEnabled: true,
  writingPreferences: '',
  styleCorrections: {},
  retainedStyleSamples: [],
  sourceCategories: {},
  contextAwareness: true,
  askAboutSelection: true,
  retryEditorCopy: true,
  learnFromEdits: true,
  defaultStyle: '',
  onboardingDone: false,
  floatingHud: true,
  historyRetention: 'forever',
  cloudSyncMock: false,
  activeSttProvider: 'groq',
  activeLlmProvider: 'groq',
  dismissedQuickCard: false,
  dismissedImportCard: false,
};

export const INITIAL_DICTIONARY: DictionaryEntry[] = [];

export function createInitialHistory(): HistoryItem[] {
  return [];
}
