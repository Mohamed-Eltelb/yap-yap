// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../../electron/updateController';
import { DictationHud, type HudState } from '../components/DictationHud';
import { hudUpdateKey, resolveEffectiveHud, resolveHudUpdateBanner } from '../services/hudUpdate';

afterEach(() => {
  cleanup();
});

describe('hudUpdate state resolution', () => {
  it('shows startup available updates in the HUD, but suppresses manual checks', () => {
    expect(resolveHudUpdateBanner({
      updateState: { status: 'available', version: '1.3.0', method: 'page', fromStartup: true },
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toEqual({ status: 'available', version: '1.3.0', method: 'page' });

    expect(resolveHudUpdateBanner({
      updateState: { status: 'available', version: '1.3.0', method: 'page' },
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
    })).toBeNull();
  });

  it('leaves automatic downloads and their errors to the sidebar, then notifies when ready', () => {
    const resolve = (updateState: UpdateState, dismissedKey: string | null = null) =>
      resolveHudUpdateBanner({ updateState, dismissedKey, setupOpen: false, floatingHud: true });
    expect(resolve({ status: 'downloading', version: '1.3.0', percent: 42 })).toBeNull();
    expect(resolve({ status: 'error', version: '1.3.0', message: 'Failed' })).toBeNull();

    const ready = resolve({ status: 'ready', version: '1.3.0', method: 'install' });
    expect(ready).toEqual({ status: 'ready', version: '1.3.0', method: 'install' });
    expect(resolve({ status: 'ready', version: '1.3.0', method: 'install' }, hudUpdateKey(ready!))).toBeNull();
  });

  it('suppresses update banners during setup or when the floating HUD is disabled', () => {
    const ready = { status: 'ready' as const, version: '1.3.0', method: 'install' as const };
    expect(resolveHudUpdateBanner({
      updateState: ready,
      dismissedKey: null,
      setupOpen: true,
      floatingHud: true,
    })).toBeNull();

    expect(resolveHudUpdateBanner({
      updateState: ready,
      dismissedKey: null,
      setupOpen: false,
      floatingHud: false,
    })).toBeNull();
  });

  it('keeps the ready pill away while the Check for updates window is open', () => {
    expect(resolveHudUpdateBanner({
      updateState: { status: 'ready', version: '1.3.0', method: 'install' },
      dismissedKey: null,
      setupOpen: false,
      floatingHud: true,
      updateDialogOpen: true,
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

  it('shows View release and Later without an installer, and auto-hides without skipping', async () => {
    const onUpdateDownload = vi.fn();
    const onUpdateLater = vi.fn();
    const onUpdateHide = vi.fn();
    const { container } = renderUpdateHud(
      { status: 'available', version: '1.3.0', method: 'page' },
      { onUpdateDownload, onUpdateLater, onUpdateHide },
    );

    expect(screen.getByText('Yap Yap v1.3.0 available')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'View release' }));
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

  it.each([
    { status: 'ready', version: '1.3.0', method: 'install' },
    { status: 'available', version: '1.3.0', method: 'page' },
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
