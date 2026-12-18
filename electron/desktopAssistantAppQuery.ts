export type DesktopAssistantAppQuery =
  | { kind: 'list' | 'more' }
  | { kind: 'find'; name: string; explicit: boolean }
  | { kind: 'installed'; name: string }
  | { kind: 'version'; name: string }
  /** "Is my Firefox up to date?": the installed version comes from Windows, the latest from a web search. */
  | { kind: 'update'; name: string };

/** Only local app inventory requests, not shell commands or web searches. */
export function parseDesktopAssistantAppQuery(transcript: string): DesktopAssistantAppQuery | null {
  if (transcript.length > 120 || /[\r\n]/.test(transcript)) return null;
  const request = transcript.normalize('NFC').trim().toLowerCase().replace(/[ \t]+/g, ' ').replace(/[.!?]$/, '');
  if (/^(?:please )?(?:list|show(?: me)?)(?: my| the| all)? (?:installed )?(?:apps|applications|programs)$/.test(request)
      || /^what (?:apps|applications|programs) (?:are installed|do i have installed)$/.test(request)) return { kind: 'list' };
  if (/^(?:show(?: me)?|list) more (?:apps|applications|programs)$/.test(request)) return { kind: 'more' };
  // "What version of Typeless do I have?": answered from Windows' list of installed programs.
  const pc = '(?: on (?:my|this) (?:pc|computer|laptop))?';
  const versionOf = [
    new RegExp(`^(?:what|which) version of (?:the )?(.+?)(?: app| application| program)?(?: (?:is installed|do i have(?: installed)?|am i (?:on|running|using)|is this|is it))?${pc}$`),
    new RegExp(`^(?:what(?:'s|’s| is) |(?:can you )?(?:please )?(?:check|tell me|show me|find) )(?:the |my )?version of (?:the )?(.+?)(?: app| application| program)?(?: (?:that )?(?:is installed|installed|i have))?${pc}$`),
    new RegExp(`^(?:what(?:'s|’s| is) |(?:can you )?(?:please )?(?:check|tell me|show me|find) )(?:the |my )?(.+?)(?:'s|’s)?(?: app| application| program)? version${pc}$`),
  ].map(pattern => pattern.exec(request)?.[1]).find(Boolean);
  if (versionOf && /^[\p{L}\p{N}][\p{L}\p{N} '+&.()_-]{0,60}$/u.test(versionOf) && versionOf.split(' ').length <= 5
    && !/^(?:the|a|my|it|this|that|windows|this app|my pc|my computer)$/.test(versionOf)) return { kind: 'version', name: versionOf };
  // "Is my Firefox up to date?": the model is never trusted to know or guess the installed version.
  const x = '(?:my |the )?(.+?)(?: app| application| program| browser)?';
  // Spoken requests come wrapped in politeness ("Can you please check that … or not?").
  const plain = request.replace(/^(?:(?:can|could|would) you |please |just )+/, '').replace(/(?: for me)?(?: or not)?(?: for me)?$/, '');
  const updateOf = [
    new RegExp(`^(?:check (?:if|whether|that) )?(?:is|are) ${x} (?:up to date|up-to-date|updated|current|(?:on )?the (?:latest|newest)(?: version)?)${pc}$`),
    new RegExp(`^(?:check|see|find out) (?:if|whether|that) ${x} (?:is|are) (?:up to date|up-to-date|updated|current|(?:on )?the (?:latest|newest)(?: version)?)${pc}$`),
    new RegExp(`^(?:do i have|am i (?:on|running|using)) the (?:latest|newest)(?: version)?(?: of)? ${x}${pc}$`),
    new RegExp(`^(?:does|do) ${x} need (?:an |to )?updat(?:e|ing)${pc}$`),
    new RegExp(`^is there (?:an update|a newer version|a new version) (?:for|of) ${x}${pc}$`),
  ].map(pattern => pattern.exec(plain)?.[1]).find(Boolean);
  if (updateOf && /^[\p{L}\p{N}][\p{L}\p{N} '+&.()_-]{0,60}$/u.test(updateOf) && updateOf.split(' ').length <= 5
    && !/^(?:it|this|that|everything|windows|pc|computer|laptop|system|drivers?|my pc|my computer|this app)$/.test(updateOf)) return { kind: 'update', name: updateOf };
  // "Is Typeless installed?", "Do I have Wispr Flow?": answered from the local app list, not a command.
  const asked = /^(?:(?:can you )?(?:please )?check (?:if|whether) (?:the )?(.+?) (?:app |application |program )?(?:is|are) |(?:is|are) (?:the )?(.+?) (?:app |application |program )?)(?:installed|on (?:my|this) (?:pc|computer|laptop))(?: on (?:my|this) (?:pc|computer|laptop))?$/.exec(request)?.slice(1, 3).find(Boolean)
    ?? /^(?:do i have|have i got|did i install)(?: the)? (.+?)(?: app| application| program)?(?: installed)?(?: on (?:my|this) (?:pc|computer|laptop))?$/.exec(request)?.[1];
  if (asked && /^[\p{L}\p{N}][\p{L}\p{N} '+&.()_-]{0,60}$/u.test(asked) && asked.split(' ').length <= 5
    && !/^(?:it|this|that|anything|something|everything)$/.test(asked)) return { kind: 'installed', name: asked };
  const match = /^(?:please )?find(?: me)?(?: the)? (.+?)( app| application| program)?$/.exec(request);
  const name = match?.[1];
  const explicit = Boolean(match?.[2]);
  return name && /^[\p{L}\p{N}][\p{L}\p{N} '+&.()_-]{0,76}$/u.test(name)
    && (explicit || !name.includes(' ')) && !/\b(?:and open|then)\b/.test(name)
    ? { kind: 'find', name, explicit } : null;
}

export function appLabelKey(label: string): string {
  return label.normalize('NFC').trim().replace(/[ \t\u00a0\u202f]+/g, ' ').toLowerCase();
}

export function rankDesktopAssistantApp(label: string, query: string): number | undefined {
  const target = appLabelKey(label);
  const wanted = appLabelKey(query);
  if (!wanted) return 0;
  if (target === wanted) return 0;
  if (target.startsWith(wanted)) return 1;
  return wanted.split(' ').every(word => target.includes(word)) ? 2 : undefined;
}

/** Names are display-only. No paths, app identifiers, or other inventory leave this function. */
export function sortedDesktopAssistantAppLabels(labels: string[], query = ''): string[] {
  const unique = new Map<string, { label: string; rank: number }>();
  for (const label of labels) {
    const rank = rankDesktopAssistantApp(label, query);
    if (rank !== undefined) unique.set(appLabelKey(label), { label: label.slice(0, 65), rank });
  }
  return [...unique.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label)).map(row => row.label);
}

const words = (text: string) => appLabelKey(text).split(/[\s:–—-]+/).filter(Boolean);

/**
 * When a spoken name is not an exact Start menu name ("comet browser" for "Comet"), the installed
 * labels whose words all appear in what was said, or that contain every spoken word. Only the
 * labels that match the most words are returned, so one result is a confident match.
 */
/** Letters apart, stopping early once past `limit`. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    if (Math.min(...row) > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length];
}

/** Speech-to-text mishears names ("typless" for Typeless): allow a letter off in 4+ letter words, two in 8+. */
function closeWord(spoken: string, own: string): boolean {
  if (spoken === own) return true;
  const shorter = Math.min(spoken.length, own.length);
  if (shorter < 4 || spoken[0] !== own[0]) return false;
  return editDistance(spoken, own, shorter >= 8 ? 2 : 1) <= (shorter >= 8 ? 2 : 1);
}

export function spokenAppMatches(labels: string[], spoken: string): string[] {
  const said = [...new Set(words(spoken))];
  if (!said.length) return [];
  const exact = matchLabels(labels, said, (a, b) => a === b);
  if (exact.length) return exact;
  const close = matchLabels(labels, said, closeWord);
  if (close.length) return close;
  // Whole names, spaces dropped: "whisper flow" is two letters off "Wispr Flow" in one short word.
  const compact = (text: string) => words(text).join('');
  const heard = compact(spoken);
  const whole = new Map<string, string>();
  for (const label of labels) if (closeWord(heard, compact(label))) whole.set(appLabelKey(label), label);
  return [...whole.values()];
}

function matchLabels(labels: string[], said: string[], same: (spoken: string, own: string) => boolean): string[] {
  const best = new Map<string, { label: string; score: number }>();
  for (const label of labels) {
    const own = words(label);
    if (!own.length) continue;
    const inSpeech = own.every(word => said.some(heard => same(heard, word)));
    const inLabel = said.every(heard => own.some(word => same(heard, word)));
    if (!inSpeech && !inLabel) continue;
    const score = own.filter(word => said.some(heard => same(heard, word))).length;
    const keyed = appLabelKey(label);
    if (!best.has(keyed) || best.get(keyed)!.score < score) best.set(keyed, { label, score });
  }
  const top = Math.max(0, ...[...best.values()].map(row => row.score));
  return [...best.values()].filter(row => row.score === top).map(row => row.label);
}
