// What the assistant remembers of earlier conversations. It stays on this computer, in the app's own storage, and goes
// along with a question so that "the file from yesterday" means something. It outlives closing the assistant and the app.
import type { RetentionPolicy } from '../types/app';
import { retentionCutoff } from '../services/stats';

export type AssistantMemory = {
  question: string;
  answer: string;
  /** A task's last words, which can repeat what a page or a message says. */
  fromScreen?: true;
  at?: number;
};

const KEY = 'yapyap_assistant_memory';
export const ASSISTANT_MEMORY_LIMIT = 40;
/** What goes along with a question: the newest exchanges, within this many characters. */
const TOLD_CHARS = 6_000;

const isEntry = (value: unknown): value is AssistantMemory => {
  const entry = value as AssistantMemory | null;
  return Boolean(entry) && typeof entry!.question === 'string' && typeof entry!.answer === 'string';
};

function read(retention: RetentionPolicy): AssistantMemory[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    const cutoff = retentionCutoff(retention);
    return Array.isArray(saved) ? saved.filter(isEntry).filter(entry => (entry.at ?? 0) >= cutoff) : [];
  } catch {
    return [];
  }
}

function write(entries: AssistantMemory[]) {
  try {
    if (entries.length) localStorage.setItem(KEY, JSON.stringify(entries));
    else localStorage.removeItem(KEY);
  } catch { /* full or blocked: this conversation still works */ }
}

/** The newest exchanges that fit, oldest first. The last one always comes along. */
function told(entries: readonly AssistantMemory[]): AssistantMemory[] {
  const kept: AssistantMemory[] = [];
  let size = 0;
  for (const entry of [...entries].reverse()) {
    size += entry.question.length + entry.answer.length;
    if (kept.length && size > TOLD_CHARS) break;
    kept.unshift(entry);
  }
  return kept;
}

/** A longer silence than this ends a conversation. */
const CONVERSATION_GAP_MS = 10 * 60_000;

function ago(ms: number): string {
  const [n, unit] = ms < 3_600_000 ? [ms / 60_000, 'minute'] : ms < 86_400_000 ? [ms / 3_600_000, 'hour'] : [ms / 86_400_000, 'day'];
  const count = Math.max(1, Math.round(n));
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/**
 * When each exchange from before this conversation was. Without it, "mute my microphone" from this morning reads like
 * something that still has to be done.
 */
export function whenSaid(entries: readonly AssistantMemory[], now = Date.now()): (string | undefined)[] {
  let next = now;
  let over = false;
  return entries.map((_, i) => entries[entries.length - 1 - i]).map(({ at }) => {
    over ||= at === undefined || next - at > CONVERSATION_GAP_MS;
    next = at ?? next;
    return over ? (at === undefined ? 'some time ago' : ago(now - at)) : undefined;
  }).reverse();
}

/** Follows the user's choice of how long History is kept, and drops what is older. */
export function loadAssistantMemory(retention: RetentionPolicy = 'forever'): AssistantMemory[] {
  const entries = read(retention);
  write(entries);
  return told(entries);
}

/** Adds an exchange to `current`, what is told now. Nothing is saved when History is not kept either. */
export function rememberForAssistant(current: readonly AssistantMemory[], entry: AssistantMemory, retention: RetentionPolicy = 'forever'): AssistantMemory[] {
  const added = { ...entry, at: Date.now() };
  if (retention !== 'never') write([...read(retention), added].slice(-ASSISTANT_MEMORY_LIMIT));
  return told([...current, added]);
}

export const clearAssistantMemory = () => write([]);
