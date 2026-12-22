// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assistantAccelerator, assistantCombo, isAssistantAccelerator, shortcutsOverlap } from '../../electron/shortcutBindings';
import { isDesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';
import { DesktopAssistantInstructions, DesktopAssistantSetting } from '../components/DesktopAssistantSetting';

const configure = vi.fn(async (_shortcut: string) => true);
const editor = vi.fn();
beforeEach(() => {
  configure.mockReset().mockResolvedValue(true);
  editor.mockReset();
  Object.defineProperty(window, 'yapyap', { configurable: true, value: { platform: 'win32', setShortcutEditorOpen: editor, desktopAssistant: { configure } } });
});
afterEach(() => { cleanup(); delete window.yapyap; });

it.each([
  [['Left Ctrl', 'Left Shift', 'Space'], 'Control+Shift+Space'], [['Left Shift', 'Left Ctrl', 'K'], 'Control+Shift+K'], [['Left Ctrl', 'F9'], 'Control+F9'], [['Left Ctrl', 'Left Alt', '1'], 'Control+Alt+1'],
])('takes %j', (combo, accelerator) => {
  expect(assistantAccelerator(combo)).toBe(accelerator);
  expect(isDesktopAssistantShortcut(accelerator)).toBe(true);
  expect(shortcutsOverlap(assistantCombo(accelerator), combo, 'win32')).toBe(true);
});

it.each([[['Left Ctrl', 'C']], [['Left Ctrl', 'Left Shift']], [['Right Alt', 'Space']], [['K']], [['Left Alt', 'Space']], [['Left Ctrl', 'Left Shift', 'Enter']], [['Left Ctrl', 'Left Shift', 'ض']], [['Left Ctrl', 'Left Shift', 'A', 'B']]])(
  'refuses %j', combo => expect(assistantAccelerator(combo)).toBeUndefined());

it('trusts no other text for a shortcut', () => {
  for (const value of ['Control+C', 'F10', 'Shift+Control+K', 'x', '', undefined, 'Control+Shift+F10+F11']) expect(isAssistantAccelerator(value)).toBe(false);
  for (const value of ['off', 'Control+Shift+F10', 'Control+Shift+F11']) expect(isDesktopAssistantShortcut(value)).toBe(true);
});

const press = (...codes: [string, string][]) => {
  for (const [code, key] of codes) fireEvent.keyDown(window, { code, key });
  fireEvent.keyUp(window, { code: codes[0][0], key: codes[0][1] });
};
const NEW: [string, string][] = [['ControlLeft', 'Control'], ['ShiftLeft', 'Shift'], ['KeyK', 'ن']];
const show = async (props: Partial<Parameters<typeof DesktopAssistantSetting>[0]> = {}) => {
  const onChange = vi.fn();
  await act(async () => { render(<DesktopAssistantSetting shortcut="Control+Shift+F10" onChange={onChange} {...props} />); });
  fireEvent.click(screen.getByRole('button', { name: /Edit Desktop Assistant/ }));
  return onChange;
};

it('records any shortcut by its keys, also with an Arabic keyboard, and turns the others off meanwhile', async () => {
  const onChange = await show();
  expect(editor).toHaveBeenLastCalledWith(true);
  await act(async () => press(...NEW));
  expect(onChange).toHaveBeenCalledWith('Control+Shift+K');
  // On again before the new one is registered.
  expect(editor.mock.invocationCallOrder.at(-1)).toBeLessThan(configure.mock.invocationCallOrder.at(-1)!);
  expect(editor).toHaveBeenLastCalledWith(false);
});

it('keeps the one before when another app or Yap Yap itself uses the new one', async () => {
  const taken = await show();
  configure.mockResolvedValueOnce(false);
  await act(async () => press(...NEW));
  expect(taken).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toContain('Another app uses this shortcut');
  cleanup();
  const used = await show({ isUsed: () => true });
  configure.mockClear();
  await act(async () => press(...NEW));
  expect(used).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toContain('already in use');
});

it('stops recording with Escape, and can be turned off', async () => {
  const onChange = await show();
  fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
  expect(screen.queryByText('Press keys…')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Remove/ }));
  expect(onChange).toHaveBeenCalledWith('off');
});

it('saves the instructions when the field is left, and when Settings closes', () => {
  const onChange = vi.fn();
  const view = render(<DesktopAssistantInstructions value="" onChange={onChange} />);
  const field = screen.getByLabelText('Assistant instructions');
  fireEvent.change(field, { target: { value: ' Use Outlook. ' } });
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.blur(field);
  expect(onChange).toHaveBeenLastCalledWith('Use Outlook.');
  view.rerender(<DesktopAssistantInstructions value="Use Outlook." onChange={onChange} />);
  fireEvent.change(field, { target: { value: 'Use Gmail.' } });
  view.unmount();
  expect(onChange).toHaveBeenLastCalledWith('Use Gmail.');
  expect(onChange).toHaveBeenCalledTimes(2);
});
