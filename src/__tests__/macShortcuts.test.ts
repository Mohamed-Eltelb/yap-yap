import { describe, expect, it } from 'vitest';
import { MAC_SHORTCUTS, PC_SHORTCUTS, defaultShortcuts } from '../data/seedData';
import { withPlatformShortcuts } from '../services/storage';
import { pauseHoldCombo, toElectronAccelerator } from '../../electron/shortcutBindings';
import { displayCombo } from '../utils/shortcutKeys';

describe('Mac shortcuts', () => {
  it('start with Fn on a Mac and Right Alt elsewhere', () => {
    expect(defaultShortcuts('darwin')).toBe(MAC_SHORTCUTS);
    expect(defaultShortcuts('win32')).toBe(PC_SHORTCUTS);
    expect(defaultShortcuts('linux')).toBe(PC_SHORTCUTS);
    expect(MAC_SHORTCUTS.ask).toEqual([['Fn', 'Space']]);
  });

  it('move the old Right Alt defaults to Fn on a Mac and keep the user\'s own', () => {
    const saved = { ...PC_SHORTCUTS, translate: [['Left Ctrl', 'T']] };
    expect(withPlatformShortcuts(saved, 'darwin')).toEqual({
      dictate: [['Fn']],
      translate: [['Left Ctrl', 'T']],
      ask: [['Fn', 'Space']],
    });
    expect(withPlatformShortcuts(saved, 'win32')).toBe(saved);
  });

  it('leave Fn shortcuts to Yap Yap\'s own key hook', () => {
    expect(toElectronAccelerator(['Fn', 'Space'])).toBeNull();
    expect(pauseHoldCombo(MAC_SHORTCUTS)).toEqual(['Fn']);
  });

  it('name Fn and the Command keys the Mac way', () => {
    expect(displayCombo(['Fn', 'Shift'], 'darwin')).toBe('Fn + Shift');
    expect(displayCombo(['Right Meta', 'Space'], 'darwin')).toBe('Right Command + Space');
  });
});

describe('Mac shortcut migration', () => {
  it('runs once, so Right Alt chosen later on a Mac stays', async () => {
    const { migrateMacShortcuts } = await import('../services/storage');
    expect(migrateMacShortcuts(PC_SHORTCUTS, 'darwin', false)).toEqual(MAC_SHORTCUTS);
    expect(migrateMacShortcuts(PC_SHORTCUTS, 'darwin', true)).toBe(PC_SHORTCUTS);
  });
});
