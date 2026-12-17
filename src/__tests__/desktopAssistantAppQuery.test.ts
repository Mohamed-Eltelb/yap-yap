import { expect, it } from 'vitest';
import { parseDesktopAssistantAppQuery, sortedDesktopAssistantAppLabels } from '../../electron/desktopAssistantAppQuery';

it('parses an inventory list, next page and explicit app search without arbitrary arguments', () => {
  expect(parseDesktopAssistantAppQuery('List installed apps.')).toEqual({ kind: 'list' });
  expect(parseDesktopAssistantAppQuery('Show more applications')).toEqual({ kind: 'more' });
  expect(parseDesktopAssistantAppQuery('Find the Discord app.')).toEqual({ kind: 'find', name: 'discord', explicit: true });
  expect(parseDesktopAssistantAppQuery('Find Discord.')).toEqual({ kind: 'find', name: 'discord', explicit: false });
  expect(parseDesktopAssistantAppQuery('Find the latest weather forecast')).toBeNull();
  expect(parseDesktopAssistantAppQuery('Find C:\\Windows')).toBeNull();
  expect(parseDesktopAssistantAppQuery('Find Discord and open Zed')).toBeNull();
  expect(parseDesktopAssistantAppQuery('open Discord')).toBeNull();
});

it('ranks exact before prefix and substring, deduplicating display names', () => {
  expect(sortedDesktopAssistantAppLabels(['The Discord Client', 'Discord Canary', 'Discord', 'Discord'], 'discord'))
    .toEqual(['Discord', 'Discord Canary', 'The Discord Client']);
});
