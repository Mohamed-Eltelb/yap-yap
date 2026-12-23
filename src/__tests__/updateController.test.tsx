// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { UpdateController, type UpdateDeps, type UpdateState } from '../../electron/updateController';
import { checkForUpdate } from '../../electron/updates';
import { UpdateCard } from '../components/UpdateCard';
import { UpdateDialog } from '../components/UpdateDialog';

function controller(overrides: Partial<UpdateDeps> = {}) {
  const states: UpdateState[] = [];
  const deps: UpdateDeps = {
    currentVersion: '1.0.1',
    inPlace: true,
    checkInPlace: vi.fn(async () => '1.0.2'),
    downloadInPlace: vi.fn(async (onPercent) => { onPercent(42.4); onPercent(100); }),
    installInPlace: vi.fn(),
    checkRelease: vi.fn(async () => ({ status: 'no-release' as const })),
    downloadInstaller: vi.fn(async () => '/Downloads/Yap-Yap-1.0.2-macos-arm64.dmg'),
    fileExists: vi.fn(() => true),
    revealFile: vi.fn(),
    openUrl: vi.fn(),
    readSkipped: vi.fn(async () => ''),
    writeSkipped: vi.fn(async () => undefined),
    onChange: (state) => states.push(state),
    ...overrides,
  };
  return { updates: new UpdateController(deps), deps, states };
}

