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

it('matches a name speech-to-text misheard by a letter or two, but only when nothing matches exactly', () => {
  const installed = ['Typeless', 'Notion', 'Steam', 'Teams', 'Spotify', 'Obsidian', 'Photoshop', 'Note'];
  expect(spokenAppMatches(installed, 'typless')).toEqual(['Typeless']);
  expect(spokenAppMatches(installed, 'the typless app')).toEqual(['Typeless']);
  expect(spokenAppMatches(installed, 'spotfy')).toEqual(['Spotify']);
  expect(spokenAppMatches(installed, 'obsidain')).toEqual(['Obsidian']);
  expect(spokenAppMatches(installed, 'note')).toEqual(['Note']);
  // Too far off, too short, or a different first letter.
  expect(spokenAppMatches(installed, 'typo')).toEqual([]);
  expect(spokenAppMatches(installed, 'stem')).toEqual(['Steam']);
  expect(spokenAppMatches(installed, 'eams')).toEqual([]);
  expect(spokenAppMatches(installed, 'photos')).toEqual([]);
});

it('matches a whole name that is a few letters off once its spaces are dropped', () => {
  expect(spokenAppMatches(['Wispr Flow', 'Typeless', 'Flow Launcher'], 'whisper flow')).toEqual(['Wispr Flow']);
  expect(spokenAppMatches(['Wispr Flow', 'Typeless'], 'whisperflow')).toEqual(['Wispr Flow']);
});

it.each([
  ['Is Typeless installed?', 'typeless'],
  ['is the wispr flow app installed on my pc', 'wispr flow'],
  ['Do I have Typeless?', 'typeless'],
  ['Do I have Spotify installed on my computer?', 'spotify'],
  ['check if firefox is installed', 'firefox'],
  ['Is Discord on my laptop?', 'discord'],
])('reads "%s" as an installed-app question', (said, name) => {
  expect(parseDesktopAssistantAppQuery(said)).toEqual({ kind: 'installed', name });
});

it.each(['Is it installed?', 'Is this installed?', 'Do I have time to finish this report before the meeting starts tomorrow', 'is the update installed and ready to restart my computer now'])(
  'does not read "%s" as an installed-app question', said => {
    expect(parseDesktopAssistantAppQuery(said)?.kind).not.toBe('installed');
  });
