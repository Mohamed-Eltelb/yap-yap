import type { DesktopAssistantSettings } from '../../electron/desktopAssistantActions';

/**
 * A safety net, not a length rule: the prompt tells the model how long to answer. This only stops a reply
 * that ignores it from flooding the panel. Yap Yap's own replies to actions are one line and never near it.
 */
// Above the prompt's 300 words, since models overshoot a little; text past it is cut with an ellipsis.
export const DESKTOP_ASSISTANT_ANSWER_LIMIT = { words: 400, characters: 3_200 } as const;

/** Do not show a model simply echoing the original speech before its answer. */
export function withoutDesktopAssistantEcho(text: string, speech: string, final: boolean): string {
  const reply = text.trimStart();
  const phrase = speech.trim();
  if (!phrase || !reply) return reply;
  const spoken = phrase.toLowerCase();
  const form = reply.toLowerCase();
  const echoes = [spoken, '"' + spoken + '"', '“' + spoken + '”', 'question: ' + spoken];
  for (const echo of echoes) {
    if (form === echo || (!final && echo.startsWith(form))) return '';
    if (form.startsWith(echo)) {
      const rest = reply.slice(echo.length);
      if (/^[ \t]*(?:\r?\n|—|–|:)/u.test(rest)) return rest.replace(/^[ \t]*(?:\r?\n|—|–|:)\s*/u, '');
    }
  }
  return reply;
}

/**
 * A finished answer is rendered as Markdown, but the text streamed in before it is not, so its
 * unambiguous Markdown is removed. Single * and _ stay: paths and wildcards use them (*.log, my_file).
 */
export function withoutDesktopAssistantMarkdown(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]*)[*+][ \t]+/gm, '$1- ');
}

/** Bound text shown in the panel, including provider output that ignores its instructions. */
export function boundDesktopAssistantAnswer(text: string, final: boolean): string {
  const budget = DESKTOP_ASSISTANT_ANSWER_LIMIT;
  const clean = (final ? text : withoutDesktopAssistantMarkdown(text)).trim();
  if (!clean) return '';
  const words = clean.match(/\S+/gu) ?? [];
  if (words.length <= budget.words && clean.length <= budget.characters) return clean;
  let withinChars = clean.slice(0, budget.characters - (final ? 1 : 0));
  if (/[\uD800-\uDBFF]$/.test(withinChars)) withinChars = withinChars.slice(0, -1);
  const withinWords = Array.from(withinChars.matchAll(/\S+/gu));
  const excess = withinWords[budget.words]?.index;
  let bounded = excess === undefined ? withinChars : withinChars.slice(0, excess);
  if (excess === undefined && clean.length > withinChars.length && !/\s/u.test(clean[bounded.length] ?? '')) {
    // Keep complete Latin words unless a single token or an unspaced language fills the budget.
    const boundary = bounded.search(/\s+\S*$/u);
    if (boundary > budget.characters * 0.65) bounded = bounded.slice(0, boundary);
  }
  return bounded.trimEnd() + (final ? '…' : '');
}

const words = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').match(/[\p{L}\p{N}]+/gu) ?? [];
/**
 * Whether opening this app is everything that was asked for: every word after "open" is in its name. Leaves nothing
 * over for "open Discord and leave the call", but takes "Snip & Sketch" for "open Snip and Sketch, please".
 */
export function desktopAssistantAppCoversRequest(name: string, request: string): boolean {
  const asked = /^(?:(?:can|could|would|will|you|please) )*(?:open|launch) (?:up )?(?:the )?(.+?)(?: (?:app|application|program))?(?: for me)?(?: please)?$/.exec(words(request).join(' '))?.[1];
  const known: string[] = [...words(name)];
  return Boolean(asked) && asked!.split(' ').every(word => {
    // Each word of the name counts once: "open Snip and Sketch and snip" asks for more than the app.
    const at = known.indexOf(word);
    if (at >= 0) known.splice(at, 1);
    return at >= 0;
  });
}

/** Useful local offers when the answer provider is unavailable or gives only instructions. */
export function desktopAssistantTroubleshooting(transcript: string): { action: DesktopAssistantSettings; text: string } | undefined {
  const text = transcript.normalize('NFKC').toLowerCase().replace(/’/g, "'");
  const trouble = /\b(?:won't|aren't|isn't|can't|not|cannot|failed|trouble|issue|problem|blocked|disconnecting|stopped|unable to)\b/;
  if (/\b(?:bluetooth|wireless headphones?|headphones?|earbuds?|headsets?)\b/.test(text) && trouble.test(text)) {
    return {
      action: 'bluetooth-settings',
      text: 'If the headphones are wireless, put them in pairing mode and disconnect them from any other device. If Windows already lists them, remove the old pairing and add them again.',
    };
  }
  if (/\b(?:webcam|camera)\b/.test(text) && (trouble.test(text)
    || /\b(?:allow|enable|disable|change|block|turn on|turn off|grant|deny)\b/.test(text))) {
    const disable = /\b(?:disable|deny|block|turn off|switch off)\b/.test(text);
    return {
      action: 'camera-settings',
      text: disable
        ? 'Use Camera access to turn access off for the device, or turn it off only for the app in the list.'
        : 'Check Camera access and the permission for the app you’re using. For a desktop app such as a browser, also check “Let desktop apps access your camera.”',
    };
  }
  return undefined;
}

