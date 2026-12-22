import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  describeDesktopAssistantCommandResult, desktopAssistantCommand, runDesktopAssistantCommand,
} from '../../electron/desktopAssistantShell';
import { desktopAssistantRunProposal, desktopAssistantTaskMarker, isDesktopAssistantActionOutput } from '../../electron/desktopAssistantActions';

function fakeChild() {
  const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  return child;
}
function harness() {
  const child = fakeChild();
  const spawnProcess = vi.fn((..._args: unknown[]) => child as never);
  const killTree = vi.fn();
  return { child, spawnProcess, killTree, deps: { powerShell: () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', spawnProcess, killTree } };
}

it('reads only a run marker that ends the reply, and only commands a person can read on the card', () => {
  expect(desktopAssistantRunProposal('[[YAP_RUN:Get-PSDrive C]]')).toBe('Get-PSDrive C');
  // Command Prompt pipe escapes break PowerShell; they are removed, but never inside quotes.
  expect(desktopAssistantRunProposal("[[YAP_RUN:Get-Process ^| Where-Object { $_.Name -eq 'a^|b' } ^| Select-Object Name]]"))
    .toBe("Get-Process | Where-Object { $_.Name -eq 'a^|b' } | Select-Object Name");
  // One PowerShell inside another, as for Command Prompt: the \" would break it.
  expect(desktopAssistantRunProposal(String.raw`[[YAP_RUN:PowerShell -Command "Get-ChildItem \"$env:USERPROFILE\Downloads\" -File | Measure-Object"]]`))
    .toBe(String.raw`Get-ChildItem "$env:USERPROFILE\Downloads" -File | Measure-Object`);
  expect(desktopAssistantRunProposal("[[YAP_RUN:powershell.exe -NoProfile -Command 'Get-Item ''a b''']]")).toBe("Get-Item 'a b'");
  for (const kept of ['powershell -Command "a"; Remove-Item "b"', 'powershell -EncodedCommand "abc"', 'powershell -File "a.ps1"']) expect(desktopAssistantRunProposal(`[[YAP_RUN:${kept}]]`)).toBe(kept);
  expect(desktopAssistantRunProposal('Sure: [[YAP_RUN:whoami]] then more')).toBeUndefined();
  expect(desktopAssistantRunProposal('[[YAP_RUN:]]')).toBeUndefined();
  // The panel renders Markdown, so models sometimes quote the command or fence the marker.
  expect(desktopAssistantRunProposal('Checking the network. [[YAP_RUN:`Get-NetIPAddress -AddressFamily IPv4`]]')).toBe('Get-NetIPAddress -AddressFamily IPv4');
  expect(desktopAssistantRunProposal('Checking.\n```powershell\n[[YAP_RUN:Get-PSDrive C]]\n```')).toBe('Get-PSDrive C');
  // A backtick that is part of the command stays.
  expect(desktopAssistantRunProposal('[[YAP_RUN:Write-Output "a`tb"]]')).toBe('Write-Output "a`tb"');
  expect(desktopAssistantCommand('ipconfig /all')).toBe('ipconfig /all');
  expect(desktopAssistantCommand('Get-Date\r\nGet-Location')).toBe('Get-Date\nGet-Location');
  expect(desktopAssistantCommand('del\u202e txt.exe')).toBeUndefined();
  expect(desktopAssistantCommand('echo \u0007')).toBeUndefined();
  expect(desktopAssistantCommand('x'.repeat(2001))).toBeUndefined();
});

it('runs the exact command in PowerShell without a profile or prompts, and reports its output', async () => {
  const { child, spawnProcess, deps } = harness();
  const running = runDesktopAssistantCommand('ipconfig', new AbortController().signal, deps);
  const [, args, options] = spawnProcess.mock.calls[0] as [string, string[], { shell: boolean; windowsHide: boolean }];
  expect(args.slice(0, 4)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  expect(Buffer.from(args[4], 'base64').toString('utf16le')).toContain('& {\nipconfig\n}');
  expect(options).toMatchObject({ shell: false, windowsHide: true });
  child.stdout.write('IPv4 Address. . . : 192.168.1.20   \n');
  child.stderr.write('a warning\n');
  child.emit('close', 0);
  expect(await running).toEqual({ output: 'IPv4 Address. . . : 192.168.1.20\na warning', exitCode: 0, timedOut: false, truncated: false });
});

it('ends the whole process tree when the command runs too long', async () => {
  vi.useFakeTimers();
  const { child, killTree, deps } = harness();
  const running = runDesktopAssistantCommand('ping -t example.com', new AbortController().signal, { ...deps, timeoutMs: 1000 });
  await vi.advanceTimersByTimeAsync(999);
  expect(killTree).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(killTree).toHaveBeenCalledExactlyOnceWith(4242);
  child.emit('close', 1);
  expect(await running).toMatchObject({ timedOut: true });
  vi.useRealTimers();
});

it('stops the command when the assistant is stopped', async () => {
  const { child, killTree, deps } = harness();
  const abort = new AbortController();
  const running = runDesktopAssistantCommand('Start-Sleep 30', abort.signal, deps);
  abort.abort();
  expect(killTree).toHaveBeenCalledExactlyOnceWith(4242);
  child.emit('close', 1);
  await expect(running).rejects.toThrow('Cancelled');
});

it('says what happened in plain words', () => {
  expect(describeDesktopAssistantCommandResult({ output: '', exitCode: 0, timedOut: false, truncated: false })).toBe('Done. The command printed nothing.');
  expect(describeDesktopAssistantCommandResult({ output: 'nope', exitCode: 2, timedOut: false, truncated: false })).toBe('The command failed (exit code 2).\n\nnope');
  expect(describeDesktopAssistantCommandResult({ output: 'abcdef', exitCode: 0, timedOut: false, truncated: false }, 3)).toBe('abc\n…');
});

describe.skipIf(process.platform !== 'win32')('on Windows', () => {
  it('really runs a command and returns its text', async () => {
    const result = await runDesktopAssistantCommand('Write-Output "yap-yap-ok"; 40 + 2', new AbortController().signal);
    expect(result.output).toBe('yap-yap-ok\n42');
    expect(result.exitCode).toBe(0);
  }, 20000);

  it('really stops a command that runs past the limit', async () => {
    const started = Date.now();
    const result = await runDesktopAssistantCommand('Start-Sleep -Seconds 20', new AbortController().signal, { timeoutMs: 1500 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20000);
});

it('accepts a command the model leads in with a sentence, but only as the reply\u2019s one marker at the end', async () => {
  const { desktopAssistantRunProposal } = await import('../../electron/desktopAssistantActions');
  expect(desktopAssistantRunProposal('Let me check.\n\n[[YAP_RUN:Get-Process firefox]]')).toBe('Get-Process firefox');
  expect(desktopAssistantRunProposal('[[YAP_RUN:whoami]]')).toBe('whoami');
  expect(desktopAssistantRunProposal('[[YAP_RUN:whoami]] and more')).toBeUndefined();
  expect(desktopAssistantRunProposal('[[YAP_HIGHLIGHT:Reload]] [[YAP_RUN:whoami]]')).toBeUndefined();
  expect(desktopAssistantRunProposal('No command here.')).toBeUndefined();
});

it('reads task markers only when they stand alone', () => {
  expect(desktopAssistantTaskMarker('[[YAP_TASK]]')).toBe('task');
  expect(desktopAssistantTaskMarker('  [[YAP_TASK]]\n')).toBe('task');
  expect(desktopAssistantTaskMarker('[[YAP_TASK_OFFER]]')).toBe('offer');
  for (const text of ['Sure. [[YAP_TASK]]', '[[YAP_TASK]] now', '[[YAP_TASK:delete mail]]', '[[YAP_TASK_OFFER]]\n[[YAP_TASK]]', '[[yap_task]]', '']) {
    expect(desktopAssistantTaskMarker(text)).toBeUndefined();
  }
  // While a reply streams, a marker or the start of one stays hidden from the panel.
  for (const text of ['[[YAP_TASK]]', '[[YAP_TASK_OFFER]]', '[[YAP_TA', '[[YAP_TASK_OF', '[[YAP_TASK:delete mail]]']) {
    expect(isDesktopAssistantActionOutput(text)).toBe(true);
  }
  expect(isDesktopAssistantActionOutput('Sure. [[YAP_TASK]]')).toBe(false);
  // An ordinary reply that happens to start with brackets is an answer, and is shown.
  expect(isDesktopAssistantActionOutput('[[1]] is a footnote')).toBe(false);
  expect(desktopAssistantTaskMarker('[[1]] is a footnote')).toBeUndefined();
});
