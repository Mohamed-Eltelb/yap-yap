import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { runDesktopAssistantCommand } from '../../electron/desktopAssistantShell';

const exe = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
afterEach(() => vi.unstubAllEnvs());

function spawnFixture() {
  const child = new EventEmitter();
  const spawnProcess = vi.fn(() => child as unknown as ChildProcess);
  return { child, spawnProcess, dependencies: { powerShell: () => exe, spawnProcess } };
}

it('keeps an Approve-for-me check in system PowerShell with no profile or user module paths', async () => {
  vi.stubEnv('PSModulePath', 'C:\\Fixture\\UserModules');
  vi.stubEnv('ProgramFiles', 'C:\\Program Files');
  const { child, dependencies, spawnProcess } = spawnFixture();
  const result = runDesktopAssistantCommand('Get-Date', new AbortController().signal, { ...dependencies, vettedOnly: true });
  expect(spawnProcess).toHaveBeenCalledTimes(1);
  const [binary, args, options] = spawnProcess.mock.calls[0] as unknown as [string, string[], { env?: NodeJS.ProcessEnv; shell: boolean }];
  expect(binary).toBe(exe);
  expect(options.shell).toBe(false);
  expect(args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive']));
  expect(Object.entries(options.env ?? {}).filter(([name]) => name.toUpperCase() === 'PSMODULEPATH')).toEqual([
    ['PSModulePath', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules;C:\\Program Files\\WindowsPowerShell\\Modules'],
  ]);
  const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  expect(script).toMatch(/^\$env:PSModulePath = \$PSHOME /);
  expect(script).toContain("[Environment]::GetFolderPath('ProgramFiles') + '\\WindowsPowerShell\\Modules'");
  expect(script).not.toContain('Documents');
  expect(script).toContain('Get-Date');
  child.emit('close', 0);
  await expect(result).resolves.toMatchObject({ exitCode: 0 });
});

it.each(['Remove-Item C:/temp/x.txt', 'Get-Content C:/Users/me/notes.txt'])('refuses "%s" if it is routed to an Approve-for-me run', async command => {
  const { dependencies, spawnProcess } = spawnFixture();
  await expect(runDesktopAssistantCommand(command, new AbortController().signal, { ...dependencies, vettedOnly: true }))
    .rejects.toThrow('Unavailable');
  expect(spawnProcess).not.toHaveBeenCalled();
});

it('does not change the environment or script of a manually approved command', async () => {
  const { child, dependencies, spawnProcess } = spawnFixture();
  const result = runDesktopAssistantCommand('Get-Date', new AbortController().signal, dependencies);
  const [, args, options] = spawnProcess.mock.calls[0] as unknown as [string, string[], { env?: NodeJS.ProcessEnv }];
  expect(options.env).toBeUndefined();
  const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  expect(script).not.toContain('PSModulePath');
  child.emit('close', 0);
  await expect(result).resolves.toMatchObject({ exitCode: 0 });
});
