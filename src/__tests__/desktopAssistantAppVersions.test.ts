import { expect, it } from 'vitest';
import { matchInstalledPrograms, parseInstalledPrograms, readInstalledPrograms } from '../../electron/desktopAssistantAppVersions';
import { parseDesktopAssistantAppQuery } from '../../electron/desktopAssistantAppQuery';

const programs = parseInstalledPrograms([
  'Typeless 2.15.0\t2.15.0', 'Mozilla Firefox (x64 en-US)\t162.0.1', 'Wispr Flow\t1.6.1710', 'Discord\t1.0.9274',
  'Microsoft Visual C++ 2015-2022 Redistributable (x64)\t14.40.33810', 'Microsoft Visual C++ 2015-2022 Redistributable (x86)\t14.40.33810',
  'Bad\tversion; rm -rf', 'No version\t', 'Discord\t1.0.9274',
].join('\r\n'));

it('keeps only named programs with a plain version, once each', () => {
  expect(programs.map(program => program.name)).toEqual(['Typeless 2.15.0', 'Mozilla Firefox (x64 en-US)', 'Wispr Flow', 'Discord',
    'Microsoft Visual C++ 2015-2022 Redistributable (x64)', 'Microsoft Visual C++ 2015-2022 Redistributable (x86)']);
});

it.each([
  ['typeless', ['2.15.0']],
  ['typless', ['2.15.0']],
  ['firefox', ['162.0.1']],
  ['whisper flow', ['1.6.1710']],
  ['microsoft visual c++ 2015-2022 redistributable', ['14.40.33810', '14.40.33810']],
  ['tavlis', []],
])('finds the version of "%s" by its plain name', (spoken, versions) => {
  expect(matchInstalledPrograms(programs, spoken).map(program => program.version)).toEqual(versions);
});

it.each([
  ['What version of Typeless do I have?', 'typeless'],
  ['Check the Typeless version', 'typeless'],
  ['check typeless version', 'typeless'],
  ["What's the version of Wispr Flow installed on my PC?", 'wispr flow'],
  ['Which version of the Discord app is installed?', 'discord'],
  ['Tell me the Firefox version', 'firefox'],
])('reads "%s" as a version question', (said, name) => {
  expect(parseDesktopAssistantAppQuery(said)).toEqual({ kind: 'version', name });
});

it.each(['What version is this?', 'Check the version', 'What version of Windows am I on?'])('does not read "%s" as an app version question', said => {
  expect(parseDesktopAssistantAppQuery(said)?.kind).not.toBe('version');
});

it.each([
  ['Is my Firefox up to date?', 'firefox'],
  ['Is Discord on the latest version?', 'discord'],
  ['Check if Typeless is up to date', 'typeless'],
  ['Do I have the latest version of Wispr Flow?', 'wispr flow'],
  ['Does Discord need an update?', 'discord'],
  ['Is there an update for the Firefox browser?', 'firefox'],
  ['Can you please check that my Firefox is up to date or not?', 'firefox'],
  ['Could you check whether Discord is on the latest version for me?', 'discord'],
])('reads "%s" as an update question', (said, name) => {
  expect(parseDesktopAssistantAppQuery(said)).toEqual({ kind: 'update', name });
});

it.each(['Is it up to date?', 'Is Windows up to date?', 'Is my PC up to date?'])('does not read "%s" as an app update question', said => {
  expect(parseDesktopAssistantAppQuery(said)?.kind).not.toBe('update');
});

it.skipIf(process.platform !== 'win32')('reads installed programs from this PC', async () => {
  const found = await readInstalledPrograms(AbortSignal.timeout(25_000));
  expect(found.length).toBeGreaterThan(0);
  expect(found.every(program => program.name && program.version)).toBe(true);
  // A follow-up within two minutes reuses the list instead of starting PowerShell again.
  const started = Date.now();
  expect(await readInstalledPrograms(AbortSignal.timeout(25_000))).toBe(found);
  expect(Date.now() - started).toBeLessThan(50);
}, 30_000);
