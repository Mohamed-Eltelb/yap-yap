import * as os from 'node:os';
import { statfs } from 'node:fs/promises';

export type DesktopAssistantDiagnostic = 'windows-version' | 'system-drive-space';
type DiagnosticPreview = { title: string; command: string };
type DiagnosticResult = { ok: boolean; message: string };
type StillApproved = () => boolean;

const previews: Record<DesktopAssistantDiagnostic, DiagnosticPreview> = {
  'windows-version': { title: 'Read the Windows version and build', command: 'system.windows-version' },
  'system-drive-space': { title: 'Read free space on the Windows system drive', command: 'system.system-drive-space' },
};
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
]);

function isDiagnostic(id: unknown): id is DesktopAssistantDiagnostic {
  return id === 'windows-version' || id === 'system-drive-space';
}

export function parseDesktopAssistantDiagnostic(transcript: string): DesktopAssistantDiagnostic | null {
  if (transcript.length > 100 || /[\r\n]/.test(transcript)) return null;
  const normalized = transcript.normalize('NFKC').trim().toLowerCase().replace(/[ \t]+/g, ' ');
  if (!/^[a-z ]+[.?!]?$/.test(normalized)) return null;
  const phrase = normalized.replace(/[.?!]$/, '').replace(/^please /, '').replace(/ please$/, '');
  if (versionPhrases.has(phrase)) return 'windows-version';
  if (diskPhrases.has(phrase)) return 'system-drive-space';
  return null;
}

export function describeDesktopAssistantDiagnostic(id: DesktopAssistantDiagnostic): DiagnosticPreview {
  return { ...previews[id] };
}

export type DesktopAssistantDiagnosticDeps = {
  platform: NodeJS.Platform;
  readWindowsRelease(): string;
  fixedSystemDrive(stillApproved: StillApproved): Promise<string | null>;
  availableBytes(root: string): Promise<bigint>;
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

const defaultDeps: DesktopAssistantDiagnosticDeps = {
  platform: process.platform,
  readWindowsRelease: os.release,
  fixedSystemDrive,
  async availableBytes(root) {
    const { bsize, bavail } = await statfs(root, { bigint: true });
    if (bsize <= 0n || bavail < 0n) throw new Error('Invalid Windows filesystem statistics');
    return bsize * bavail;
  },
};

function formatGiB(bytes: bigint): string {
  const gib = 1024n ** 3n;
  const tenths = (bytes * 10n + gib / 2n) / gib;
  return tenths % 10n === 0n ? String(tenths / 10n) : [tenths / 10n, tenths % 10n].join('.');
}

export async function runDesktopAssistantDiagnostic(
  id: DesktopAssistantDiagnostic,
  stillApproved: StillApproved,
  deps: DesktopAssistantDiagnosticDeps = defaultDeps,
): Promise<DiagnosticResult> {
  const expired = { ok: false, message: 'Command approval expired.' };
  if (!isDiagnostic(id)) return { ok: false, message: 'That command is not supported.' };
  if (!stillApproved()) return expired;
  if (deps.platform !== 'win32') return { ok: false, message: 'This command is only available on Windows.' };
  try {
    if (id === 'windows-version') {
      const release = deps.readWindowsRelease();
      const parsed = /^(\d{1,3}\.\d{1,3}\.(\d{1,8}))$/.exec(release);
      if (!parsed) return { ok: false, message: 'Could not read the Windows version.' };
      return { ok: true, message: 'Windows build ' + parsed[2] + ' (kernel ' + parsed[1] + ').' };
    }
    const root = await deps.fixedSystemDrive(stillApproved);
    if (!stillApproved()) return expired;
    if (!root || !/^[A-Z]:\\$/.test(root)) return { ok: false, message: 'Could not identify the local Windows system drive.' };
    const bytes = await deps.availableBytes(root);
    if (!stillApproved()) return expired;
    if (bytes < 0n) throw new Error('Invalid free-space result');
    return { ok: true, message: formatGiB(bytes) + ' GiB available on the Windows system drive (' + root.slice(0, 2) + ').' };
  } catch {
    if (!stillApproved()) return expired;
    return { ok: false, message: id === 'windows-version' ? 'Could not read the Windows version.' : 'Could not read free space on the Windows system drive.' };
  }
}
