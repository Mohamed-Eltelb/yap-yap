import { expect, it } from 'vitest';
import { isOwnMacApp, rememberMacDictationTarget, shouldRestoreMacDictationTarget } from '../../electron/macDictationTarget';

it('treats Electron and Yap Yap as the app itself', () => {
  expect(isOwnMacApp('Electron')).toBe(true);
  expect(isOwnMacApp('Yap Yap')).toBe(true);
  expect(isOwnMacApp('TextEdit')).toBe(false);
});

it('remembers the destination app when dictation starts', () => {
  expect(rememberMacDictationTarget('TextEdit')).toBe('TextEdit');
  expect(rememberMacDictationTarget('Electron', 'TextEdit')).toBe('TextEdit');
  expect(rememberMacDictationTarget(undefined, 'Notes')).toBe('Notes');
});

it('restores the destination only after a HUD click focuses Yap Yap', () => {
  expect(shouldRestoreMacDictationTarget('Electron', 'TextEdit')).toBe(true);
  expect(shouldRestoreMacDictationTarget('TextEdit', 'TextEdit')).toBe(false);
  expect(shouldRestoreMacDictationTarget('Electron', undefined)).toBe(false);
  expect(shouldRestoreMacDictationTarget('Electron', 'Yap Yap')).toBe(false);
});
