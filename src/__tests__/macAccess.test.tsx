// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MacAccessList, usesFn } from '../components/MacAccess';
import { formatKeyName } from '../utils/shortcutKeys';

describe('Mac permissions', () => {
  it('asks for what is missing and ticks what is allowed', () => {
    render(<MacAccessList access={{ accessibility: false, keyHookFailed: false, globeKey: 'nothing' }} fn />);
    expect(screen.getAllByRole('button', { name: 'Open settings' })).toHaveLength(1);
    expect(screen.getByText(/Set to Do Nothing/)).toBeTruthy();
  });

  it('explains the System Events and browser prompts in setup', () => {
    const { container } = render(<MacAccessList access={{ accessibility: true, keyHookFailed: false, globeKey: 'nothing' }} fn={false} explainPrompts />);
    expect(container.textContent).toContain('Two more questions from macOS');
    expect(container.querySelector('button')).toBeNull();
  });

  it('only mentions the Fn key when a shortcut uses it', () => {
    expect(usesFn([[['Fn', 'Space']], [['Right Alt']]])).toBe(true);
    expect(usesFn([[['Right Alt']]])).toBe(false);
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
