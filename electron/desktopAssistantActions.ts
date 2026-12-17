const actions = {
  'windows-version': { title: 'Read the Windows version and build', command: 'system.windows-version' },
  'system-drive-space': { title: 'Read free space on the Windows system drive', command: 'system.system-drive-space' },
  'memory': { title: 'Read available and total memory', command: 'system.memory' },
  'uptime': { title: 'Read time since Windows started', command: 'system.uptime' },
  'current-user': { title: 'Show the signed-in Windows account', command: 'whoami.exe' },
  'power-plan': { title: 'Show the active Windows power plan', command: 'powercfg.exe /getactivescheme' },
  'display-settings': { title: 'Open Windows display settings', command: 'ms-settings:display' },
  'sound-settings': { title: 'Open Windows sound settings', command: 'ms-settings:sound' },
} as const;

export type DesktopAssistantDiagnostic = keyof typeof actions;

export function isDesktopAssistantDiagnostic(id: unknown): id is DesktopAssistantDiagnostic {
  return typeof id === 'string' && Object.hasOwn(actions, id);
}

export function describeDesktopAssistantDiagnostic(id: DesktopAssistantDiagnostic) {
  return actions[id];
}

const marker = '[[YAP_ACTION:';
export const desktopAssistantActionInstructions = Object.entries(actions)
  .map(([id, action]) => `${action.title}: ${marker}${id}]]`)
  .join('\n');

/** A complete response can propose at most one action. It never supplies executable input. */
export function desktopAssistantActionProposal(text: string): DesktopAssistantDiagnostic | undefined {
  const match = /^\[\[YAP_ACTION:([a-z-]+)\]\]$/.exec(text.trim());
  return match && isDesktopAssistantDiagnostic(match[1]) ? match[1] : undefined;
}

export function isDesktopAssistantActionOutput(text: string): boolean {
  const start = text.trimStart().toUpperCase();
  return marker.startsWith(start) || start.startsWith(marker);
}
