import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

type Run = (command: string, args: string[], options: { stdio: 'inherit' }) => { status: number | null; error?: Error };
const { buildForHost } = createRequire(import.meta.url)('../../native/macos/build-for-host.cjs') as {
  buildForHost: (platform: NodeJS.Platform, arch: NodeJS.Architecture, run: Run) => number;
};

describe('macOS native build for desktop scripts', () => {
  it.each(['win32', 'linux'] as const)('does not run shell or clang on %s', platform => {
    const run = vi.fn<Run>();
    expect(buildForHost(platform, 'x64', run)).toBe(0);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the helper script on an arm64 Mac and propagates build errors', () => {
    const run = vi.fn<Run>().mockReturnValue({ status: 0 });
    expect(buildForHost('darwin', 'arm64', run)).toBe(0);
    const [command, [script], options] = run.mock.calls[0];
    expect(command).toBe('sh');
    expect(path.normalize(script)).toContain(path.join('native', 'macos', 'build.sh'));
    expect(options).toEqual({ stdio: 'inherit' });
    expect(buildForHost('darwin', 'arm64', run.mockReturnValue({ status: 7 }))).toBe(7);
    expect(buildForHost('darwin', 'arm64', run.mockReturnValue({ status: null }))).toBe(1);
    expect(() => buildForHost('darwin', 'arm64', run.mockReturnValue({ status: null, error: new Error('spawn failed') })))
      .toThrow('spawn failed');
  });

  it('fails early on a non-arm64 Mac Node process rather than making a mismatched installer', () => {
    const run = vi.fn<Run>();
    expect(() => buildForHost('darwin', 'x64', run)).toThrow('arm64 Node.js');
    expect(run).not.toHaveBeenCalled();
  });
});
