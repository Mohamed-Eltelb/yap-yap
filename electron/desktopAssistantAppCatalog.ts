import { spawn } from 'node:child_process';
import { open as openFile, readdir, realpath } from 'node:fs/promises';
import { win32 as path } from 'node:path';
import { normalizeDesktopAssistantOpenSpeech } from './desktopAssistantCommand';

const startMenuTail = ['Microsoft', 'Windows', 'Start Menu', 'Programs'];
const blocked = /(?:^|[\s_.\\-])(?:admin(?:istrative|istrator)?|cmd|command prompt|console|control panel|developer command|event viewer|git bash|git-bash|mshta|powershell|pwsh|regedit|regsvr32|registry editor|rundll32|runas|script(?:ing)?|setup|terminal|uninstall(?:er)?|update(?:r)?|windows tools|wscript|cscript|taskmgr|task manager)(?:$|[\s_.\\-])/i;
const blockedExecutables = /^(?:cmd|conhost|powershell(?:_ise)?|pwsh|wscript|cscript|mshta|msiexec|regedit|regsvr32|rundll32|runas|schtasks|taskmgr|mmc|explorer|control|computerdefaults|wt|windowsterminal|bash|git-bash|git-cmd|sh|wsl|pythonw?|node|nodejs|perl|ruby|javaw?|autohotkey(?:ux|u32|u64)?|putty|plink)(?:\.exe)$/i;

function normalizedName(name: string): string | undefined {
  if (name.length > 100 || /[\r\n]/.test(name)) return undefined;
  const normalized = name.normalize('NFC').trim().replace(/[ \t]+/g, ' ');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '+&.()_-]*$/u.test(normalized) ||
      /(?:\bthen\b|\band\s+(?:open|launch|close|run|execute|find|show|list|install|delete|quit)\b|(?:^|\s)-{1,2}[\p{L}\p{N}])/iu.test(normalized)) return undefined;
  return normalized.toLowerCase();
}

/** Only a single literal request to open an app; this never supplies paths or arguments. */
export function parseDesktopAssistantAppName(transcript: unknown): string | null {
  if (typeof transcript !== 'string' || transcript.length > 120 || /[\r\n]/.test(transcript)) return null;
  const request = normalizeDesktopAssistantOpenSpeech(transcript);
  const name = /^(?:please )?open (.+?)(?: please)?[.!?]?$/i.exec(request)?.[1];
  if (!name || /^(?:it|this|that|one|the app|any app)$/i.test(name)) return null;
  const normalized = normalizedName(name);
  return normalized && !blocked.test(normalized) ? normalized : null;
}

function localPath(input: string | undefined): string | undefined {
  if (!input || !/^[a-z]:[\\/]/i.test(input) || /[:*?"<>|\x00-\x1f]/.test(input.slice(2))) return undefined;
  const full = path.normalize(input);
  return full === path.parse(full).root ? undefined : full;
}
const key = (value: string) => value.toLowerCase();
const under = (root: string, file: string) => key(file).startsWith(key(root.replace(/\\+$/, '') + '\\'));
const rooted = (root: string | undefined, ...parts: string[]) => {
  const local = localPath(root);
  return local ? path.join(local, ...parts) : undefined;
};

type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });
let getDriveType: ((root: string) => number) | undefined;
function windowsFixedDrive(root: string): boolean {
  if (process.platform !== 'win32') return false;
  if (!getDriveType) {
    const ffi = require('koffi') as Koffi;
    getDriveType = ffi.load('kernel32.dll').func('__stdcall', 'GetDriveTypeW', 'uint', ['str16']) as (root: string) => number;
  }
  return getDriveType(root) === 3; // DRIVE_FIXED, not a mapped network drive.
}

interface Shortcut { target: string; args: string }
const LINK_HEADER = 0x4c;
const LINK_CLSID = '0114020000000000c000000000000046';
const MAX_SHORTCUT_SIZE = 64 * 1024;

function terminated(buffer: Buffer, from: number, to: number, unicode: boolean): string | undefined {
  const step = unicode ? 2 : 1;
  for (let i = from; i + step <= to; i += step) {
    if (buffer[i] === 0 && (!unicode || buffer[i + 1] === 0)) {
      const bytes = buffer.subarray(from, i);
      if (!unicode && bytes.some(byte => byte >= 128)) return undefined; // Never guess an ANSI code page.
      return bytes.toString(unicode ? 'utf16le' : 'ascii');
    }
  }
  return undefined;
}

