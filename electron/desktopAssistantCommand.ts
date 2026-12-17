import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { win32 as paths } from 'node:path';

export type DesktopAssistantTarget = 'zed' | 'documents' | 'downloads';
export type DesktopAssistantCommand = { readonly kind: 'open'; readonly target: DesktopAssistantTarget };
const targetLabels: Record<DesktopAssistantTarget, string> = { zed: 'Zed', documents: 'Documents', downloads: 'Downloads' };
export function desktopAssistantTargetLabel(command: DesktopAssistantCommand): string {
  return targetLabels[command.target];
}

/** Normalize a polite lead-in only for a recognized local action verb. */
export function normalizeDesktopAssistantIntent(transcript: string): string {
  let phrase = transcript.trim().replace(/[ \t\u00a0\u202f]+/g, ' ');
  const quoted = /^["\u201c]([^"\u201d]+)["\u201d]([.!?]?)$/.exec(phrase);
  if (quoted) phrase = quoted[1] + quoted[2];
  const intent = phrase.replace(
    /^(?:(?:please[, ]+)?(?:(?:can|could|would|will) you)[, ]+)?(?:please[, ]+)?(?=(?:open|launch|find|list|show|check|run|execute)\b)/i,
    '',
  );
  if (!/^(?:open|launch|find|list|show|check|run|execute)\b/i.test(intent)) return phrase;
  return intent.replace(/ (?:for me(?:,? please)?|please)([.!?]?)$/i, '$1');
}

export function normalizeDesktopAssistantOpenSpeech(transcript: string): string {
  return normalizeDesktopAssistantIntent(transcript)
    .replace(/^(?:open|launch)[ \t]*[,:][ \t]*/i, 'open ')
    .replace(/^launch(?= )/i, 'open')
    .replace(/^open the (?:app|application|program) (?:called |named )?(.+)$/i, 'open $1')
    .replace(/^open the (.+?) (?:app|application|program)([.!?]?)$/i, 'open $1$2')
    .replace(/^(open )["\u201c]([^"\u201d]+)["\u201d]([.!?]?)$/i, '$1$2$3');
}

/** The transcript selects a command; it never supplies arguments or paths. */
export function parseDesktopAssistantCommand(transcript: unknown): DesktopAssistantCommand | null {
  if (typeof transcript !== 'string' || transcript.length > 100) return null;
  const spoken = normalizeDesktopAssistantOpenSpeech(transcript).toLowerCase();
  const action = /^(?:please )?open ((?:the )?zed(?: (?:editor|app))?|(?:the )?(?:documents|downloads)(?: folder)?)(?: please)?[.!?]?$/.exec(spoken)?.[1];
  if (!action) return null;
  const target = action.replace(/^the /, '').replace(/ (?:folder|editor|app)$/, '');
  return isTarget(target) ? { kind: 'open', target } : null;
}
function isTarget(value: unknown): value is DesktopAssistantTarget {
  return value === 'zed' || value === 'documents' || value === 'downloads';
}
function isCommand(value: unknown): value is DesktopAssistantCommand {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, 'kind') || !Object.hasOwn(value, 'target')) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.kind === 'open' && isTarget(candidate.target);
}

export interface DesktopAssistantLaunchDeps {
  platform: string;
  localAppData?: string;
  programFiles?: string;
  getKnownFolder(name: 'documents' | 'downloads'): string;
  openFolder(path: string): Promise<string>;
  /** Revalidate the visible session immediately before launching after async file checks. */
  canLaunch?(): boolean;
  // Injectable system boundaries for tests; the IPC handler supplies no overrides.
  realPath?(path: string): Promise<string>;
  inspectPath?(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean }>;
  isFixedDrive?(root: string): boolean;
  launchExecutable?(path: string): Promise<void>;
}
export type DesktopAssistantLaunchResult =
  | { ok: true }
  | { ok: false; error: 'not-approved' | 'unsupported-platform' | 'not-found' | 'launch-failed' };

function normalizeLocalPath(input: string | undefined): string | undefined {
  if (!input || !/^[a-z]:[\\/]/i.test(input) || /[:*?"<>|\x00-\x1f]/.test(input.slice(2))) return undefined;
  const normalized = paths.normalize(input);
  return normalized === paths.parse(normalized).root ? undefined : normalized;
}
type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });
let getDriveType: ((root: string) => number) | undefined;
function windowsFixedDrive(root: string): boolean {
  if (process.platform !== 'win32') return false;
  if (!getDriveType) {
    const ffi = require('koffi') as Koffi;
    const kernel = ffi.load('kernel32.dll');
    getDriveType = kernel.func('__stdcall', 'GetDriveTypeW', 'uint', ['str16']);
  }
  // DRIVE_FIXED; a drive letter can also point at a mapped network share.
  return getDriveType(root) === 3;
}
async function verifiedPath(requested: string | undefined, kind: 'executable' | 'folder', deps: DesktopAssistantLaunchDeps): Promise<string | undefined> {
  const target = normalizeLocalPath(requested);
  if (!target) return undefined;
  const isFixedDrive = deps.isFixedDrive ?? windowsFixedDrive;
  if (!isFixedDrive(paths.parse(target).root)) return undefined;
  try {
    const resolved = normalizeLocalPath(await (deps.realPath ?? realpath)(target));
    if (!resolved || !isFixedDrive(paths.parse(resolved).root)) return undefined;
    // Do not let a junction or symbolic link replace the allowlisted executable.
    if (kind === 'executable' && target.toLowerCase() !== resolved.toLowerCase()) return undefined;
    const info = await (deps.inspectPath ?? stat)(resolved);
    return (kind === 'executable' ? info.isFile() : info.isDirectory()) ? resolved : undefined;
  } catch {
    return undefined;
  }
}
async function spawnExactExecutable(executable: string): Promise<void> {
  const child = spawn(executable, [], {
    cwd: paths.dirname(executable), detached: true, shell: false, stdio: 'ignore',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
}
/** The main-process session consumes an exact, one-time permission for this target before dispatch. */
export async function executeApprovedDesktopAssistantCommand(command: unknown, approval: unknown, deps: DesktopAssistantLaunchDeps): Promise<DesktopAssistantLaunchResult> {
  if (!isCommand(command) || !isCommand(approval) || command.target !== approval.target) {
    return { ok: false, error: 'not-approved' };
  }
  if (deps.platform !== 'win32') return { ok: false, error: 'unsupported-platform' };
  try {
    if (command.target !== 'zed') {
      const directory = await verifiedPath(deps.getKnownFolder(command.target), 'folder', deps);
      if (!directory) return { ok: false, error: 'not-found' };
      if (deps.canLaunch && !deps.canLaunch()) return { ok: false, error: 'not-approved' };
      return await deps.openFolder(directory) === '' ? { ok: true } : { ok: false, error: 'launch-failed' };
    }
    const local = normalizeLocalPath(deps.localAppData);
    const programs = normalizeLocalPath(deps.programFiles);
    const candidates = [
      local ? paths.join(local, 'Programs', 'Zed', 'Zed.exe') : undefined,
      programs ? paths.join(programs, 'Zed', 'Zed.exe') : undefined,
    ];
    for (const candidate of candidates) {
      const executable = await verifiedPath(candidate, 'executable', deps);
      if (!executable) continue;
      if (deps.canLaunch && !deps.canLaunch()) return { ok: false, error: 'not-approved' };
      await (deps.launchExecutable ?? spawnExactExecutable)(executable);
      return { ok: true };
    }
    return { ok: false, error: 'not-found' };
  } catch {
    return { ok: false, error: 'launch-failed' };
  }
}
