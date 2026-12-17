import * as os from 'node:os';
import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantSettingsPage, isDesktopAssistantDiagnostic, isDesktopAssistantSettings, type DesktopAssistantDiagnostic, type DesktopAssistantSettingsUri } from './desktopAssistantActions';

export { describeDesktopAssistantDiagnostic, type DesktopAssistantDiagnostic } from './desktopAssistantActions';
type DiagnosticResult = { ok: boolean; message: string };
type StillApproved = () => boolean;

const systemCommands = {
  'current-user': { file: 'whoami.exe', args: [] },
  'power-plan': { file: 'powercfg.exe', args: ['/getactivescheme'] },
};
type SystemCommand = keyof typeof systemCommands;
const versionPhrases = new Set([
  'windows version',
  'check windows version',
  'check my windows version',
  'show windows version',
  'show my windows version',
  'what is my windows version',
  'what version of windows am i running',
  'what version of windows do i have',
]);
const diskPhrases = new Set([
  'check system drive space',
  'check free space on the system drive',
  'show free space on the system drive',
  'how much free space is on the system drive',
  'how much free space do i have',
  'how much disk space do i have',
  'check drive space',
]);

export function parseDesktopAssistantDiagnostic(transcript: string): DesktopAssistantDiagnostic | null {
  if (transcript.length > 100 || /[\r\n]/.test(transcript)) return null;
  const normalized = transcript.normalize('NFKC').trim().toLowerCase().replace(/[ \t]+/g, ' ');
  const phrase = normalized.replace(/[.?!]$/, '').replace(/^please /, '').replace(/ please$/, '');
  if (versionPhrases.has(phrase)) return 'windows-version';
  if (diskPhrases.has(phrase)) return 'system-drive-space';
  if (/^(?:run|execute) whoami(?:\.exe)?$/.test(phrase)) return 'current-user';
  if (/^(?:run|execute) powercfg(?:\.exe)? \/getactivescheme$/.test(phrase)) return 'power-plan';
  if (/^(?:check|show(?: me)?) (?:my )?(?:memory|ram)(?: usage)?$/.test(phrase)) return 'memory';
  if (/^(?:check|show(?: me)?) (?:system |windows )?uptime$/.test(phrase)) return 'uptime';
  if (/^(?:mute|unmute)(?: (?:the |my )?(?:system |windows )?(?:audio|sound|speakers?|sound output))?$/.test(phrase)) {
    return phrase.startsWith('unmute') ? 'unmute-output' : 'mute-output';
  }
  return null;
}

export type DesktopAssistantDiagnosticDeps = {
  platform: NodeJS.Platform;
  readWindowsRelease(): string;
  fixedSystemDrive(stillApproved: StillApproved): Promise<string | null>;
  availableBytes(root: string): Promise<bigint>;
  readMemory(): { free: number; total: number };
  readUptime(): number;
  runCommand(command: SystemCommand, signal: AbortSignal): Promise<string>;
  openSettings(page: DesktopAssistantSettingsUri): Promise<void>;
  muteOutput(muted: boolean, current: StillApproved): Promise<boolean>;
};

async function fixedSystemDrive(stillApproved: StillApproved): Promise<string | null> {
  const koffi = await import('koffi');
  if (!stillApproved()) return null;
  const kernel = koffi.load('kernel32.dll');
  try {
    const readSystemWindowsDirectory = kernel.func('__stdcall', 'GetSystemWindowsDirectoryW', 'uint', ['void *', 'uint']);
    const getDriveType = kernel.func('__stdcall', 'GetDriveTypeW', 'uint', ['str16']);
    const capacity = 260;
    const buffer = Buffer.alloc(capacity * 2);
    const length: number = readSystemWindowsDirectory(buffer, capacity);
    if (!length || length >= capacity) return null;
    const directory = buffer.toString('utf16le', 0, length * 2);
    // Derive the root from Windows, not from any transcript, path setting or env var.
    const root = /^[a-z]:\\/i.exec(directory)?.[0].toUpperCase();
    if (!root || !stillApproved()) return null;
    return getDriveType(root) === 3 /* DRIVE_FIXED */ ? root : null;
  } finally {
    kernel.unload();
  }
}

async function runSystemCommand(id: SystemCommand, signal: AbortSignal): Promise<string> {
  const koffi = await import('koffi');
  signal.throwIfAborted();
  const kernel = koffi.load('kernel32.dll');
  try {
    const getSystemDirectory = kernel.func('__stdcall', 'GetSystemDirectoryW', 'uint', ['void *', 'uint']);
    const getDriveType = kernel.func('__stdcall', 'GetDriveTypeW', 'uint', ['str16']);
    const capacity = 260;
    const buffer = Buffer.alloc(capacity * 2);
    const length: number = getSystemDirectory(buffer, capacity);
    if (!length || length >= capacity) throw new Error('Cannot find Windows system directory');
    const directory = buffer.toString('utf16le', 0, length * 2);
    const root = /^[a-z]:\\/i.exec(directory)?.[0];
    if (!root || getDriveType(root) !== 3) throw new Error('Windows system directory is not on a fixed drive');
    const { file, args } = systemCommands[id];
    const { stdout } = await promisify(execFile)(path.win32.join(directory, file), args, {
      cwd: directory, shell: false, windowsHide: true, timeout: 5_000, maxBuffer: 8192, signal, encoding: 'buffer',
    });
    if (!stdout.length) return '';
    // Windows console utilities can emit text in the local OEM code page.
    const decode = kernel.func('__stdcall', 'MultiByteToWideChar', 'int', ['uint', 'ulong', 'void *', 'int', 'void *', 'int']);
    const decoded = Buffer.alloc(stdout.length * 2);
    const units: number = decode(1 /* CP_OEMCP */, 0, stdout, stdout.length, decoded, stdout.length);
    return units > 0 ? decoded.toString('utf16le', 0, units * 2) : stdout.toString('utf8');
  } finally {
    kernel.unload();
  }
}

