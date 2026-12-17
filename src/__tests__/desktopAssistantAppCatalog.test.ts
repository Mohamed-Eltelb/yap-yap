import { Buffer } from 'node:buffer';
import { win32 as path } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createDesktopAssistantAppCatalog,
  parseDesktopAssistantAppName,
  readDesktopAssistantShortcut,
  type DesktopAssistantAppCatalogDeps,
} from '../../electron/desktopAssistantAppCatalog';

const roaming = 'C:\\Users\\Example\\AppData\\Roaming';
const local = 'C:\\Users\\Example\\AppData\\Local';
const programData = 'C:\\ProgramData';
const programs = 'C:\\Program Files';
const startTail = 'Microsoft\\Windows\\Start Menu\\Programs';
const start = path.join(roaming, startTail);
const common = path.join(programData, startTail);
const app = 'C:\\Program Files\\TestApp\\TestApp.exe';
const discord = path.join(local, 'Discord', 'Discord.exe');
const updater = path.join(local, 'Discord', 'Update.exe');

it.each([
  'Can you please open Discord?',
  'Could you, please open the Discord app for me?',
  'Would you launch Discord please?',
  'Please can you open the app called Discord?',
])('recognizes %s as one explicit local target', phrase => {
  expect(parseDesktopAssistantAppName(phrase)).toBe('discord');
});

it.each([
  'How can you open Discord?',
  'Can you please not open Discord?',
  'Can you open Discord and close Slack?',
  'Can you please open Discord --incognito?',
  'Can you please open it?',
  'Can you open Discord; run another command?',
])('does not turn %s into a launch', phrase => {
  expect(parseDesktopAssistantAppName(phrase)).toBeNull();
});

it('can cross-check a launch target without launching, then dispatches only once', async () => {
  const deps = fixture([[start, 'TestApp', app]]);
  const prepared = await createDesktopAssistantAppCatalog(deps).prepareOpen('testapp', () => true);
  expect(prepared.status).toBe('ready');
  if (prepared.status !== 'ready') throw new Error('No safe prepared app');
  expect(deps.launch).not.toHaveBeenCalled();
  expect((await prepared.launch()).status).toBe('opened');
  expect((await prepared.launch()).status).toBe('cancelled');
  expect(deps.launch).toHaveBeenCalledExactlyOnceWith(app);
});

function lnk(target: string, args = '', extraFlags = 0, infoFlags = 1) {
  const encoded = Buffer.from(target + '\0', 'ascii');
  const header = Buffer.alloc(76);
  header.writeUInt32LE(76);
  Buffer.from('0114020000000000c000000000000046', 'hex').copy(header, 4);
  header.writeUInt32LE(2 | 0x80 | (args ? 0x20 : 0) | extraFlags, 20);
  const info = Buffer.alloc(28 + encoded.length + 1);
  info.writeUInt32LE(info.length);
  info.writeUInt32LE(28, 4);
  info.writeUInt32LE(infoFlags, 8);
  info.writeUInt32LE(28, 16);
  info.writeUInt32LE(28 + encoded.length, 24);
  encoded.copy(info, 28);
  const tail = Buffer.alloc(args ? 2 + args.length * 2 : 0);
  if (args) {
    tail.writeUInt16LE(args.length);
    tail.write(args, 2, 'utf16le');
  }
  return Buffer.concat([header, info, tail]);
}

function fixture(rows: [directory: string, label: string, target: string, args?: string][]) {
  const dirs = new Map<string, Set<string>>();
  const links = new Map<string, { target: string; args: string }>();
  for (const [directory, label, target, args = ''] of rows) {
    if (!dirs.has(directory)) dirs.set(directory, new Set());
    dirs.get(directory)?.add(label + '.lnk');
    links.set(path.join(directory, label + '.lnk'), { target, args });
  }
  return {
    platform: 'win32', appData: roaming, localAppData: local, programData, programFiles: programs,
    realPath: vi.fn(async (file: string) => file),
    listEntries: vi.fn(async (directory: string) => [...(dirs.get(directory) ?? [])]
      .map(name => ({ name, isFile: () => true, isDirectory: () => false }))),
    readShortcut: vi.fn(async (file: string) => links.get(file)),
    isGuiImage: vi.fn(async (_file: string) => true),
    isFixedDrive: vi.fn((_root: string) => true),
    launch: vi.fn(async (_file: string) => {}),
  } satisfies DesktopAssistantAppCatalogDeps;
}

describe('desktop assistant installed app names', () => {
  it.each([['Open Discord.', 'discord'], ['Please open Visual   Studio Code!', 'visual studio code'],
    ['open Notepad++ please', 'notepad++'], ['could you open Discord', 'discord']])('accepts a single explicit %j', (text, name) => {
    expect(parseDesktopAssistantAppName(text)).toBe(name);
  });
  it.each(['Discord', 'open Discord --test', 'open Discord then open Zed',
    'open https://example.invalid', 'open C:\\Desktop\\a.exe', 'open PowerShell', 'open command prompt', 'open x\nopen y'])
    ('rejects commands outside the literal local-app grammar: %j', text => {
      expect(parseDesktopAssistantAppName(text)).toBeNull();
    });
});

