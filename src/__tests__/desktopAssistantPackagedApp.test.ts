import { describe, expect, it, vi } from 'vitest';
import { activateRegisteredDesktopAssistantApp } from '../../electron/desktopAssistantPackagedApp';

describe('dynamic Windows registered app activation', () => {
  const app = { label: 'ChatGPT', aumid: 'OpenAI.Codex_2p2nqsd0c76g0!App' };
  it.each([app, { label: 'Example Editor', aumid: 'Example.Editor_abcde12345678!Desktop-Editor' }])('activates a $label identity from fresh discovery', candidate => {
    const registered = vi.fn(() => true);
    const activate = vi.fn((_aumid: string, current: () => boolean) => current());
    expect(activateRegisteredDesktopAssistantApp(candidate, () => true, { platform: 'win32', registered, activate }))
      .toEqual({ status: 'opened', label: candidate.label });
    expect(registered).toHaveBeenCalledWith(candidate.aumid.split('!')[0]);
    expect(activate).toHaveBeenCalledExactlyOnceWith(candidate.aumid, expect.any(Function));
  });

  it('does not pass paths, URLs or arguments to Windows', () => {
    const activate = vi.fn();
    const registered = vi.fn();
    for (const aumid of ['ChatGPT', 'C:\\Windows\\cmd.exe', 'shell:appsfolder', app.aumid + ' --new']) {
      expect(activateRegisteredDesktopAssistantApp({ ...app, aumid }, () => true, { platform: 'win32', registered, activate }))
        .toEqual({ status: 'not-found' });
    }
    expect(registered).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it('checks registration and cancellation again before activation', () => {
    const activate = vi.fn();
    const registered = vi.fn(() => false);
    expect(activateRegisteredDesktopAssistantApp(app, () => true, { platform: 'win32', registered, activate }))
      .toEqual({ status: 'not-found' });
    registered.mockReturnValue(true);
    const active = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    expect(activateRegisteredDesktopAssistantApp(app, active, { platform: 'win32', registered, activate }))
      .toEqual({ status: 'cancelled' });
    expect(activateRegisteredDesktopAssistantApp(app, () => true, { platform: 'darwin', registered, activate }))
      .toEqual({ status: 'not-found' });
    expect(activate).not.toHaveBeenCalled();
  });

  it('does not claim success when Windows activation fails', () => {
    const activate = vi.fn(() => { throw new Error('Windows error'); });
    expect(activateRegisteredDesktopAssistantApp(app, () => true, { platform: 'win32', registered: () => true, activate }))
      .toEqual({ status: 'launch-failed' });
  });
});
