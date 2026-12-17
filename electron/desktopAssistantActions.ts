// Known Windows Settings destinations. Only these constant URIs are passed to Windows.
const settings = {
  'windows-settings': { label: 'Windows Settings', command: 'ms-settings:', aliases: ['settings', 'windows settings', 'windows setting', 'window settings', 'settings app'] },
  'display-settings': { label: 'display settings', command: 'ms-settings:display', aliases: ['display settings', 'screen settings', 'display', 'screen resolution'] },
  'sound-settings': { label: 'sound settings', command: 'ms-settings:sound', aliases: ['sound settings', 'audio settings', 'sound'] },
  'wifi-settings': { label: 'Wi-Fi settings', command: 'ms-settings:network-wifi', aliases: ['wi-fi', 'wifi', 'wi fi', 'wi-fi settings', 'wifi settings', 'wi fi settings'] },
  'bluetooth-settings': { label: 'Bluetooth settings', command: 'ms-settings:bluetooth', aliases: ['bluetooth', 'bluetooth settings', 'bluetooth and devices'] },
  'update-settings': { label: 'Windows Update', command: 'ms-settings:windowsupdate', aliases: ['windows update', 'windows updates', 'windows update settings'] },
  'default-apps': { label: 'default app settings', command: 'ms-settings:defaultapps', aliases: ['default apps', 'default app settings', 'default browser settings'] },
  'microphone-settings': { label: 'microphone permissions', command: 'ms-settings:privacy-microphone', aliases: ['microphone permissions', 'microphone privacy settings'] },
} as const;

export type DesktopAssistantSettings = keyof typeof settings;
export type DesktopAssistantSettingsUri = typeof settings[DesktopAssistantSettings]['command'];

const settingsIds = Object.keys(settings) as DesktopAssistantSettings[];

export function isDesktopAssistantSettings(id: unknown): id is DesktopAssistantSettings {
  return typeof id === 'string' && Object.hasOwn(settings, id);
}

export function desktopAssistantSettingsPage(id: DesktopAssistantSettings) {
  return settings[id];
}

export function parseDesktopAssistantSettings(transcript: string): DesktopAssistantSettings | undefined {
  if (transcript.length > 120 || /[\r\n]/.test(transcript)) return undefined;
  const request = transcript.normalize('NFKC').trim().toLowerCase().replace(/[ \t]+/g, ' ');
  const match = /^(?:(?:can|could|would|will) you )?(?:please,? )?(?:open(?: up)?|launch|show(?: me)?|bring up|pull up|go to|take me to) (.+?)(?: for me)?(?: please)?[.!?]?$/.exec(request);
  const page = match?.[1].replace(/^(?:the|my) /, '').replace(/^windows (?!settings?$|updates?\b)/, '');
  return settingsIds.find(id => settings[id].aliases.some(alias => alias === page));
}

const diagnostics = {
  'windows-version': { title: 'Read the Windows version and build', command: 'system.windows-version' },
  'system-drive-space': { title: 'Read free space on the Windows system drive', command: 'system.system-drive-space' },
  'memory': { title: 'Read available and total memory', command: 'system.memory' },
  'uptime': { title: 'Read time since Windows started', command: 'system.uptime' },
  'current-user': { title: 'Show the signed-in Windows account', command: 'whoami.exe' },
  'power-plan': { title: 'Show the active Windows power plan', command: 'powercfg.exe /getactivescheme' },
} as const;

export type DesktopAssistantDiagnostic = keyof typeof diagnostics | DesktopAssistantSettings;

export function isDesktopAssistantDiagnostic(id: unknown): id is DesktopAssistantDiagnostic {
  return isDesktopAssistantSettings(id) || (typeof id === 'string' && Object.hasOwn(diagnostics, id));
}

export function describeDesktopAssistantDiagnostic(id: DesktopAssistantDiagnostic) {
  if (!isDesktopAssistantSettings(id)) return diagnostics[id];
  const page = settings[id];
  return { title: 'Open ' + page.label, command: page.command };
}

const marker = '[[YAP_ACTION:';
export const desktopAssistantActionInstructions = [
  ...(Object.keys(diagnostics) as (keyof typeof diagnostics)[]), ...settingsIds,
].map(id => describeDesktopAssistantDiagnostic(id).title + ': ' + marker + id + ']]').join('\n');

/** A complete response can propose at most one action. It never supplies executable input. */
export function desktopAssistantActionProposal(text: string): DesktopAssistantDiagnostic | undefined {
  const match = /^\[\[YAP_ACTION:([a-z-]+)\]\]$/.exec(text.trim());
  return match && isDesktopAssistantDiagnostic(match[1]) ? match[1] : undefined;
}

export function isDesktopAssistantActionOutput(text: string): boolean {
  const start = text.trimStart().toUpperCase();
  return [marker, '[[YAP_OPEN_APP:'].some(prefix => prefix.startsWith(start) || start.startsWith(prefix));
}

export function desktopAssistantAppProposal(text: string): string | undefined {
  // An app label is a lookup hint. The main process resolves it independently before showing a review.
  return /^\[\[YAP_OPEN_APP:([\p{L}\p{N}][\p{L}\p{N} '+&.()_-]{0,99})\]\]$/u.exec(text.trim())?.[1].trim();
}