describe('UpdateController', () => {
  const installer = { name: 'Yap-Yap-1.0.2-macos-arm64.dmg', url: 'https://example.invalid', digest: 'sha256:x', size: 1 };
  const macRelease = {
    inPlace: false,
    checkRelease: vi.fn(async () => ({ status: 'available' as const, version: '1.0.2', installer })),
  };
  const pageRelease = {
    inPlace: false,
    checkRelease: vi.fn(async () => ({ status: 'available' as const, version: '1.0.2', url: 'https://github.com/releases/latest' })),
  };
  const settled = (updates: UpdateController, status: UpdateState['status']) =>
    vi.waitFor(() => expect(updates.state.status).toBe(status));

  it.each([true, false])('downloads a found update without asking, then restarts into it (at startup: %s)', async (atStartup) => {
    let finishDownload!: () => void;
    const { updates, deps, states } = controller({
      downloadInPlace: vi.fn((onPercent) => {
        onPercent(42.4);
        return new Promise<void>(resolve => { finishDownload = resolve; });
      }),
    });
    // The check answers while the download is still running.
    expect(await updates.check(atStartup)).toEqual({ status: 'downloading', version: '1.0.2', percent: 42 });
    await updates.check();
    expect(deps.checkInPlace).toHaveBeenCalledOnce();
    expect(deps.downloadInPlace).toHaveBeenCalledOnce();
    finishDownload();
    await settled(updates, 'ready');
    expect(updates.state).toEqual({ status: 'ready', version: '1.0.2', method: 'install' });
    expect(states.map(state => state.status)).not.toContain('available');
    expect(deps.installInPlace).not.toHaveBeenCalled();
    updates.install();
    expect(deps.installInPlace).toHaveBeenCalledOnce();
  });

  it('downloads once when Settings joins an in-flight startup check', async () => {
    let finishCheck!: (version: string | undefined) => void;
    const { updates, deps } = controller({
      checkInPlace: vi.fn(() => new Promise<string | undefined>((resolve) => { finishCheck = resolve; })),
    });
    const startup = updates.check(true);
    const manual = updates.check();
    finishCheck('1.0.2');
    await Promise.all([startup, manual]);
    await settled(updates, 'ready');
    expect(deps.downloadInPlace).toHaveBeenCalledOnce();
  });

  it('downloads an in-place update even if an earlier Yap Yap was told Later', async () => {
    const { updates } = controller({ readSkipped: vi.fn(async () => '1.0.2') });
    await updates.check(true);
    await settled(updates, 'ready');
  });

  it('tries a failed download again at the next startup, even after it was dismissed', async () => {
    const { updates, deps } = controller({
      downloadInPlace: vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined),
    });
    await updates.check(true);
    await settled(updates, 'error');
    expect(updates.state).toMatchObject({ version: '1.0.2' });
    await updates.dismiss();
    expect(updates.state).toEqual({ status: 'idle' });
    expect(deps.writeSkipped).not.toHaveBeenCalled();
    await updates.check(true);
    await settled(updates, 'ready');
  });

  it('keeps startup silent when offline, and reports a failed manual check', async () => {
    const { updates } = controller({ checkInPlace: vi.fn(async () => { throw new Error('offline'); }) });
    expect(await updates.check(true)).toEqual({ status: 'idle' });
    expect((await updates.check()).status).toBe('error');
  });

  it.each(['up-to-date', 'error'] as const)('shows %s when Settings joins the launch check', async (status) => {
    const checkInPlace = vi.fn(async () => {
      if (status === 'error') throw new Error('offline');
      return undefined;
    });
    const { updates, states } = controller({ checkInPlace });
    const startup = updates.check(true);
    const manual = updates.check();
    await startup;
    expect((await manual).status).toBe(status);
    expect(states.map(state => state.status)).toEqual(['checking', status]);
    expect(checkInPlace).toHaveBeenCalledOnce();
  });

  it('downloads a dismissed version when Settings opens while startup reads the preference', async () => {
    let finishRead!: (version: string) => void;
    const readSkipped = vi.fn(() => new Promise<string>(resolve => { finishRead = resolve; }));
    const { updates, deps } = controller({ ...macRelease, readSkipped });
    const startup = updates.check(true);
    await vi.waitFor(() => expect(readSkipped).toHaveBeenCalledOnce());
    const manual = updates.check();
    finishRead('1.0.2');
    await Promise.all([startup, manual]);
    await settled(updates, 'ready');
    expect(deps.revealFile).toHaveBeenCalledOnce();
  });

  it('saves the macOS installer at startup without opening Finder, and stays quiet once dismissed', async () => {
    let skipped = '';
    const { updates, deps } = controller({
      ...macRelease,
      readSkipped: vi.fn(async () => skipped),
      writeSkipped: vi.fn(async (version) => { skipped = version; }),
    });
    await updates.check(true);
    await settled(updates, 'ready');
    expect(updates.state).toEqual({ status: 'ready', version: '1.0.2', method: 'download' });
    expect(deps.revealFile).not.toHaveBeenCalled();
    updates.install();
    expect(deps.revealFile).toHaveBeenCalledWith('/Downloads/Yap-Yap-1.0.2-macos-arm64.dmg');

    await updates.dismiss();
    expect(await updates.check(true)).toEqual({ status: 'idle' });
    expect(deps.downloadInstaller).toHaveBeenCalledOnce();
    await updates.check();
    await settled(updates, 'ready');
  });

  it('retries at startup when a manual check brought back a dismissed version and its download failed', async () => {
    let skipped = '1.0.2';
    const { updates } = controller({
      ...macRelease,
      readSkipped: vi.fn(async () => skipped),
      writeSkipped: vi.fn(async (version) => { skipped = version; }),
      downloadInstaller: vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce('/Downloads/update.dmg'),
    });
    await updates.check();
    await settled(updates, 'error');
    await updates.dismiss();
    await updates.check(true);
    await settled(updates, 'ready');
  });

  it.each(['install', 'check'] as const)('downloads the installer again when it was deleted before %s', async (action) => {
    const { updates, deps } = controller({ ...macRelease, fileExists: vi.fn(() => false) });
    await updates.check(true);
    await settled(updates, 'ready');
    void updates[action]();
    expect(updates.state.status).toBe('downloading');
    await settled(updates, 'ready');
    expect(deps.downloadInstaller).toHaveBeenCalledTimes(2);
    expect(deps.revealFile).toHaveBeenCalledOnce();
  });

  it('forgets an earlier dismissal before a new download can be dismissed', async () => {
    let finishClear!: () => void;
    const writeSkipped = vi.fn(() => new Promise<void>(resolve => { finishClear = resolve; }));
    const { updates, deps } = controller({ ...macRelease, writeSkipped });
    const checking = updates.check();
    await vi.waitFor(() => expect(writeSkipped).toHaveBeenCalledWith(''));
    expect(deps.downloadInstaller).not.toHaveBeenCalled();
    finishClear();
    await checking;
    await settled(updates, 'ready');
  });

  it('reveals the macOS installer after a manual check, and lets a failed download be retried', async () => {
    const downloadInstaller = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce('/Downloads/Yap-Yap-1.0.2-macos-arm64.dmg');
    const { updates, deps } = controller({ ...macRelease, downloadInstaller });
    await updates.check();
    await settled(updates, 'error');
    await updates.download();
    expect(updates.state).toEqual({ status: 'ready', version: '1.0.2', method: 'download' });
    expect(deps.revealFile).toHaveBeenCalledWith('/Downloads/Yap-Yap-1.0.2-macos-arm64.dmg');
  });

  it('offers the release page, without opening it, when there is no installer for this computer', async () => {
    const { updates, deps } = controller(pageRelease);
    expect(await updates.check(true)).toEqual({ status: 'available', version: '1.0.2', method: 'page', fromStartup: true });
    expect(await updates.check()).toEqual({ status: 'available', version: '1.0.2', method: 'page' });
    expect(deps.openUrl).not.toHaveBeenCalled();
    await updates.download();
    expect(deps.openUrl).toHaveBeenCalledWith('https://github.com/releases/latest');
    await updates.dismiss();
    expect(deps.writeSkipped).toHaveBeenCalledWith('1.0.2');
    expect(updates.state).toEqual({ status: 'idle' });
  });

  it('keeps a missing macOS release quiet at startup and reports it in Settings', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    try {
      const { updates } = controller({
        inPlace: false,
        checkRelease: () => checkForUpdate('1.0.1', 'darwin', 'arm64'),
      });
      expect(await updates.check(true)).toEqual({ status: 'idle' });
      expect(await updates.check()).toEqual({ status: 'no-release' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('UpdateCard', () => {
  afterEach(() => {
    cleanup();
    delete (window as { yapyap?: unknown }).yapyap;
  });

  function mountWith(state: UpdateState) {
    let emit: (state: UpdateState) => void = () => undefined;
    const updates = {
      get: vi.fn(async () => state),
      check: vi.fn(),
      download: vi.fn(async () => undefined),
      install: vi.fn(async () => undefined),
      dismiss: vi.fn(async () => undefined),
      onState: (cb: (state: UpdateState) => void) => { emit = cb; return () => undefined; },
    };
    (window as unknown as { yapyap: unknown }).yapyap = { updates };
    render(<UpdateCard />);
    return { updates, emit: (next: UpdateState) => act(() => emit(next)) };
  }

  it('walks from progress to Restart now', async () => {
    const { updates, emit } = mountWith({ status: 'downloading', version: '1.0.2', percent: 42 });
    expect((await screen.findByRole('progressbar', { name: 'Download progress' })).getAttribute('aria-valuenow')).toBe('42');
    expect(screen.getByRole('status').textContent).toBe('Downloading v1.0.2…42%');

    emit({ status: 'ready', version: '1.0.2', method: 'install' });
    await userEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(updates.install).toHaveBeenCalledOnce();
  });

  it('shows a saved installer, and lets a failed download be retried or dismissed', async () => {
    const { updates, emit } = mountWith({ status: 'ready', version: '1.0.2', method: 'download' });
    await userEvent.click(await screen.findByRole('button', { name: 'Show installer' }));
    expect(updates.install).toHaveBeenCalledOnce();

    emit({ status: 'error', version: '1.0.2', message: 'Failed' });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(updates.download).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss update' }));
    expect(updates.dismiss).toHaveBeenCalledOnce();
  });

  it('links to a release without an installer, and shows nothing when there is no update', async () => {
    const { updates, emit } = mountWith({ status: 'available', version: '1.0.2', method: 'page' });
    await userEvent.click(await screen.findByRole('button', { name: 'View release' }));
    expect(updates.download).toHaveBeenCalledOnce();
    await userEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(updates.dismiss).toHaveBeenCalledOnce();
    emit({ status: 'up-to-date', version: '1.0.2' });
    expect(screen.queryByRole('region', { name: 'App update' })).toBeNull();
  });
});

describe('UpdateDialog', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  });
  afterEach(() => {
    cleanup();
    delete (window as { yapyap?: unknown }).yapyap;
  });

  function open(result: UpdateState, initial: UpdateState = { status: 'idle' }) {
    let emit: (state: UpdateState) => void = () => undefined;
    let answer: (state: UpdateState) => void = () => undefined;
    const updates = {
      get: vi.fn(async () => initial),
      check: vi.fn(() => new Promise<UpdateState>((resolve) => { answer = resolve; })),
      download: vi.fn(async () => undefined),
      install: vi.fn(async () => undefined),
      dismiss: vi.fn(async () => undefined),
      onState: (cb: (state: UpdateState) => void) => { emit = cb; return () => undefined; },
    };
    (window as unknown as { yapyap: unknown }).yapyap = { updates };
    const onClose = vi.fn();
    render(<UpdateDialog onClose={onClose} />);
    const finish = () => act(async () => { emit(result); answer(result); });
    return { updates, onClose, emit: (next: UpdateState) => act(() => emit(next)), finish };
  }

  it('checks as it opens and says when Yap Yap is up to date', async () => {
    const { updates, onClose, finish } = open({ status: 'up-to-date', version: '1.0.2' }, { status: 'up-to-date', version: '1.0.1' });
    expect(updates.check).toHaveBeenCalledOnce();
    expect(await screen.findByRole('heading', { name: 'Checking for updates…' })).toBeTruthy();
    await finish();
    expect(screen.getByRole('heading', { name: 'You’re up to date!' })).toBeTruthy();
    expect(screen.getByText('Yap Yap 1.0.2 is the newest version available.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('explains when there is no published release and lets the user close the dialog', async () => {
    const { finish, onClose } = open({ status: 'no-release' });
    await finish();
    expect(screen.getByRole('heading', { name: 'No published release yet' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows a found update downloading without a click, then restarts into it', async () => {
    const { updates, emit, finish } = open({ status: 'downloading', version: '1.0.3', percent: 0 });
    await finish();
    expect(screen.getByRole('heading', { name: 'Downloading Yap Yap 1.0.3' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();

    emit({ status: 'downloading', version: '1.0.3', percent: 64 });
    expect(screen.getByRole('progressbar', { name: 'Download progress' }).getAttribute('aria-valuenow')).toBe('64');
    expect(screen.getByText('64%')).toBeTruthy();

    emit({ status: 'ready', version: '1.0.3', method: 'install' });
    await userEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(updates.install).toHaveBeenCalledOnce();
  });

  it('retries a failed download rather than the check, then shows the saved installer', async () => {
    const { updates, emit, finish } = open({ status: 'error', version: '1.0.3', message: 'Failed' });
    await finish();
    expect(screen.getByRole('heading', { name: 'Download failed' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(updates.download).toHaveBeenCalledOnce();
    expect(updates.check).toHaveBeenCalledOnce();

    emit({ status: 'ready', version: '1.0.3', method: 'download' });
    await userEvent.click(screen.getByRole('button', { name: 'Show installer' }));
    expect(updates.install).toHaveBeenCalledOnce();
  });

  it('says when it opens and closes', () => {
    (window as unknown as { yapyap: unknown }).yapyap = undefined;
    const onOpenChange = vi.fn();
    const { unmount } = render(<UpdateDialog onClose={vi.fn()} onOpenChange={onOpenChange} />);
    expect(onOpenChange.mock.calls).toEqual([[true]]);
    unmount();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it('opens straight to a download already in progress', async () => {
    open({ status: 'downloading', version: '1.0.3', percent: 30 }, { status: 'downloading', version: '1.0.3', percent: 30 });
    expect(await screen.findByRole('heading', { name: 'Downloading Yap Yap 1.0.3' })).toBeTruthy();
  });

  it('puts an offer off with Later and lets a failed check be retried', async () => {
    const first = open({ status: 'available', version: '1.0.3', method: 'page' });
    await first.finish();
    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(first.updates.dismiss).toHaveBeenCalledOnce();
    expect(first.onClose).toHaveBeenCalledOnce();
    cleanup();

    const second = open({ status: 'error', message: 'Couldn’t check for updates. Try again later.' });
    await second.finish();
    expect(screen.getByRole('heading', { name: 'Couldn’t check for updates' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(second.updates.check).toHaveBeenCalledTimes(2);
  });
});
