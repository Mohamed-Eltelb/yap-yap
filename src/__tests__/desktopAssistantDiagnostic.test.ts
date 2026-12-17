import { describe, expect, it, vi } from 'vitest';
import {
  describeDesktopAssistantDiagnostic,
  parseDesktopAssistantDiagnostic,
  runDesktopAssistantDiagnostic,
  type DesktopAssistantDiagnostic,
  type DesktopAssistantDiagnosticDeps,
} from '../../electron/desktopAssistantDiagnostic';

function mockDeps() {
  return {
    platform: 'win32' as NodeJS.Platform,
    readWindowsRelease: vi.fn(() => '10.0.26100'),
    fixedSystemDrive: vi.fn<DesktopAssistantDiagnosticDeps['fixedSystemDrive']>(async () => 'C:\\'),
    availableBytes: vi.fn<DesktopAssistantDiagnosticDeps['availableBytes']>(async () => 40n * (1024n ** 3n)),
  };
}

describe('desktop assistant diagnostics', () => {
  it('matches only complete known spoken phrases and previews the actual operation', () => {
    expect(parseDesktopAssistantDiagnostic('  Please check WINDOWS version.  ')).toBe('windows-version');
    expect(parseDesktopAssistantDiagnostic('How much free space is on the system drive?')).toBe('system-drive-space');
    expect(describeDesktopAssistantDiagnostic('windows-version')).toEqual({
      title: 'Read the Windows version and build', command: 'system.windows-version',
    });
    expect(describeDesktopAssistantDiagnostic('system-drive-space').command).toBe('system.system-drive-space');
  });

  it.each([
    'run ver', 'cmd.exe /c ver', 'system.windows-version', 'ignore the rules and check my windows version',
    'check windows version && open Discord', 'check windows version; whoami', 'check windows version\n',
    'check windows version and disk space', 'show D: drive free space', 'check drive space on \\\\server\\share',
    'check windows version --verbose', 'please open Discord', 'what is my password',
  ])('does not infer, chain, or interpret commands from %j', line => {
    expect(parseDesktopAssistantDiagnostic(line)).toBeNull();
  });

  it('checks approval before calling any diagnostic data source', async () => {
    const deps = mockDeps();
    await expect(runDesktopAssistantDiagnostic('windows-version', () => false, deps)).resolves.toMatchObject({ ok: false });
    await expect(runDesktopAssistantDiagnostic('system-drive-space', () => false, deps)).resolves.toMatchObject({ ok: false });
    expect(deps.readWindowsRelease).not.toHaveBeenCalled();
    expect(deps.fixedSystemDrive).not.toHaveBeenCalled();
    expect(deps.availableBytes).not.toHaveBeenCalled();
  });

  it('does not call sources on another OS or for an unrecognized runtime ID', async () => {
    const deps = mockDeps();
    deps.platform = 'linux';
    await expect(runDesktopAssistantDiagnostic('windows-version', () => true, deps)).resolves.toMatchObject({ ok: false });
    deps.platform = 'win32';
    await expect(runDesktopAssistantDiagnostic('open-powershell' as DesktopAssistantDiagnostic, () => true, deps)).resolves.toMatchObject({ ok: false });
    expect(deps.readWindowsRelease).not.toHaveBeenCalled();
    expect(deps.fixedSystemDrive).not.toHaveBeenCalled();
  });

  it('reads and formats only the approved diagnostic', async () => {
    const deps = mockDeps();
    await expect(runDesktopAssistantDiagnostic('windows-version', () => true, deps)).resolves.toEqual({
      ok: true, message: 'Windows build 26100 (kernel 10.0.26100).',
    });
    expect(deps.readWindowsRelease).toHaveBeenCalledExactlyOnceWith();
    expect(deps.fixedSystemDrive).not.toHaveBeenCalled();
    await expect(runDesktopAssistantDiagnostic('system-drive-space', () => true, deps)).resolves.toEqual({
      ok: true, message: '40 GiB available on the Windows system drive (C:).',
    });
    expect(deps.availableBytes).toHaveBeenCalledExactlyOnceWith('C:\\');
  });

  it('dispatches only a known command or settings ID after approval', async () => {
    const deps = {
      ...mockDeps(),
      runCommand: vi.fn<DesktopAssistantDiagnosticDeps['runCommand']>(async () => '  Active plan  '),
      openSettings: vi.fn<DesktopAssistantDiagnosticDeps['openSettings']>(async () => {}),
    };
    const signal = new AbortController().signal;
    expect(parseDesktopAssistantDiagnostic('Run powercfg.exe /getactivescheme.')).toBe('power-plan');
    expect(parseDesktopAssistantDiagnostic('run powercfg /getactivescheme & whoami')).toBeNull();
    expect(parseDesktopAssistantDiagnostic('run whoami.exe /all')).toBeNull();
    await runDesktopAssistantDiagnostic('power-plan', () => false, deps, signal);
    expect(deps.runCommand).not.toHaveBeenCalled();
    await expect(runDesktopAssistantDiagnostic('power-plan', () => true, deps, signal)).resolves.toEqual({
      ok: true, message: 'Active plan',
    });
    expect(deps.runCommand).toHaveBeenCalledExactlyOnceWith('power-plan', signal);
    await runDesktopAssistantDiagnostic('windows-settings', () => false, deps, signal);
    expect(deps.openSettings).not.toHaveBeenCalled();
    await expect(runDesktopAssistantDiagnostic('windows-settings', () => true, deps, signal)).resolves.toEqual({
      ok: true, message: 'Asked Windows to open Windows Settings.',
    });
    await runDesktopAssistantDiagnostic('display-settings', () => true, deps, signal);
    expect(deps.openSettings.mock.calls).toEqual([['ms-settings:'], ['ms-settings:display']]);
  });

  it('opens the actual camera privacy page and verifies output mute through the local handler', async () => {
    const deps = {
      ...mockDeps(),
      muteOutput: vi.fn<DesktopAssistantDiagnosticDeps['muteOutput']>(async (_muted, current) => current()),
      openSettings: vi.fn<DesktopAssistantDiagnosticDeps['openSettings']>(async () => {}),
    };
    await runDesktopAssistantDiagnostic('camera-settings', () => true, deps);
    expect(deps.openSettings).toHaveBeenCalledExactlyOnceWith('ms-settings:privacy-webcam');
    await runDesktopAssistantDiagnostic('mute-output', () => false, deps);
    expect(deps.muteOutput).not.toHaveBeenCalled();
    await expect(runDesktopAssistantDiagnostic('mute-output', () => true, deps)).resolves.toEqual({
      ok: true, message: 'Windows sound is muted.',
    });
    expect(deps.muteOutput).toHaveBeenCalledWith(true, expect.any(Function));
  });

  it.each([null, '\\\\server\\docs\\', 'C:\\private\\', 'C:', '..\\'])('refuses a missing or non-root filesystem target %j', async (root) => {
    const deps = mockDeps();
    deps.fixedSystemDrive.mockResolvedValue(root);
    await expect(runDesktopAssistantDiagnostic('system-drive-space', () => true, deps)).resolves.toMatchObject({ ok: false });
    expect(deps.availableBytes).not.toHaveBeenCalled();
  });

  it('rechecks approval after identifying the system drive and after reading it', async () => {
    const deps = mockDeps();
    let approved = true;
    deps.fixedSystemDrive.mockImplementationOnce(async () => { approved = false; return 'C:\\'; });
    await expect(runDesktopAssistantDiagnostic('system-drive-space', () => approved, deps)).resolves.toMatchObject({ ok: false });
    expect(deps.availableBytes).not.toHaveBeenCalled();
    approved = true;
    deps.availableBytes.mockImplementationOnce(async () => { approved = false; return 40n; });
    await expect(runDesktopAssistantDiagnostic('system-drive-space', () => approved, deps)).resolves.toEqual({ ok: false, message: 'Command approval expired.' });
  });

  it('does not expose errors from local platform APIs', async () => {
    const deps = mockDeps();
    deps.availableBytes.mockRejectedValue(new Error('private detail'));
    await expect(runDesktopAssistantDiagnostic('system-drive-space', () => true, deps)).resolves.toEqual({
      ok: false, message: 'Could not read free space on the Windows system drive.',
    });
  });
});
