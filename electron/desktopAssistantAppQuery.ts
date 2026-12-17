export type DesktopAssistantAppQuery =
  | { kind: 'list' | 'more' }
  | { kind: 'find'; name: string; explicit: boolean };

/** Only local app inventory requests, not shell commands or web searches. */
export function parseDesktopAssistantAppQuery(transcript: string): DesktopAssistantAppQuery | null {
  if (transcript.length > 120 || /[\r\n]/.test(transcript)) return null;
  const request = transcript.normalize('NFC').trim().toLowerCase().replace(/[ \t]+/g, ' ').replace(/[.!?]$/, '');
  if (/^(?:please )?(?:list|show(?: me)?)(?: my| the| all)? (?:installed )?(?:apps|applications|programs)$/.test(request)
      || /^what (?:apps|applications|programs) (?:are installed|do i have installed)$/.test(request)) return { kind: 'list' };
  if (/^(?:show(?: me)?|list) more (?:apps|applications|programs)$/.test(request)) return { kind: 'more' };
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
export function spokenAppMatches(labels: string[], spoken: string): string[] {
  const said = new Set(words(spoken));
  if (!said.size) return [];
  const best = new Map<string, { label: string; score: number }>();
  for (const label of labels) {
    const own = words(label);
    if (!own.length) continue;
    const inSpeech = own.every(word => said.has(word));
    const inLabel = [...said].every(word => own.includes(word));
    if (!inSpeech && !inLabel) continue;
    const score = own.filter(word => said.has(word)).length;
    const keyed = appLabelKey(label);
    if (!best.has(keyed) || best.get(keyed)!.score < score) best.set(keyed, { label, score });
  }
  const top = Math.max(0, ...[...best.values()].map(row => row.score));
  return [...best.values()].filter(row => row.score === top).map(row => row.label);
}
