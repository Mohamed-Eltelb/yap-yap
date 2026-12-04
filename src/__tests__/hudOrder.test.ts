import { expect, it, vi } from 'vitest';
import { repairHudOrder } from '../../electron/win32';

function windows(styles: number[], hidden = -1) {
  return {
    IsWindowVisible: (h: bigint) => Number(Number(h) !== hidden),
    GetWindowLongW: (h: bigint) => styles[Number(h) - 1],
    GetWindow: (h: bigint, direction: number) => {
      expect(direction).toBe(3); // GW_HWNDPREV
      return Number(h) < styles.length ? h + 1n : 0n;
    },
    SetWindowPos: vi.fn(() => 1),
  };
}

it.each([[8, 8, 0], [0]])('repairs a buried or demoted HUD without activating or moving it', (...styles) => {
  const api = windows(styles);
  repairHudOrder('1', api);
  expect(api.SetWindowPos).toHaveBeenCalledExactlyOnceWith(1n, -1n, 0, 0, 0, 0, 0x13);
});

it('leaves other topmost windows and hidden windows alone', () => {
  for (const api of [windows([8, 8, 0], 3), windows([0], 1)]) {
    repairHudOrder('1', api);
    expect(api.SetWindowPos).not.toHaveBeenCalled();
  }
});
