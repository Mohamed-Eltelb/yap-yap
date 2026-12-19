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

it('routes one named control to an approved click and refuses risky or chained clicks', () => {
  expect(desktopAssistantRequest('Can you please click Yap Yap’s Settings button?')).toEqual({ kind: 'click-own-settings' });
  expect(desktopAssistantRequest('Click the Save button.')).toEqual({ kind: 'click', label: 'Save button' });
  expect(desktopAssistantRequest('Click the Windows Settings Back button.')).toEqual({ kind: 'click', label: 'Windows Settings Back button' });
  expect(desktopAssistantRequest('Click at 280, 100.')).toEqual({ kind: 'click-unavailable' });
  expect(desktopAssistantRequest('Press Delete account.')).toEqual({ kind: 'click-unavailable', task: true });
  // A button can be called this, so the caller looks for it first.
  expect(desktopAssistantRequest('Click Save and close.')).toEqual({ kind: 'click-unavailable', task: true, label: 'Save and close' });
  expect(desktopAssistantRequest('Click Save then click Buy.')).toEqual({ kind: 'click-unavailable', task: true });
  expect(desktopAssistantRequest('Click Search, then type “hello world”')).toEqual({ kind: 'click-unavailable', task: true });
  expect(desktopAssistantRequest('Click Search, type hello.')).toEqual({ kind: 'click-unavailable', task: true });
  expect(desktopAssistantRequest('Click it.')).toEqual({ kind: 'click-unavailable' });
  expect(desktopAssistantRequest('Click at 280, 100 then click Send.')).toEqual({ kind: 'click-unavailable' });
  expect(desktopAssistantRequest('What happens if I click Settings?').kind).toBe('ask');
  expect(desktopAssistantRequest('Click the reload button')).toEqual({ kind: 'click', label: 'reload button' });
  expect(desktopAssistantRequest('Click Log in')).toEqual({ kind: 'click-unavailable', task: true });
  expect(desktopAssistantRequest('Can you highlight the reload button?')).toEqual({ kind: 'highlight', label: 'reload button' });
  expect(desktopAssistantRequest('Point to the reload button')).toEqual({ kind: 'highlight', label: 'reload button' });
  expect(desktopAssistantRequest('Show me the reload button')).toEqual({ kind: 'highlight', label: 'reload button' });
  expect(desktopAssistantRequest('Where is the reload button?')).toEqual({ kind: 'highlight', label: 'reload button' });
  expect(desktopAssistantRequest('Where’s the settings icon?')).toEqual({ kind: 'highlight', label: 'settings icon' });
  expect(desktopAssistantRequest('Find the Save button')).toEqual({ kind: 'highlight', label: 'Save button' });
  expect(desktopAssistantRequest('Show me my apps')).toEqual({ kind: 'app-query', query: { kind: 'list' } });
  expect(desktopAssistantRequest('Where is the nearest pharmacy?')).toEqual({ kind: 'ask' });
});

it('routes explicit screen and camera tasks without treating ordinary requests to summarize as screen commands', () => {
  expect(desktopAssistantRequest('Draw on my screen')).toEqual({ kind: 'mark-screen' });
  expect(desktopAssistantRequest('Highlight the Save button.')).toEqual({ kind: 'highlight', label: 'Save button' });
  expect(desktopAssistantRequest('Highlight Camera access on this page.')).toEqual({ kind: 'highlight', label: 'Camera access' });
  expect(desktopAssistantRequest('Highlight the risks of that approach.')).toEqual({ kind: 'ask' });
  expect(desktopAssistantRequest('Turn off camera access.')).toEqual({ kind: 'camera-permissions', enable: false });
  expect(desktopAssistantRequest('Open camera privacy settings.')).toEqual({ kind: 'settings', settings: 'camera-settings' });
});
