import { expect, it } from 'vitest';
import { desktopAssistantRequest } from '../../electron/desktopAssistantRequest';

it.each([
  ['open windows settings', 'windows-settings'],
  ['Could you open the Windows Settings app for me?', 'windows-settings'],
  ['Please, open up Settings.', 'windows-settings'],
  ['Take me to Wi-Fi settings.', 'wifi-settings'],
  ['Bring up Windows Update.', 'update-settings'],
  ['Show me the Bluetooth settings.', 'bluetooth-settings'],
  ['Open Windows sound settings.', 'sound-settings'],
])('routes %j to Windows Settings before looking for installed apps', (transcript, settings) => {
  expect(desktopAssistantRequest(transcript)).toEqual({ kind: 'settings', settings });
});

it('keeps direct app and diagnostic requests while sending questions to the assistant', () => {
  expect(desktopAssistantRequest('Open Discord.')).toEqual({ kind: 'open-app', name: 'discord' });
  expect(desktopAssistantRequest('Check memory.')).toEqual({ kind: 'diagnostic', diagnostic: 'memory' });
  expect(desktopAssistantRequest('How do I open Windows Settings?')).toEqual({ kind: 'ask' });
  expect(desktopAssistantRequest('Open it.')).toEqual({ kind: 'ask' });
  expect(desktopAssistantRequest('Open Windows Settings and then run something.').kind).not.toBe('settings');
  expect(desktopAssistantRequest('Open ms-settings:network-wifi?name=custom').kind).toBe('ask');
});