const defaultDeps = {
  platform: process.platform,
  readWindowsRelease: os.release,
  fixedSystemDrive,
  async availableBytes(root: string) {
    const { bsize, bavail } = await statfs(root, { bigint: true });
    if (bsize <= 0n || bavail < 0n) throw new Error('Invalid Windows filesystem statistics');
    return bsize * bavail;
  },
  readMemory: () => ({ free: os.freemem(), total: os.totalmem() }),
  readUptime: os.uptime,
  runCommand: runSystemCommand,
};

function formatGiB(bytes: bigint): string {
  const gib = 1024n ** 3n;
  const tenths = (bytes * 10n + gib / 2n) / gib;
  return tenths % 10n === 0n ? String(tenths / 10n) : [tenths / 10n, tenths % 10n].join('.');
}

export async function runDesktopAssistantDiagnostic(
  id: DesktopAssistantDiagnostic,
  stillApproved: StillApproved,
  overrides: Partial<DesktopAssistantDiagnosticDeps> = {},
  signal = new AbortController().signal,
): Promise<DiagnosticResult> {
  const deps = { ...defaultDeps, ...overrides };
  const expired = { ok: false, message: 'Command approval expired.' };
  const current = () => !signal.aborted && stillApproved();
  if (!isDesktopAssistantDiagnostic(id)) return { ok: false, message: 'That command is not supported.' };
  if (!current()) return expired;
  if (deps.platform !== 'win32') return { ok: false, message: 'This command is only available on Windows.' };
  try {
    if (id === 'mute-output' || id === 'unmute-output') {
      const muted = id === 'mute-output';
      const changed = await deps.muteOutput?.(muted, current);
      if (!current()) return expired;
      return changed
        ? { ok: true, message: muted ? 'Windows sound is muted.' : 'Windows sound is unmuted.' }
        : { ok: false, message: 'Couldn’t change the Windows sound output. Try again when dictation is idle.' };
    }
    if (id === 'windows-version') {
      const release = deps.readWindowsRelease();
      const parsed = /^(\d{1,3}\.\d{1,3}\.(\d{1,8}))$/.exec(release);
      if (!parsed) return { ok: false, message: 'Could not read the Windows version.' };
      return { ok: true, message: 'Windows build ' + parsed[2] + ' (kernel ' + parsed[1] + ').' };
    }
    if (id === 'memory') {
      const { free, total } = deps.readMemory();
      return { ok: true, message: formatGiB(BigInt(free)) + ' GiB available of ' + formatGiB(BigInt(total)) + ' GiB of memory.' };
    }
    if (id === 'uptime') {
      const minutes = Math.floor(deps.readUptime() / 60);
      const days = Math.floor(minutes / 1440);
      const hours = Math.floor(minutes / 60) % 24;
      const time = [days && days + 'd', hours && hours + 'h', minutes % 60 + 'm'].filter(Boolean).join(' ');
      return { ok: true, message: 'Windows has been running for ' + time + '.' };
    }
    if (id === 'current-user' || id === 'power-plan') {
      const output = (await deps.runCommand(id, signal)).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
      if (!current()) return expired;
      return output ? { ok: true, message: output } : { ok: false, message: 'Windows returned no output.' };
    }
    if (isDesktopAssistantSettings(id)) {
      if (!deps.openSettings) return { ok: false, message: 'Windows settings are unavailable.' };
      const page = desktopAssistantSettingsPage(id);
      await deps.openSettings(page.command);
      if (!current()) return expired;
      return { ok: true, message: 'Asked Windows to open ' + page.label + '.' };
    }
    const root = await deps.fixedSystemDrive(current);
    if (!current()) return expired;
    if (!root || !/^[A-Z]:\\$/.test(root)) return { ok: false, message: 'Could not identify the local Windows system drive.' };
    const bytes = await deps.availableBytes(root);
    if (!current()) return expired;
    if (bytes < 0n) throw new Error('Invalid free-space result');
    return { ok: true, message: formatGiB(bytes) + ' GiB available on the Windows system drive (' + root.slice(0, 2) + ').' };
  } catch {
    if (!current()) return expired;
    const message = id === 'windows-version' ? 'Could not read the Windows version.'
      : id === 'system-drive-space' ? 'Could not read free space on the Windows system drive.'
        : 'Windows couldn’t complete that command.';
    return { ok: false, message };
  }
}
