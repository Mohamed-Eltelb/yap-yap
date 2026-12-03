// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DictationHud, type HudState } from '../components/DictationHud';
import { hudUpdateKey, resolveEffectiveHud, resolveHudUpdateBanner } from '../services/hudUpdate';

afterEach(() => {
  cleanup();
});

describe('hudUpdate state resolution', () => {
  it('shows startup available updates in the HUD, but suppresses manual checks', () => {
    expect(resolveHudUpdateBanner({
      updateState: { status: 'available', version: '1.3.0', method: 'install', fromStartup: true },
      hudTrackingDownload: false,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toEqual({ status: 'available', version: '1.3.0', method: 'install' });

    expect(resolveHudUpdateBanner({
      updateState: { status: 'available', version: '1.3.0', method: 'install' },
      hudTrackingDownload: false,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toBeNull();
  });

  it('tracks download progress only when started from the HUD, and still notifies when ready', () => {
    expect(resolveHudUpdateBanner({
      updateState: { status: 'downloading', version: '1.3.0', percent: 42 },
      hudTrackingDownload: false,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toBeNull();

    const downloading = resolveHudUpdateBanner({
      updateState: { status: 'downloading', version: '1.3.0', percent: 42 },
      hudTrackingDownload: true,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    });
    expect(downloading).toEqual({ status: 'downloading', version: '1.3.0', percent: 42 });

    // Hiding the downloading banner hides it, then ready appears with a new banner key.
    const hiddenKey = hudUpdateKey(downloading!);
    expect(resolveHudUpdateBanner({
      updateState: { status: 'downloading', version: '1.3.0', percent: 70 },
      hudTrackingDownload: true,
      dismissedKey: hiddenKey,
      setupOpen: false,
      floatingHud: true,
    })).toBeNull();

    expect(resolveHudUpdateBanner({
      updateState: { status: 'ready', version: '1.3.0', method: 'install' },
      hudTrackingDownload: false,
      dismissedKey: hiddenKey,
      setupOpen: false,
      floatingHud: true,
    })).toEqual({ status: 'ready', version: '1.3.0', method: 'install' });
  });

  it('shows download errors only when the HUD was tracking the download', () => {
    expect(resolveHudUpdateBanner({
      updateState: { status: 'error', version: '1.3.0', message: 'Failed' },
      hudTrackingDownload: false,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toBeNull();

    expect(resolveHudUpdateBanner({
      updateState: { status: 'error', version: '1.3.0', message: 'Failed' },
      hudTrackingDownload: true,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toEqual({ status: 'error', version: '1.3.0', message: 'Failed' });
  });

  it('suppresses update banners during setup or when the floating HUD is disabled', () => {
    const ready = { status: 'ready' as const, version: '1.3.0', method: 'install' as const };
    expect(resolveHudUpdateBanner({
      updateState: ready,
      hudTrackingDownload: false,
      dismissedKey: null,
      setupOpen: true,
      floatingHud: true,
    })).toBeNull();

    expect(resolveHudUpdateBanner({
      updateState: ready,
      hudTrackingDownload: false,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: false,
    })).toBeNull();
  });

  it('gives active dictation priority over update banners, and restores ready when idle again', () => {
    const readyBanner = { status: 'ready' as const, version: '1.3.0', method: 'install' as const };
    const idle: HudState = { status: 'idle', mode: 'dictate', levels: [] };

    expect(resolveEffectiveHud(idle, readyBanner)).toEqual({
      status: 'update',
      mode: 'dictate',
      levels: [],
      update: readyBanner,
    });

    for (const status of ['armed', 'recording', 'processing', 'result'] as const) {
      const active: HudState = { status, mode: 'dictate', levels: [] };
      expect(resolveEffectiveHud(active, readyBanner)).toBe(active);
    }

    expect(resolveEffectiveHud(idle, readyBanner).status).toBe('update');
  });
});

describe('DictationHud update prompts', () => {
  function renderUpdateHud(
    update: NonNullable<HudState['update']>,
    callbacks: {
      onUpdateDownload?: () => void;
      onUpdateInstall?: () => void;
      onUpdateLater?: () => void;
      onUpdateHide?: () => void;
    } = {},
  ) {
    const noop = vi.fn();
    return render(
      <DictationHud
        hud={{ status: 'update', mode: 'dictate', levels: [], update }}
        onStop={noop}
        onCancel={noop}
        onPause={noop}
        onResume={noop}
        onUndo={noop}
        onRetry={noop}
        onSelectTarget={noop}
        onEditTargets={noop}
        onCopyResult={noop}
        onDismissResult={noop}
        {...callbacks}
      />,
    );
  }

  it('shows startup update available with Download and Later, and auto-hides without skipping', async () => {
    const onUpdateDownload = vi.fn();
    const onUpdateLater = vi.fn();
    const onUpdateHide = vi.fn();
    const { container } = renderUpdateHud(
      { status: 'available', version: '1.3.0', method: 'install' },
      { onUpdateDownload, onUpdateLater, onUpdateHide },
    );

    expect(screen.getByText('Yap Yap v1.3.0 available')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onUpdateDownload).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(onUpdateLater).toHaveBeenCalledOnce();

    const pill = container.querySelector('.yy-hud-update')!;
    act(() => {
      pill.dispatchEvent(Object.assign(new Event('webkitAnimationEnd', { bubbles: true }), { animationName: 'yy-hud-notice-out' }));
    });
    expect(onUpdateHide).toHaveBeenCalledOnce();
    expect(onUpdateLater).toHaveBeenCalledOnce();
  });

  it('shows View release when no direct installer exists', () => {
    renderUpdateHud({ status: 'available', version: '1.3.0', method: 'page' });
    expect(screen.getByRole('button', { name: 'View release' })).toBeTruthy();
  });

  it('shows download progress and a hide button', async () => {
    const onUpdateHide = vi.fn();
    const { container } = renderUpdateHud(
      { status: 'downloading', version: '1.3.0', percent: 42 },
      { onUpdateHide },
    );

    expect(screen.getByRole('status').textContent).toContain('Downloading · 42%');
    const bar = container.querySelector('.yy-hud-update-bar') as HTMLElement;
    expect(bar.style.width).toBe('42%');

    await userEvent.click(screen.getByRole('button', { name: 'Hide update notification' }));
    expect(onUpdateHide).toHaveBeenCalledOnce();
  });

  it('shows Restart and Later for in-place updates and Show installer for macOS downloads', async () => {
    const onUpdateInstall = vi.fn();
    const onUpdateHide = vi.fn();
    const onUpdateLater = vi.fn();
    renderUpdateHud(
      { status: 'ready', version: '1.3.0', method: 'install' },
      { onUpdateInstall, onUpdateHide, onUpdateLater },
    );
    expect(screen.getByText('v1.3.0 ready to install')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide update notification' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(onUpdateHide).toHaveBeenCalledOnce();
    expect(onUpdateInstall).not.toHaveBeenCalled();
    expect(onUpdateLater).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(onUpdateInstall).toHaveBeenCalledOnce();

    cleanup();
    const onShowInstaller = vi.fn();
    renderUpdateHud(
      { status: 'ready', version: '1.3.0', method: 'download' },
      { onUpdateInstall: onShowInstaller },
    );
    expect(screen.getByText('v1.3.0 downloaded')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show installer' }));
    expect(onShowInstaller).toHaveBeenCalledOnce();
  });

  it('shows download error with Try again and hide button', async () => {
    const onUpdateDownload = vi.fn();
    const onUpdateHide = vi.fn();
    renderUpdateHud(
      { status: 'error', version: '1.3.0', message: 'Network error' },
      { onUpdateDownload, onUpdateHide },
    );
    expect(screen.getByRole('alert').textContent).toContain('Update download failed');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onUpdateDownload).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Hide update notification' }));
    expect(onUpdateHide).toHaveBeenCalledOnce();
  });

  it.each([
    { status: 'ready', version: '1.3.0', method: 'install' },
    { status: 'error', version: '1.3.0', message: 'Network error' },
  ] as const)('auto-hides the $status notification without taking its primary action', (update) => {
    const onUpdateHide = vi.fn();
    const onUpdateInstall = vi.fn();
    const onUpdateDownload = vi.fn();
    const { container } = renderUpdateHud(update, { onUpdateHide, onUpdateInstall, onUpdateDownload });
    const pill = container.querySelector('.yy-hud-update-timed')!;
    expect(pill).not.toBeNull();
    act(() => {
      pill.dispatchEvent(Object.assign(new Event('webkitAnimationEnd', { bubbles: true }), { animationName: 'yy-hud-notice-out' }));
    });
    expect(onUpdateHide).toHaveBeenCalledOnce();
    expect(onUpdateInstall).not.toHaveBeenCalled();
    expect(onUpdateDownload).not.toHaveBeenCalled();
  });
});
