// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import { ASSISTANT_MEMORY_LIMIT, clearAssistantMemory, loadAssistantMemory, rememberForAssistant, whenSaid } from '../utils/desktopAssistantMemory';

const KEY = 'yapyap_assistant_memory';
const entry = (n: number, answer = `answer ${n}`) => ({ question: `question ${n}`, answer });
beforeEach(() => localStorage.clear());

it('is still there after a restart, oldest first, with the mark for words from the screen', () => {
  rememberForAssistant([], entry(1));
  rememberForAssistant(loadAssistantMemory(), { ...entry(2), fromScreen: true });
  expect(loadAssistantMemory()).toMatchObject([entry(1), { ...entry(2), fromScreen: true }]);
});

it('keeps a limited number, and tells only the newest that fit', () => {
  let told = loadAssistantMemory();
  for (let n = 1; n <= ASSISTANT_MEMORY_LIMIT + 5; n++) told = rememberForAssistant(told, entry(n, 'x'.repeat(1_000)));
  expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(ASSISTANT_MEMORY_LIMIT);
  expect(told.length).toBeLessThan(7);
  expect(told.at(-1)!.question).toBe(`question ${ASSISTANT_MEMORY_LIMIT + 5}`);
  expect(rememberForAssistant([], entry(1, 'y'.repeat(9_000)))).toHaveLength(1);
});

it('says how long ago an exchange from before this conversation was', () => {
  const now = 1_000_000_000_000;
  const at = (minutes: number) => ({ ...entry(1), at: now - minutes * 60_000 });
  expect(whenSaid([at(3 * 1440), at(345), at(12), at(3), at(0)], now)).toEqual(['3 days ago', '6 hours ago', undefined, undefined, undefined]);
  // After a pause, all of it is from before.
  expect(whenSaid([at(16), at(15)], now)).toEqual(['16 minutes ago', '15 minutes ago']);
  expect(whenSaid([entry(1), at(1)], now)).toEqual(['some time ago', undefined]);
  expect(whenSaid([], now)).toEqual([]);
});

it('follows how long History is kept, and saves nothing when it is not', () => {
  localStorage.setItem(KEY, JSON.stringify([{ ...entry(1), at: Date.now() - 8 * 86_400_000 }, { ...entry(2), at: Date.now() }]));
  expect(loadAssistantMemory('30d')).toHaveLength(2);
  expect(loadAssistantMemory('7d')).toMatchObject([entry(2)]);
  expect(loadAssistantMemory('forever')).toHaveLength(1);
  const told = rememberForAssistant(loadAssistantMemory('never'), entry(3), 'never');
  // This conversation still knows it.
  expect(told).toMatchObject([entry(3)]);
  expect(localStorage.getItem(KEY)).toBeNull();
});

it('forgets everything on request, and survives broken storage', () => {
  rememberForAssistant([], entry(1));
  clearAssistantMemory();
  expect(loadAssistantMemory()).toEqual([]);
  localStorage.setItem(KEY, '{broken');
  expect(loadAssistantMemory()).toEqual([]);
  localStorage.setItem(KEY, '[1,null,{"question":2}]');
  expect(loadAssistantMemory()).toEqual([]);
});