describe('local shortcut metadata', () => {
  it('parses a fixed target and any stored arguments without performing OS resolution', () => {
    expect(readDesktopAssistantShortcut(lnk(app))).toEqual({ target: app, args: '' });
    expect(readDesktopAssistantShortcut(lnk(updater, '--processStart Discord.exe')))
      .toEqual({ target: updater, args: '--processStart Discord.exe' });
  });
  it('rejects RunAs, network, and truncated shortcut records', () => {
    expect(readDesktopAssistantShortcut(lnk(app, '', 0x2000))).toBeUndefined();
    expect(readDesktopAssistantShortcut(lnk(app, '', 0, 3))).toBeUndefined();
    expect(readDesktopAssistantShortcut(lnk(app).subarray(0, 88))).toBeUndefined();
  });
});

describe('desktop assistant installed app catalog', () => {
  it('launches only the unique exact display name', async () => {
    const deps = fixture([[start, 'Test App', app], [common, 'Other', app]]);
    const catalog = createDesktopAssistantAppCatalog(deps);
    expect(await catalog.open('test', () => true)).toEqual({ status: 'not-found' });
    expect(deps.readShortcut).not.toHaveBeenCalled();
    expect(await catalog.open('test app', () => true)).toEqual({ status: 'opened', label: 'Test App' });
    expect(deps.launch).toHaveBeenCalledExactlyOnceWith(app);
  });

  it('opens a per-user browser install and drops only Chromium’s launch-source tag', async () => {
    const comet = path.join(local, 'Perplexity', 'Comet', 'Application', 'comet.exe');
    const deps = fixture([[start, 'Comet', comet, '--source-shortcut-location=start-menu']]);
    expect(await createDesktopAssistantAppCatalog(deps).open('comet', () => true)).toEqual({ status: 'opened', label: 'Comet' });
    expect(deps.launch).toHaveBeenCalledExactlyOnceWith(comet);
  });

  it.each([
    ['a temp folder', path.join(local, 'Temp', 'Comet', 'comet.exe'), ''],
    ['any other argument', path.join(local, 'Perplexity', 'Comet', 'comet.exe'), '--load-extension=C:\\x'],
    ['a tag with extra arguments', path.join(local, 'Perplexity', 'Comet', 'comet.exe'), '--source-shortcut-location=start-menu --x'],
  ])('still refuses a per-user shortcut into %s', async (_case, target, args) => {
    const deps = fixture([[start, 'Comet', target, args]]);
    expect(await createDesktopAssistantAppCatalog(deps).open('comet', () => true)).toEqual({ status: 'not-found' });
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('does not guess between different applications sharing a name', async () => {
    const deps = fixture([[start, 'Test App', app], [common, 'Test App', path.join(programs, 'Other', 'Other.exe')]]);
    expect(await createDesktopAssistantAppCatalog(deps).open('test app', () => true)).toEqual({ status: 'ambiguous' });
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('deduplicates the actual registered Discord target and never launches its updater', async () => {
    const deps = fixture([[start, 'Discord', discord], [common, 'Discord', updater, '--processStart Discord.exe']]);
    expect(await createDesktopAssistantAppCatalog(deps).open('discord', () => true)).toEqual({ status: 'opened', label: 'Discord' });
    expect(deps.launch).toHaveBeenCalledExactlyOnceWith(discord);
  });

  it('rejects shortcut arguments, command runners, remote targets, missing UI, and cancellation', async () => {
    const deps = fixture([
      [start, 'Test App', app, '--anything'],
      [start, 'Pretend', path.join(programs, 'Tools', 'cmd.exe')],
      [start, 'Remote', '\\\\example\\share\\a.exe'],
      [start, 'Picture Viewer', app],
      [start, 'Redirected', path.join(programs, 'Alias', 'Alias.exe')],
    ]);
    const realPath = deps.realPath.getMockImplementation()!;
    deps.realPath.mockImplementation(file => file.endsWith('Alias.exe') ? Promise.resolve('C:\\Other\\Other.exe') : realPath(file));
    const catalog = createDesktopAssistantAppCatalog(deps);
    for (const name of ['test app', 'pretend', 'remote', 'redirected']) {
      expect(await catalog.open(name, () => true)).toEqual({ status: 'not-found' });
    }
    deps.isGuiImage.mockResolvedValue(false);
    expect(await catalog.open('picture viewer', () => true)).toEqual({ status: 'not-found' });
    expect(await catalog.open('picture viewer', () => false)).toEqual({ status: 'cancelled' });
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('checks session ownership again immediately before dispatch', async () => {
    const deps = fixture([[start, 'Test App', app]]);
    let active = true;
    deps.isGuiImage.mockImplementation(async () => {
      active = false;
      return true;
    });
    expect(await createDesktopAssistantAppCatalog(deps).open('test app', () => active)).toEqual({ status: 'cancelled' });
    expect(deps.launch).not.toHaveBeenCalled();
  });
});
