import { expect, it } from 'vitest';
import { isOwnMacApp, rememberMacDictationTarget, shouldRememberMacTarget, shouldRestoreMacDictationTarget } from '../../electron/macDictationTarget';

it('treats Electron and Yap Yap as the app itself', () => {
  expect(isOwnMacApp('Electron')).toBe(true);
  expect(isOwnMacApp('Yap Yap')).toBe(true);
  expect(isOwnMacApp('TextEdit')).toBe(false);
});

it('remembers the destination app when dictation starts', () => {
  expect(rememberMacDictationTarget('TextEdit')).toBe('TextEdit');
  expect(rememberMacDictationTarget('Notes')).toBe('Notes');
});

it('clears a previous destination when the new session starts in Yap Yap', () => {
  expect(rememberMacDictationTarget('Electron')).toBeUndefined();
  expect(rememberMacDictationTarget('Yap Yap')).toBeUndefined();
  expect(rememberMacDictationTarget(undefined)).toBeUndefined();
});

it('restores the destination only after a HUD click focuses Yap Yap', () => {
  expect(shouldRestoreMacDictationTarget('Electron', 'TextEdit')).toBe(true);
  expect(shouldRestoreMacDictationTarget('TextEdit', 'TextEdit')).toBe(false);
  expect(shouldRestoreMacDictationTarget('Electron', undefined)).toBe(false);
  expect(shouldRestoreMacDictationTarget('Electron', 'Yap Yap')).toBe(false);
});

it('remembers the destination when a transform starts, including the picker', () => {
  expect(shouldRememberMacTarget('idle', 'recording')).toBe(true);
  expect(shouldRememberMacTarget('idle', 'transform-picker')).toBe(true);
  expect(shouldRememberMacTarget('idle', 'processing', 'Polish')).toBe(true);
  expect(shouldRememberMacTarget('recording', 'processing')).toBe(false);
  expect(shouldRememberMacTarget('transform-picker', 'processing', 'Polish')).toBe(false);
});
