import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { runsWithoutApproval } from './desktopAssistantCommandSafety';

/** Longest command the approval card shows and the assistant will run. */
export const DESKTOP_ASSISTANT_COMMAND_MAX = 2_000;
/** Under the assistant's 45-second work limit, so a slow command reports its own timeout. */
export const DESKTOP_ASSISTANT_COMMAND_MS = 40_000;
const OUTPUT_MAX = 16_384;

/** A command the model proposed, as the user will read it on the approval card. */
export function desktopAssistantCommand(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const command = value.replace(/\r\n?/g, '\n').trim();
  if (!command || command.length > DESKTOP_ASSISTANT_COMMAND_MAX) return undefined;
  // Hidden characters could make the card show something other than what runs.
  if (/[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f]/u.test(command)) return undefined;
  return command;
}

export type DesktopAssistantCommandResult = { output: string; exitCode: number | null; timedOut: boolean; truncated: boolean };

export type DesktopAssistantShellDeps = {
  powerShell?: () => string | undefined;
  spawnProcess?: (exe: string, args: string[], options: Parameters<typeof spawn>[2]) => ChildProcess;
  killTree?: (pid: number) => void;
  timeoutMs?: number;
  /**
   * An "Approve for me" run: re-checked as one it may run on its own, loading modules only from folders
   * that need administrator rights to change (PowerShell's own and Program Files, where Windows keeps
   * PackageManagement's Get-Package), never from the user's Documents.
   */
  vettedOnly?: true;
};

function killProcessTree(pid: number) {
  // A command can start children (ping, a GUI app); end all of them, not just PowerShell.
  spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
}

/**
 * Run one approved PowerShell command as the signed-in user: no profile, no prompts, no elevation,
 * from the home folder. Output (stdout and stderr together) is captured as text and capped.
 */
export function runDesktopAssistantCommand(command: string, signal: AbortSignal, deps: DesktopAssistantShellDeps = {}): Promise<DesktopAssistantCommandResult> {
  const exe = (deps.powerShell ?? desktopAssistantPowerShell)();
  const checked = desktopAssistantCommand(command);
  if (!exe || !checked || (deps.vettedOnly && !runsWithoutApproval(checked, 'safe'))) {
    return Promise.reject(new Error('Unavailable'));
  }
  // Windows PowerShell may add default search paths during startup. Reset its
  // module path inside automatic scripts too, before a command can autoload.
  // The script asks Windows for Program Files instead of reading the environment.
  const moduleScope = deps.vettedOnly
    ? "$env:PSModulePath = $PSHOME + '\\Modules;' + [Environment]::GetFolderPath('ProgramFiles') + '\\WindowsPowerShell\\Modules'; " : '';
  const vettedEnv = deps.vettedOnly ? {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH')),
    PSModulePath: [path.win32.join(path.win32.dirname(exe), 'Modules'),
      path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsPowerShell', 'Modules')].join(';'),
  } : undefined;
  // Errors become text instead of ending the script, and native output is read as UTF-8.
  const script = moduleScope + '$ProgressPreference = "SilentlyContinue"; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
    '& {\n' + checked + '\n} 2>&1 | Out-String -Width 160; exit $LASTEXITCODE';
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const start = deps.spawnProcess ?? spawn;
  const kill = deps.killTree ?? killProcessTree;
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('Cancelled')); return; }
    const child = start(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      cwd: os.homedir() || path.dirname(exe), shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      ...(vettedEnv ? { env: vettedEnv } : {}),
    });
    let output = '';
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const collect = (chunk: Buffer) => {
      if (output.length >= OUTPUT_MAX) { truncated = true; return; }
      output += chunk.toString('utf8');
      if (output.length > OUTPUT_MAX) { output = output.slice(0, OUTPUT_MAX); truncated = true; }
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    const stop = () => { if (child.pid) kill(child.pid); else child.kill(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, deps.timeoutMs ?? DESKTOP_ASSISTANT_COMMAND_MS);
    const abort = () => stop();
    signal.addEventListener('abort', abort, { once: true });
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (signal.aborted && !timedOut) { reject(new Error('Cancelled')); return; }
      // eslint-disable-next-line no-control-regex
      const clean = output.replace(/\r\n?/g, '\n').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[ \t]+\n/g, '\n').trim();
      resolve({ output: clean, exitCode, timedOut, truncated });
    };
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    child.on('close', code => finish(code));
  });
}

/** What the answer card says after a command ran. */
export function describeDesktopAssistantCommandResult(result: DesktopAssistantCommandResult, limit = 1_400): string {
  const head = result.timedOut
    ? 'The command was stopped after 40 seconds.'
    : result.exitCode && result.exitCode !== 0 ? `The command failed (exit code ${result.exitCode}).` : '';
  let body = result.output;
  let cut = result.truncated;
  if (body.length > limit) { body = body.slice(0, limit).trimEnd(); cut = true; }
  if (!body) return head || 'Done. The command printed nothing.';
  return [head, body + (cut ? '\n…' : '')].filter(Boolean).join('\n\n');
}
