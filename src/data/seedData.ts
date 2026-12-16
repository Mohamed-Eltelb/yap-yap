import {
  DictionaryEntry,
  HistoryItem,
  SettingsState,
} from '../types/app';
import { BUILT_IN_TRANSFORMS, DEFAULT_TRANSFORM_PICKER } from '../services/transforms';

export const DEFAULT_SETTINGS: SettingsState = {
  shortcuts: {
    dictate: [['Right Alt']],
    translate: [['Right Alt', 'Right Shift']],
    ask: [['Right Alt', 'Space']],
  },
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
