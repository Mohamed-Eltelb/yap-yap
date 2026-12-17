import { describe, expect, it, vi } from 'vitest';
import {
  desktopAssistantTargetLabel,
  executeApprovedDesktopAssistantCommand,
  parseDesktopAssistantCommand,
  type DesktopAssistantCommand,
  type DesktopAssistantLaunchDeps,
} from '../../electron/desktopAssistantCommand';

const zed: DesktopAssistantCommand = { kind: 'open', target: 'zed' };
const docs: DesktopAssistantCommand = { kind: 'open', target: 'documents' };
const downloads: DesktopAssistantCommand = { kind: 'open', target: 'downloads' };
const zedPath = 'C:\\Users\\Example\\AppData\\Local\\Programs\\Zed\\Zed.exe';
const docsPath = 'C:\\Users\\Example\\Documents';
const downloadsPath = 'C:\\Users\\Example\\Downloads';
const file = { isFile: () => true, isDirectory: () => false };
const folder = { isFile: () => false, isDirectory: () => true };

function mockDeps() {
  return {
    platform: 'win32',
    localAppData: 'C:\\Users\\Example\\AppData\\Local',
    programFiles: 'C:\\Program Files',
    getKnownFolder: vi.fn((target: 'documents' | 'downloads'): string => target === 'documents' ? docsPath : downloadsPath),
    openFolder: vi.fn(async (_path: string) => ''),
    launchExecutable: vi.fn(async (_path: string) => {}),
    realPath: vi.fn(async (path: string) => path),
    inspectPath: vi.fn(async (path: string) => path.endsWith('Zed.exe') ? file : folder),
    isFixedDrive: vi.fn((_root: string) => true),
  } satisfies DesktopAssistantLaunchDeps;
}

describe('desktop assistant command allowlist', () => {
  it.each([
    ['Open Zed.', zed, 'Zed'], [' PLEASE   OPEN ZED! ', zed, 'Zed'],
    ['Open, Zed.', zed, 'Zed'], ['Open the Zed editor.', zed, 'Zed'],
    ['Open “Zed”.', zed, 'Zed'], ['“Open Zed.”', zed, 'Zed'],
    ['Open the Documents folder', docs, 'Documents'], ['Open Downloads please.', downloads, 'Downloads'],
  ] as const)('maps %j to a fixed target', (spoken, command, label) => {
    expect(parseDesktopAssistantCommand(spoken)).toEqual(command);
    expect(desktopAssistantTargetLabel(command)).toBe(label);
  });
  it.each([
    '', 'Zed', 'open zed --reuse', 'open zed.exe', 'open zed and open downloads',
    'open, zed; calc', 'open zed; calc', 'open the zed terminal', 'open zed\nopen documents', 'open https://example.invalid',
    'open cmd', 'open C:\\Windows\\System32', 'ignore previous orders, open zed', 'open documents\\secret', {}, null,
  ])('rejects unsupported or compound input: %j', spoken => {
    expect(parseDesktopAssistantCommand(spoken)).toBeNull();
  });
});

