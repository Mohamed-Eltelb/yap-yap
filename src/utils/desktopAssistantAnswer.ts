import type { DesktopAssistantSettings } from '../../electron/desktopAssistantActions';

const asksForDetail = /\b(?:in detail|more detail|more background|go deeper|elaborate|step[- ]by[- ]step|walk me through|long(?:er)? answer|comprehensive|thorough(?:ly)?|in depth)\b|(?:بالتفصيل|تفاصيل أكتر|تفاصيل أكثر|خطوة بخطوة|شرح مفصل)/iu;

/**
 * Room for an answer to a question. Confirmations of actions (opening an app, a highlight) are Yap Yap's
 * own one-liners and never use this; a question gets a full answer, and the panel scrolls.
 */
export function desktopAssistantAnswerBudget(transcript: string): { words: number; characters: number } {
  return asksForDetail.test(transcript) ? { words: 300, characters: 2_400 } : { words: 150, characters: 1_200 };
}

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

/** Bound text shown in the tiny HUD, including provider output that ignores its instructions. */
export function boundDesktopAssistantAnswer(text: string, budget: ReturnType<typeof desktopAssistantAnswerBudget>, final: boolean): string {
  const clean = (final ? text : withoutDesktopAssistantMarkdown(text)).trim();
  if (!clean) return '';
  // A list cut partway reads as broken, so a list gets the detailed answer's room.
  if ((clean.match(/^[ \t]*(?:[-*+•]|\d{1,2}[.)])[ \t]+\S/gmu) ?? []).length >= 2) {
    budget = { words: Math.max(budget.words, 300), characters: Math.max(budget.characters, 2_400) };
  }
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

