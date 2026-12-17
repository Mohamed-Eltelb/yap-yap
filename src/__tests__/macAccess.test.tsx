// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MacAccessList, macAccessMissing } from '../components/MacAccess';
import { formatKeyName } from '../utils/shortcutKeys';

describe('Mac permissions', () => {
  it('asks only for Accessibility, never for the Globe key setting', () => {
    const { container } = render(<MacAccessList access={{ accessibility: false, keyHookFailed: false }} />);
    expect(screen.getAllByRole('button', { name: 'Open settings' })).toHaveLength(1);
    expect(container.textContent).not.toMatch(/Globe|Do Nothing|Fn key/);
  });

  it('explains the System Events and browser prompts in setup', () => {
    const { container } = render(<MacAccessList access={{ accessibility: true, keyHookFailed: false }} explainPrompts />);
    expect(container.textContent).toContain('Two more questions from macOS');
    expect(container.querySelector('button')).toBeNull();
  });

  it('needs nothing more once Accessibility is allowed and the hook runs', () => {
    expect(macAccessMissing({ accessibility: true, keyHookFailed: false })).toBe(false);
    expect(macAccessMissing({ accessibility: false, keyHookFailed: false })).toBe(true);
    expect(macAccessMissing({ accessibility: true, keyHookFailed: true })).toBe(true);
  });
});

describe('Recording keys on a Mac', () => {
  it('records Fn, and punctuation by its key when Option changes the character', () => {
    expect(formatKeyName(new KeyboardEvent('keydown', { key: 'Fn' }), 'darwin')).toBe('Fn');
    expect(formatKeyName(new KeyboardEvent('keydown', { key: '≠', code: 'Equal', altKey: true }), 'darwin')).toBe('=');
    expect(formatKeyName(new KeyboardEvent('keydown', { key: '=', code: 'Equal' }), 'darwin')).toBe('=');
  });

  it('leaves Windows recording as it was', () => {
    expect(formatKeyName(new KeyboardEvent('keydown', { key: 'Fn' }), 'win32')).toBe('Fn');
    expect(formatKeyName(new KeyboardEvent('keydown', { key: '~', code: 'Equal', altKey: true }), 'win32')).toBe('~');
  });
});
