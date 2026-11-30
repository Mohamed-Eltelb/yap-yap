import type { UpdateState } from '../../electron/updateController';
import type { HudState } from '../components/DictationHud';

export type HudUpdateBanner =
  | { status: 'available'; version: string; method: 'install' | 'download' | 'page' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready'; version: string; method: 'install' | 'download' }
  | { status: 'error'; version: string; message: string };

export function hudUpdateKey(banner: HudUpdateBanner): string {
  return `${banner.status}:${banner.version}`;
}

/**
 * Decides which update banner (if any) the floating HUD should show when dictation is idle:
 * - Startup-discovered updates offer Download / Later.
 * - Downloads started from the HUD show live progress and download errors.
 * - Ready updates always notify in the HUD with Restart / Show installer, regardless of where
 *   the download was started.
 */
export function resolveHudUpdateBanner(input: {
  updateState: UpdateState;
  hudTrackingDownload: boolean;
  dismissedKey: string | null;
  setupOpen: boolean;
  floatingHud: boolean;
}): HudUpdateBanner | null {
  if (input.setupOpen || !input.floatingHud) return null;

  let candidate: HudUpdateBanner | null = null;
  const { updateState } = input;

  switch (updateState.status) {
    case 'available':
      if (updateState.fromStartup) {
        candidate = {
          status: 'available',
          version: updateState.version,
          method: updateState.method,
        };
      }
      break;
    case 'downloading':
      if (input.hudTrackingDownload) {
        candidate = {
          status: 'downloading',
          version: updateState.version,
          percent: updateState.percent,
        };
      }
      break;
    case 'ready':
      candidate = {
        status: 'ready',
        version: updateState.version,
        method: updateState.method,
      };
      break;
    case 'error':
      if (input.hudTrackingDownload && updateState.version) {
        candidate = {
          status: 'error',
          version: updateState.version,
          message: updateState.message,
        };
      }
      break;
  }

  if (candidate && input.dismissedKey === hudUpdateKey(candidate)) {
    return null;
  }
  return candidate;
}

/** Active dictation states always take priority over update prompts. */
export function resolveEffectiveHud(
  dictationHud: HudState,
  updateBanner: HudUpdateBanner | null,
): HudState {
  if (dictationHud.status !== 'idle') return dictationHud;
  if (updateBanner) {
    return { status: 'update', mode: 'dictate', levels: [], update: updateBanner };
  }
  return dictationHud;
}
