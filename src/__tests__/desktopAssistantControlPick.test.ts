import { expect, it } from 'vitest';
import { parseDesktopAssistantControlPick } from '../services/providers/engine';

const names = ['Mute', 'Deafen', 'Share Your Screen', 'Disconnect'];

it('takes the control by the number on the last line only', () => {
  expect(parseDesktopAssistantControlPick('Disconnect ends the call.\nANSWER: 4', names)).toBe('Disconnect');
  expect(parseDesktopAssistantControlPick('ANSWER: 4\nActually 3', names)).toBeUndefined();
  expect(parseDesktopAssistantControlPick('Nothing ends a call here.\nANSWER: NONE', names)).toBeUndefined();
  expect(parseDesktopAssistantControlPick('ANSWER: 9', names)).toBeUndefined();
  expect(parseDesktopAssistantControlPick('ANSWER: 0', names)).toBeUndefined();
  expect(parseDesktopAssistantControlPick('Disconnect', names)).toBeUndefined();
});
