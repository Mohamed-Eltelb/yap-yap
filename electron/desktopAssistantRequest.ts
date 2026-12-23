import { desktopAssistantHighlightLabel, parseDesktopAssistantSettings } from './desktopAssistantActions';
import { parseDesktopAssistantAppName } from './desktopAssistantAppCatalog';
import { parseDesktopAssistantAppQuery } from './desktopAssistantAppQuery';
import { normalizeDesktopAssistantIntent, normalizeDesktopAssistantOpenSpeech, parseDesktopAssistantCommand } from './desktopAssistantCommand';
import { parseDesktopAssistantDiagnostic } from './desktopAssistantDiagnostic';

const risky = /\b(?:password|security|reset|format|erase|delete|remove|send|submit|pay|purchase|buy|checkout|confirm|authorize|sign in|log in|grant|allow|install|uninstall|execute|run|transfer|order)\b/i;
/** Controls Yap Yap never clicks for the user, whatever the request: they act on data, money or access. */
export const isRiskyDesktopAssistantControl = (label: string) => risky.test(label);

/**
 * Whether the words after "click" or "open" may hold a second thing to do. A name can hold an "and" too ("Find and
 * replace"), so the caller first looks for something with exactly that name.
 */
/** Whether this may ask for more than one thing, in the languages that people mostly speak to it. */
export const mayHoldMore = (words: string) => mayHoldSecondAction(words) || /(?:^|\s)(?:و[\u0600-\u06ff]+|ثم|بعدين|et|puis|y|luego|und|dann|e|poi|depois|и|потом|ve|sonra|en|i|oraz|aur|और|dan|lalu)\s|[،؛、，。；؟]\s*\S/iu.test(words);
export const mayHoldSecondAction = (words: string) => /(?:^|\s)(?:and|then|&)\s|,|[.;:!?]\s+\S/i.test(words);

const compound = /\b(?:then|and (?:click|press|activate|open|close))\b/i;

/** Prefer known local destinations before treating the words as a possible Start menu label. */
export function desktopAssistantRequest(transcript: string) {
  const intent = normalizeDesktopAssistantIntent(transcript);
  const screen = intent.trim().replace(/[.?!]$/, '');
  if (/^(?:(?:let me|please) )?(?:draw|mark up|annotate)(?: on)? (?:the |this |my )?screen$/i.test(screen)) {
    return { kind: 'mark-screen' } as const;
  }
  const visible = /^(?:(?:can|could|would) you )?(?:please )?(?:highlight|point out|point (?:to|at)) (?:the )?(.+?) (?:on (?:the|this|my) (?:screen|page)|in (?:this|the) window)$/i.exec(screen)?.[1];
  const named = /^(?:(?:can|could|would) you )?(?:please )?(?:highlight|point out|point (?:to|at)|show me|where(?:'s|’s| is)|find) (?:the )?(.+ (?:button|link|checkbox|toggle|switch|field|tab|icon|menu))$/i.exec(screen)?.[1];
  const label = desktopAssistantHighlightLabel(visible ?? named);
  if (label) return { kind: 'highlight', label } as const;
  const click = /^(?:(?:can|could|would) you )?(?:please )?(?:click|press|activate)\b(?: (.+?))?(?: for me| please)?$/i.exec(screen);
  if (click) {
    const target = click[1]?.replace(/^the /i, '').trim() ?? '';
    if (/^(?:yap yap|yapyap)(?:['’]s)? settings(?: button)?$/i.test(target)) return { kind: 'click-own-settings' } as const;
    const label = desktopAssistantHighlightLabel(target);
    // Coordinates and "it" name nothing a task could look for either.
    const vague = /^(?:at |it$|this$|that$)/i.test(target);
    // `task` marks what only agent mode can do: several steps, or a control that needs the user's yes first.
    const named = label && /^\p{L}[\p{L}\p{N} ._'’()+&-]*$/u.test(label);
    if (!vague && isRiskyDesktopAssistantControl(target)) return { kind: 'click-unavailable', task: true } as const;
    // `label`: one button can be called "Save and close", so the caller may look for it first.
    if (!vague && compound.test(target)) return { kind: 'click-unavailable', task: true, ...(named ? { label } : {}) } as const;
    if (!named || vague) {
      return !vague && mayHoldSecondAction(target) ? { kind: 'click-unavailable', task: true } as const : { kind: 'click-unavailable' } as const;
    }
    return { kind: 'click', label } as const;
  }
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
