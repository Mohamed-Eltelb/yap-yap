import type { UpdateState } from '../../electron/updateController';
import type { HudState } from '../components/DictationHud';

export type HudUpdateBanner =
  | { status: 'available'; version: string; method: 'page' }
  | { status: 'ready'; version: string; method: 'install' | 'download' };

export function hudUpdateKey(banner: HudUpdateBanner): string {
  return `${banner.status}:${banner.version}`;
}

/**
 * Decides which update banner (if any) the floating HUD should show when dictation is idle:
 * - Updates download by themselves, so their progress and errors stay in the sidebar.
 * - Ready updates notify with Restart / Show installer.
 * - Nothing shows while the Check for updates window is open, since it says the same thing.
 * - Startup-discovered updates with no installer for this computer offer View release / Later.
 */
export function resolveHudUpdateBanner(input: {
  updateState: UpdateState;
  dismissedKey: string | null;
  setupOpen: boolean;
  floatingHud: boolean;
  updateDialogOpen?: boolean;
}): HudUpdateBanner | null {
  if (input.setupOpen || input.updateDialogOpen || !input.floatingHud) return null;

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
    case 'ready':
      candidate = {
        status: 'ready',
        version: updateState.version,
        method: updateState.method,
      };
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
