import { describe, expect, it } from 'vitest';
import { displayCombo, displayKey } from '../utils/shortcutKeys';

describe('displayKey', () => {
  it('names modifier keys the Mac way on macOS', () => {
    expect(displayCombo(['Right Alt', 'Space'], 'darwin')).toBe('Right Option + Space');
    expect(displayCombo(['Meta', 'Left Ctrl', 'Shift'], 'darwin')).toBe('Command + Left Control + Shift');
  });

  it('keeps saved names on Windows and Linux', () => {
    expect(displayCombo(['Right Alt', 'Right Shift'], 'win32')).toBe('Right Alt + Right Shift');
    expect(displayKey('Left Ctrl', 'linux')).toBe('Left Ctrl');
  });
});
