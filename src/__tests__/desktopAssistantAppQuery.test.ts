import { expect, it } from 'vitest';
import { parseDesktopAssistantAppQuery, spokenAppMatches, sortedDesktopAssistantAppLabels } from '../../electron/desktopAssistantAppQuery';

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

it('matches a spoken name with extra words to the one installed app it names', () => {
  const installed = ['Comet', 'Google Chrome', 'Microsoft Edge', 'Visual Studio Code', 'Visual Studio 2022'];
  expect(spokenAppMatches(installed, 'comet browser')).toEqual(['Comet']);
  expect(spokenAppMatches(installed, 'the comet browser')).toEqual(['Comet']);
  expect(spokenAppMatches(installed, 'chrome')).toEqual(['Google Chrome']);
  expect(spokenAppMatches(installed, 'visual studio')).toEqual(['Visual Studio Code', 'Visual Studio 2022']);
  expect(spokenAppMatches(installed, 'firefox')).toEqual([]);
});