/** Read only the local LinkInfo and optional arguments from the MS-SHLLINK file. No Shell/COM resolution. */
export function readDesktopAssistantShortcut(buffer: Buffer): Shortcut | undefined {
  if (buffer.length < LINK_HEADER || buffer.length > MAX_SHORTCUT_SIZE ||
      buffer.readUInt32LE(0) !== LINK_HEADER || buffer.subarray(4, 20).toString('hex') !== LINK_CLSID) return undefined;
  const flags = buffer.readUInt32LE(20);
  if (!(flags & 2) || flags & (0x100 | 0x1000 | 0x2000)) return undefined; // No forced ID-list, advertised, or RunAs links.
  let offset = LINK_HEADER;
  if (flags & 1) {
    if (offset + 2 > buffer.length) return undefined;
    offset += 2 + buffer.readUInt16LE(offset);
  }
  if (offset + 28 > buffer.length) return undefined;
  const size = buffer.readUInt32LE(offset);
  const headerSize = buffer.readUInt32LE(offset + 4);
  const fields = buffer.readUInt32LE(offset + 8);
  const end = offset + size;
  if (headerSize < 28 || headerSize > size || end > buffer.length || fields !== 1) return undefined; // Local-only LinkInfo.
  const baseUnicode = headerSize >= 36 ? buffer.readUInt32LE(offset + 28) : 0;
  const suffixUnicode = headerSize >= 36 ? buffer.readUInt32LE(offset + 32) : 0;
  const baseAt = baseUnicode || buffer.readUInt32LE(offset + 16);
  const suffixAt = suffixUnicode || buffer.readUInt32LE(offset + 24);
  if (baseAt < headerSize || suffixAt < headerSize || baseAt >= size || suffixAt >= size) return undefined;
  const base = terminated(buffer, offset + baseAt, end, !!baseUnicode);
  const suffix = terminated(buffer, offset + suffixAt, end, !!suffixUnicode);
  if (!base || suffix === undefined || path.isAbsolute(suffix) || suffix.includes(':') ||
      suffix.split(/[\\/]/).includes('..')) return undefined;
  const target = localPath(suffix ? path.join(base, suffix) : base);
  if (!target) return undefined;

  const unicode = !!(flags & 0x80);
  let args = '';
  offset = end;
  for (let bit = 2; bit <= 6; bit++) {
    if (!(flags & (1 << bit))) continue;
    if (offset + 2 > buffer.length) return undefined;
    const length = buffer.readUInt16LE(offset) * (unicode ? 2 : 1);
    offset += 2;
    if (offset + length > buffer.length) return undefined;
    if (bit === 5) args = buffer.toString(unicode ? 'utf16le' : 'latin1', offset, offset + length);
    offset += length;
  }
  return { target, args };
}

async function readShortcut(file: string): Promise<Shortcut | undefined> {
  const handle = await openFile(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_SHORTCUT_SIZE) return undefined;
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead === buffer.length ? readDesktopAssistantShortcut(buffer) : undefined;
  } finally {
    await handle.close();
  }
}

async function isGuiImage(file: string): Promise<boolean> {
  const handle = await openFile(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) return false;
    const dos = Buffer.alloc(64);
    if ((await handle.read(dos, 0, 64, 0)).bytesRead !== 64 || dos.readUInt16LE(0) !== 0x5a4d) return false;
    const pe = dos.readUInt32LE(60);
    if (pe < 64 || pe > 1024 * 1024) return false;
    const header = Buffer.alloc(94);
    if ((await handle.read(header, 0, header.length, pe)).bytesRead !== header.length ||
        header.readUInt32LE(0) !== 0x4550 || header.readUInt16LE(20) < 70 || header.readUInt16LE(22) & 0x2000) return false;
    return [0x10b, 0x20b].includes(header.readUInt16LE(24)) && header.readUInt16LE(92) === 2;
  } finally {
    await handle.close();
  }
}

