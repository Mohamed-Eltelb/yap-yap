import { expect, it, vi } from 'vitest';
import { preventSwayHudActivation } from '../../electron/swayFocus';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile }));

it('waits for Sway to acknowledge the HUD-only session rule before remapping', async () => {
  let complete!: (error: Error | null) => void;
  execFile.mockImplementationOnce((_file, _args, _options, callback) => { complete = callback; });
  const finished = vi.fn();
  const pending = preventSwayHudActivation().then(finished);
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  expect(execFile).toHaveBeenLastCalledWith('swaymsg', [
    '-t', 'command', 'no_focus [app_id="^yap-yap$" title="^Yap Yap HUD$"]',
  ], { timeout: 250 }, expect.any(Function));
  complete(null);
  await pending;
  expect(finished).toHaveBeenCalledOnce();
});

it('allows the HUD to show if the compositor cannot apply the rule', async () => {
  execFile.mockImplementationOnce((_file, _args, _options, callback) => callback(new Error('Unavailable')));
  await expect(preventSwayHudActivation()).resolves.toBeUndefined();
});
