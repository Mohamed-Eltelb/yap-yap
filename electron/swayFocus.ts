import { execFile } from 'node:child_process';

export const SWAY_HUD_TITLE = 'Yap Yap HUD';

/** Register a session rule for just the HUD. Sway clears it on config reload. */
export function preventSwayHudActivation(): Promise<void> {
  return new Promise((resolve) => {
    const rule = `no_focus [app_id="^yap-yap$" title="^${SWAY_HUD_TITLE}$"]`;
    execFile('swaymsg', ['-t', 'command', rule], { timeout: 250 }, () => resolve());
  });
}