async function spawnGui(executable: string): Promise<void> {
  const child = spawn(executable, [], {
    cwd: path.dirname(executable), detached: true, shell: false, stdio: 'ignore', windowsHide: true,
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
}

interface Entry { name: string; isDirectory(): boolean; isFile(): boolean }
export interface DesktopAssistantAppCatalogDeps {
  platform: string;
  appData?: string;
  programData?: string;
  localAppData?: string;
  programFiles?: string;
  programFilesX86?: string;
  realPath?(requested: string): Promise<string>;
  listEntries?(directory: string): Promise<Entry[]>;
  isFixedDrive?(root: string): boolean;
  readShortcut?(file: string): Promise<Shortcut | undefined>;
  isGuiImage?(file: string): Promise<boolean>;
  launch?(file: string): Promise<void>;
}
export type DesktopAssistantAppResult =
  | { status: 'opened'; label: string }
  | { status: 'not-found' | 'ambiguous' | 'cancelled' | 'launch-failed' };

type PreparedDesktopAssistantApp =
  | { status: 'ready'; label: string; launch(): Promise<DesktopAssistantAppResult> }
  | { status: 'not-found' | 'ambiguous' | 'cancelled' | 'launch-failed' };

export function createDesktopAssistantAppCatalog(deps: DesktopAssistantAppCatalogDeps) {
  const startRoots = [rooted(deps.appData, ...startMenuTail), rooted(deps.programData, ...startMenuTail)];
  const installRoots = [rooted(deps.localAppData, 'Programs'), localPath(deps.programFiles), localPath(deps.programFilesX86)];
  const discordRoot = rooted(deps.localAppData, 'Discord');
  // Per-user browsers (Chrome, Brave, Comet, Vivaldi…) install to %LOCALAPPDATA%\<Vendor>\…, not Programs.
  const userRoot = localPath(deps.localAppData);
  const userInstall = (target: string) => {
    if (!userRoot || !under(userRoot, target)) return false;
    const vendor = path.relative(userRoot, target).split(/[\\/]/)[0] ?? '';
    return !/^(?:temp|tmp|packages|microsoft|programs|crashdumps|cache|d3dscache)$/i.test(vendor);
  };
  const fixedDrive = deps.isFixedDrive ?? windowsFixedDrive;
  const resolve = deps.realPath ?? realpath;
  const list = deps.listEntries ?? (directory => readdir(directory, { withFileTypes: true }));
  const shortcut = deps.readShortcut ?? readShortcut;
  const graphical = deps.isGuiImage ?? isGuiImage;
  const launch = deps.launch ?? spawnGui;

  async function verify(requested: string): Promise<string | undefined> {
    if (!localPath(requested) || !fixedDrive(path.parse(requested).root)) return undefined;
    try {
      const actual = localPath(await resolve(requested));
      return actual && key(actual) === key(requested) ? actual : undefined;
    } catch {
      return undefined;
    }
  }

  async function candidate(name: string, linkFile: string): Promise<string | undefined> {
    const safeLink = await verify(linkFile);
    if (!safeLink) return undefined;
    try {
      const info = await shortcut(safeLink);
      if (!info) return undefined;
      let target = localPath(info.target);
      if (!target) return undefined;
      const discord = discordRoot && path.join(discordRoot, 'Discord.exe');
      const discordUpdater = discordRoot && path.join(discordRoot, 'Update.exe');
      const registeredDiscord = name === 'discord' && discord && key(target) === key(discord);
      if (name === 'discord' && discord && discordUpdater &&
          key(target) === key(discordUpdater) && /^--processStart\s+"?Discord\.exe"?$/i.test(info.args.trim())) {
        // Squirrel can register an updater command. Ignore arguments; launch only the real app.
        target = discord;
      } else if (info.args.trim() && !/^--source-shortcut-location=[\w-]+$/i.test(info.args.trim())) {
        // Only Chromium's harmless launch-source tag is allowed; it is dropped, the app launches with no arguments.
        return undefined;
      } else if (!registeredDiscord && !installRoots.some(root => root && under(root, target!)) && !userInstall(target)) {
        return undefined;
      }
      const executableName = path.basename(target);
      if (!/\.exe$/i.test(executableName) || blocked.test(target) || blockedExecutables.test(executableName) ||
          /[\\](?:windowsapps|windows defender)[\\]/i.test(target)) return undefined;
      const executable = await verify(target);
      return executable && await graphical(executable) ? executable : undefined;
    } catch {
      return undefined;
    }
  }

  /** Resolve without side effects so callers can cross-check another inventory in parallel. */
  async function prepareOpen(name: string, canLaunch: () => boolean): Promise<PreparedDesktopAssistantApp> {
    if (deps.platform !== 'win32' || !normalizedName(name) || blocked.test(name)) return { status: 'not-found' };
    if (!canLaunch()) return { status: 'cancelled' };
    const wanted = normalizedName(name);
    const matches = new Map<string, { label: string; file: string }>();
    const visited = new Set<string>();
    const pending = startRoots.flatMap(root => root ? [{ root, depth: 0 }] : []);
    let count = 0;
    try {
      while (pending.length) {
        if (!canLaunch()) return { status: 'cancelled' };
        const item = pending.pop()!;
        if (visited.has(key(item.root))) continue;
        visited.add(key(item.root));
        // Never choose a supposedly unique app from a truncated inventory.
        if (visited.size > 512 || item.depth > 8) return { status: 'launch-failed' };
        if (!await verify(item.root)) continue;
        const children = await list(item.root);
        for (const entry of children) {
          if (++count > 6000) return { status: 'launch-failed' };
          if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\/:]/.test(entry.name)) continue;
          const full = path.join(item.root, entry.name);
          if (entry.isDirectory() && !blocked.test(entry.name) && !/^startup$/i.test(entry.name)) {
            pending.push({ root: full, depth: item.depth + 1 });
          } else if (entry.isFile() && /\.lnk$/i.test(entry.name)) {
            const label = entry.name.slice(0, -4);
            if (normalizedName(label) !== wanted) continue;
            const file = await candidate(wanted!, full);
            if (file) matches.set(key(file), { label, file });
            if (matches.size > 1) return { status: 'ambiguous' };
          }
        }
      }
      const result = matches.values().next().value;
      if (!result) return { status: 'not-found' };
      let available = true;
      return { status: 'ready', label: result.label, async launch() {
        if (!available || !canLaunch()) return { status: 'cancelled' };
        available = false;
        try {
          // Re-check independently of the inventory walk, and cancel after async validation.
          const executable = await verify(result.file);
          if (!executable || !await graphical(executable)) return { status: 'not-found' };
          if (!canLaunch()) return { status: 'cancelled' };
          await launch(executable);
          return { status: 'opened', label: result.label };
        } catch {
          return { status: 'launch-failed' };
        }
      } };
    } catch {
      return { status: 'launch-failed' };
    }
  }

  /**
   * Read-only, bounded inventory. A complete result is required before a caller may
   * treat a registered packaged app as unique across both Windows app sources.
   */
  async function eligibleLabels(isCurrent: () => boolean, eligible: (label: string) => boolean = () => true) {
    const matches = new Map<string, string>();
    const summary = (complete: boolean) => ({ labels: [...matches.values()], complete });
    const pending = startRoots.flatMap(root => root ? [{ root, depth: 0 }] : []);
    const visited = new Set<string>();
    const deadline = performance.now() + 3_500;
    let count = 0;
    if (deps.platform !== 'win32') return summary(true);
    try {
      while (pending.length) {
        if (!isCurrent() || performance.now() >= deadline || visited.size >= 512) return summary(false);
        const item = pending.pop()!;
        if (visited.has(key(item.root))) continue;
        if (item.depth > 8) return summary(false);
        visited.add(key(item.root));
        if (!await verify(item.root)) continue;
        for (const entry of await list(item.root)) {
          if (!isCurrent() || performance.now() >= deadline || ++count > 6000) return summary(false);
          if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\/:]/.test(entry.name)) continue;
          const full = path.join(item.root, entry.name);
          if (entry.isDirectory() && !blocked.test(entry.name) && !/^startup$/i.test(entry.name)) {
            pending.push({ root: full, depth: item.depth + 1 });
          } else if (entry.isFile() && /\.lnk$/i.test(entry.name)) {
            const label = entry.name.slice(0, -4);
            const normalized = normalizedName(label);
            if (!normalized || blocked.test(normalized) || !eligible(label)) continue;
            const file = await candidate(normalized, full);
            if (file) matches.set(normalized + '\0' + key(file), label);
            if (matches.size >= 180) return summary(false);
          }
        }
      }
      return summary(true);
    } catch {
      return summary(false);
    }
  }

  async function open(name: string, canLaunch: () => boolean): Promise<DesktopAssistantAppResult> {
    const prepared = await prepareOpen(name, canLaunch);
    return prepared.status === 'ready' ? prepared.launch() : prepared;
  }
  return { open, prepareOpen, eligibleLabels };
}
