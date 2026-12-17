import { desktopAssistantHighlightLabel, parseDesktopAssistantSettings } from './desktopAssistantActions';
import { parseDesktopAssistantAppName } from './desktopAssistantAppCatalog';
import { parseDesktopAssistantAppQuery } from './desktopAssistantAppQuery';
import { normalizeDesktopAssistantIntent, normalizeDesktopAssistantOpenSpeech, parseDesktopAssistantCommand } from './desktopAssistantCommand';
import { parseDesktopAssistantDiagnostic } from './desktopAssistantDiagnostic';

/** Prefer known local destinations before treating the words as a possible Start menu label. */
export function desktopAssistantRequest(transcript: string) {
  const intent = normalizeDesktopAssistantIntent(transcript);
  const screen = intent.trim().replace(/[.?!]$/, '');
  if (/^(?:(?:let me|please) )?(?:draw|mark up|annotate)(?: on)? (?:the |this |my )?screen$/i.test(screen)) {
    return { kind: 'mark-screen' } as const;
  }
  const visible = /^(?:please )?(?:highlight|point out) (?:the )?(.+?) (?:on (?:the|this|my) (?:screen|page)|in (?:this|the) window)$/i.exec(screen)?.[1];
  const named = /^(?:please )?(?:highlight|point out) (?:the )?(.+ (?:button|link|checkbox|toggle|switch|field|tab))$/i.exec(screen)?.[1];
  const label = desktopAssistantHighlightLabel(visible ?? named);
  if (label) return { kind: 'highlight', label } as const;
  const opening = normalizeDesktopAssistantOpenSpeech(intent);
  const settings = parseDesktopAssistantSettings(opening);
  if (settings) return { kind: 'settings', settings } as const;
  const camera = /^(?:please )?(enable|disable|turn on|turn off|allow|block) (?:the |my )?(?:windows )?(?:camera|webcam) (?:access|permissions?)$/i.exec(screen);
  if (camera) {
    const enable = /^(?:enable|turn on|allow)$/i.test(camera[1]);
    return { kind: 'camera-permissions', enable } as const;
  }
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
