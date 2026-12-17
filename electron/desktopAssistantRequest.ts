import { parseDesktopAssistantSettings } from './desktopAssistantActions';
import { parseDesktopAssistantAppName } from './desktopAssistantAppCatalog';
import { parseDesktopAssistantAppQuery } from './desktopAssistantAppQuery';
import { normalizeDesktopAssistantIntent, normalizeDesktopAssistantOpenSpeech, parseDesktopAssistantCommand } from './desktopAssistantCommand';
import { parseDesktopAssistantDiagnostic } from './desktopAssistantDiagnostic';

/** Prefer known local destinations before treating the words as a possible Start menu label. */
export function desktopAssistantRequest(transcript: string) {
  const intent = normalizeDesktopAssistantIntent(transcript);
  const opening = normalizeDesktopAssistantOpenSpeech(intent);
  const settings = parseDesktopAssistantSettings(opening);
  if (settings) return { kind: 'settings', settings } as const;
  const diagnostic = parseDesktopAssistantDiagnostic(intent);
  if (diagnostic) return { kind: 'diagnostic', diagnostic } as const;
  const query = parseDesktopAssistantAppQuery(intent);
  if (query) return { kind: 'app-query', query } as const;
  const command = parseDesktopAssistantCommand(opening);
  if (command) return { kind: 'open-target', command } as const;
  const name = parseDesktopAssistantAppName(opening);
  if (name) return { kind: 'open-app', name } as const;
  return { kind: 'ask' } as const;
}
