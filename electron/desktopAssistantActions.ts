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
  'camera-settings': { label: 'camera permissions', command: 'ms-settings:privacy-webcam', aliases: ['camera privacy', 'camera privacy settings', 'camera permissions', 'webcam permissions', 'privacy camera', 'privacy and security camera'] },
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
  'mute-output': { title: 'Mute the Windows sound output', command: 'audio.mute-output' },
  'unmute-output': { title: 'Unmute the Windows sound output', command: 'audio.unmute-output' },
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
const offerMarker = '[[YAP_OFFER:';
const highlightMarker = '[[YAP_HIGHLIGHT:';
export const desktopAssistantDrawMarker = '[[YAP_SCREEN:draw]]';
const runMarker = '[[YAP_RUN:';
export const DESKTOP_ASSISTANT_TASK_MARKER = '[[YAP_TASK]]';
export const DESKTOP_ASSISTANT_TASK_OFFER_MARKER = '[[YAP_TASK_OFFER]]';
const taskPrefix = '[[YAP_TASK';

/**
 * A multi-step task on the screen. The marker is the whole reply and carries no text: the task is always what the
 * user said, so nothing read from a page or an earlier answer can write one.
 */
export function desktopAssistantTaskMarker(text: string): 'task' | 'offer' | undefined {
  const reply = text.trim();
  return reply === DESKTOP_ASSISTANT_TASK_MARKER ? 'task' : reply === DESKTOP_ASSISTANT_TASK_OFFER_MARKER ? 'offer' : undefined;
}

/**
 * A PowerShell command the model proposes. The main process shows it in full and runs it only after approval.
 * Models sometimes lead in with a sentence ("Let me check."); the one marker must end the reply.
 */
export function desktopAssistantRunProposal(text: string): string | undefined {
  // The panel renders Markdown, so a model may fence the marker or quote the command in backticks.
  // A backtick is PowerShell's escape character, and a fence after ]] would drop the command.
  const trimmed = text.trim().replace(/\n?```[a-z]*\s*(\[\[YAP_RUN:[\s\S]*\]\])\s*```$/i, '\n$1');
  const start = trimmed.lastIndexOf(runMarker);
  if (start < 0 || !trimmed.endsWith(']]') || trimmed.slice(0, start).includes('[[YAP_')) return undefined;
  const command = withoutPowerShellAround(withoutCmdPipeEscapes(trimmed.slice(start + runMarker.length, -2).trim().replace(/^`([^`]+)`$/, '$1').trim()));
  return command && !command.includes('[[YAP_') ? command : undefined;
}

/**
 * Models used to Command Prompt write a pipe as ^|, even when asked not to. In PowerShell the ^ becomes a
 * stray argument and the command fails, so it is removed outside quotes. The card shows the result.
 */
function withoutCmdPipeEscapes(command: string): string {
  return command.split(/('(?:[^']|'')*'|"[^"]*")/).map((part, index) => index % 2 ? part : part.replace(/\^\|/g, '|')).join('');
}

/**
 * `PowerShell -Command "…\"…\"…"` is written for Command Prompt too. Inside PowerShell the \" ends the text and the command
 * fails, so only what is inside is kept. The user is shown, and approves, the result.
 */
function withoutPowerShellAround(command: string): string {
  const inside = /^(?:powershell|pwsh)(?:\.exe)?(?:\s+-(?:NoProfile|NonInteractive|NoLogo))*\s+-(?:Command|c)\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')$/i.exec(command);
  if (!inside) return command;
  return (inside[1]?.replace(/\\"/g, '"') ?? inside[2].replace(/''/g, "'")).trim();
}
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
  // Anything that starts like a task marker stays hidden while it streams, even a malformed one.
  return [marker, offerMarker, highlightMarker, '[[YAP_SCREEN:', '[[YAP_OPEN_APP:', runMarker, taskPrefix]
    .some(prefix => prefix.startsWith(start) || start.startsWith(prefix));
}

export function desktopAssistantHighlightLabel(text: unknown): string | undefined {
  if (typeof text !== 'string' || text.length > 100 || /[\p{Cc}\p{Cf}[\]]/u.test(text)) return undefined;
  const label = text.trim();
  return /[\p{L}\p{N}]/u.test(label) ? label : undefined;
}

export function desktopAssistantHighlightProposal(text: string): string | undefined {
  return desktopAssistantHighlightLabel(/^\[\[YAP_HIGHLIGHT:([^\r\n]+)\]\]$/.exec(text.trim())?.[1]);
}

/** An offer is a recommendation with visible advice, distinct from a request to act. */
export function desktopAssistantOffer(text: string): { action: DesktopAssistantSettings; text: string } | undefined {
  const match = /^\[\[YAP_OFFER:([a-z-]+)\]\][ \t]*\r?\n([\s\S]+)$/.exec(text.trim());
  if (!match || !isDesktopAssistantSettings(match[1])) return undefined;
  const advice = match[2].trim();
  if (advice && !/\[\[YAP_/i.test(advice)) return { action: match[1], text: advice };
  return undefined;
}

/** A finished offer that came without its advice: the page itself still helps. */
export function desktopAssistantBareOffer(text: string): { action: DesktopAssistantSettings; text: string } | undefined {
  const id = /^\[\[YAP_OFFER:([a-z-]+)\]\]$/.exec(text.trim())?.[1];
  return isDesktopAssistantSettings(id) ? { action: id, text: `You can do this in ${settings[id].label}.` } : undefined;
}

export function desktopAssistantAppProposal(text: string): string | undefined {
  // An app label is a lookup hint. The main process resolves it independently before showing a review.
  return /^\[\[YAP_OPEN_APP:([\p{L}\p{N}][\p{L}\p{N} '+&.()_-]{0,99})\]\]$/u.exec(text.trim())?.[1].trim();
}