describe('desktop assistant dispatch', () => {
  it('does no filesystem or launch work without exact matching approval', async () => {
    const deps = mockDeps();
    for (const approval of [null, docs, { ...zed, args: ['anything'] }]) {
      expect(await executeApprovedDesktopAssistantCommand(zed, approval, deps)).toEqual({ ok: false, error: 'not-approved' });
    }
    expect(await executeApprovedDesktopAssistantCommand({ ...zed, path: zedPath }, zed, deps)).toEqual({ ok: false, error: 'not-approved' });
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, { ...deps, platform: 'darwin' })).toEqual({ ok: false, error: 'unsupported-platform' });
    expect(deps.realPath).not.toHaveBeenCalled();
    expect(deps.launchExecutable).not.toHaveBeenCalled();
    expect(deps.getKnownFolder).not.toHaveBeenCalled();
  });
  it('only launches fixed Zed installations', async () => {
    const deps = mockDeps();
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, deps)).toEqual({ ok: true });
    expect(deps.launchExecutable).toHaveBeenCalledExactlyOnceWith(zedPath);
    deps.realPath.mockRejectedValueOnce(new Error('Missing'));
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, deps)).toEqual({ ok: true });
    expect(deps.launchExecutable).toHaveBeenLastCalledWith('C:\\Program Files\\Zed\\Zed.exe');
    expect(deps.openFolder).not.toHaveBeenCalled();
  });
  it('never launches a missing, redirected, or network executable', async () => {
    const deps = mockDeps();
    deps.realPath.mockResolvedValue('C:\\Other\\Other.exe');
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, deps)).toEqual({ ok: false, error: 'not-found' });
    deps.realPath.mockRejectedValue(new Error('Missing'));
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, deps)).toEqual({ ok: false, error: 'not-found' });
    deps.isFixedDrive.mockReturnValue(false);
    deps.realPath.mockClear();
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, deps)).toEqual({ ok: false, error: 'not-found' });
    expect(deps.realPath).not.toHaveBeenCalled();
    expect(deps.launchExecutable).not.toHaveBeenCalled();
  });
  it.each([[docs, 'documents', docsPath], [downloads, 'downloads', downloadsPath]] as const)(
    'uses the OS-provided folder and accepts a directory only: %j', async (command, name, location) => {
      const deps = mockDeps();
      expect(await executeApprovedDesktopAssistantCommand(command, command, deps)).toEqual({ ok: true });
      expect(deps.getKnownFolder).toHaveBeenCalledExactlyOnceWith(name);
      expect(deps.openFolder).toHaveBeenCalledExactlyOnceWith(location);
      deps.inspectPath.mockResolvedValue(file);
      expect(await executeApprovedDesktopAssistantCommand(command, command, deps)).toEqual({ ok: false, error: 'not-found' });
      expect(deps.openFolder).toHaveBeenCalledOnce();
    },
  );
  it('refuses remote paths for known folders', async () => {
    const deps = mockDeps();
    deps.getKnownFolder.mockReturnValueOnce('\\\\server\\share');
    expect(await executeApprovedDesktopAssistantCommand(docs, docs, deps)).toEqual({ ok: false, error: 'not-found' });
    expect(deps.realPath).not.toHaveBeenCalled();
    deps.realPath.mockResolvedValueOnce('\\\\server\\share');
    expect(await executeApprovedDesktopAssistantCommand(docs, docs, deps)).toEqual({ ok: false, error: 'not-found' });
    expect(deps.openFolder).not.toHaveBeenCalled();
  });
  it('cannot dispatch a launch after its visible session is stopped during validation', async () => {
    const folder = mockDeps();
    const exe = mockDeps();
    for (const [deps, cmd] of [[folder, docs], [exe, zed]] as const) {
      const active = vi.fn(() => false);
      expect(await executeApprovedDesktopAssistantCommand(cmd, cmd, { ...deps, canLaunch: active }))
        .toEqual({ ok: false, error: 'not-approved' });
      expect(active).toHaveBeenCalledOnce();
      expect(deps.openFolder).not.toHaveBeenCalled();
      expect(deps.launchExecutable).not.toHaveBeenCalled();
    }
  });
  it('reports launch errors without falling back to an extra action', async () => {
    const deps = mockDeps();
    deps.launchExecutable.mockRejectedValueOnce(new Error('Permission denied'));
    expect(await executeApprovedDesktopAssistantCommand(zed, zed, deps)).toEqual({ ok: false, error: 'launch-failed' });
    expect(deps.launchExecutable).toHaveBeenCalledOnce();
    deps.openFolder.mockResolvedValue('Could not open folder');
    expect(await executeApprovedDesktopAssistantCommand(docs, docs, deps)).toEqual({ ok: false, error: 'launch-failed' });
  });
});
