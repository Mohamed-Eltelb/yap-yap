import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  gpuProcessSettled,
  HUD_EVENT_REFRESH_DELAY_MS,
  HUD_GPU_MAX_WAIT_MS,
  HUD_GPU_RECHECK_MS,
  HUD_GPU_SETTLE_MS,
  HUD_IDLE_REFRESH_MS,
  HUD_QUICK_REFRESH_DELAY_MS,
  HudRefresher,
} from '../../electron/hudRefresh';

let idle = true;
let gpu = true;
let refresh: ReturnType<typeof vi.fn<(reason: string, forced: boolean) => void>>;
let refresher: HudRefresher;

beforeEach(() => {
  vi.useFakeTimers();
  idle = true;
  gpu = true;
  refresh = vi.fn<(reason: string, forced: boolean) => void>();
  refresher = new HudRefresher({ refresh, isIdle: () => idle, gpuSettled: () => gpu });
});

afterEach(() => {
  refresher.dispose();
  vi.useRealTimers();
});

it('replaces the HUD window after it has sat idle for a while, and again after each idle stretch', () => {
  refresher.idle();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS - 1);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledWith('idle', false);
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('does not count time the HUD was on screen as idle', () => {
  refresher.idle();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS - 1000);
  refresher.busy();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS);
  expect(refresh).not.toHaveBeenCalled();
  refresher.idle();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('folds a burst of display events into one replacement', () => {
  refresher.request('display-metrics-changed');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS / 2);
  refresher.request('display-metrics-changed');
  refresher.request('unlock-screen');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledWith('unlock-screen', false);
});

it('waits until the HUD closes before replacing a window that is on screen', () => {
  idle = false;
  refresher.request('resume');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS);
  expect(refresh).not.toHaveBeenCalled();
  idle = true;
  refresher.idle();
  expect(refresh).toHaveBeenCalledWith('resume', false);
  // The pending request is used up.
  refresher.busy();
  refresher.idle();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('restarts the idle wait after an event replaced the window', () => {
  refresher.idle();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS - HUD_EVENT_REFRESH_DELAY_MS - 5000);
  refresher.request('resume');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS);
  expect(refresh).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS - HUD_EVENT_REFRESH_DELAY_MS - 1);
  expect(refresh).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS + 1);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('waits for the GPU process to settle before replacing the window after a display change', () => {
  gpu = false;
  refresher.request('display-added');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS + HUD_GPU_RECHECK_MS * 5);
  expect(refresh).not.toHaveBeenCalled();
  gpu = true;
  vi.advanceTimersByTime(HUD_GPU_RECHECK_MS);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledWith('display-added', false);
});

it('also holds the idle replacement while the GPU is not settled', () => {
  gpu = false;
  refresher.idle();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS + HUD_GPU_RECHECK_MS);
  expect(refresh).not.toHaveBeenCalled();
  gpu = true;
  vi.advanceTimersByTime(HUD_GPU_RECHECK_MS);
  expect(refresh).toHaveBeenCalledWith('idle', false);
});

it('starts the wait again when another display event arrives while waiting for the GPU', () => {
  gpu = false;
  refresher.request('display-removed');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS);
  gpu = true;
  refresher.request('display-added');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS - 1);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledWith('display-added', false);
});

it('replaces the window anyway when the GPU never settles', () => {
  const onWaitForGpu = vi.fn();
  refresher.dispose();
  refresher = new HudRefresher({ refresh, isIdle: () => idle, gpuSettled: () => false, onWaitForGpu });
  refresher.request('gpu-process-gone');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS + HUD_GPU_MAX_WAIT_MS - HUD_GPU_RECHECK_MS);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(HUD_GPU_RECHECK_MS);
  expect(refresh).toHaveBeenCalledWith('gpu-process-gone', true);
  expect(onWaitForGpu).toHaveBeenCalledTimes(1);
});

it('counts the GPU as settled only once its process has run for a while', () => {
  const now = 1_000_000;
  expect(gpuProcessSettled([{ type: 'Browser', creationTime: 0 }], now)).toBe(false);
  expect(gpuProcessSettled([{ type: 'GPU', creationTime: now - HUD_GPU_SETTLE_MS + 1 }], now)).toBe(false);
  expect(gpuProcessSettled([{ type: 'GPU', creationTime: now - HUD_GPU_SETTLE_MS }], now)).toBe(true);
});
it('replaces the window soon after an unlock, which does not come from the graphics stack', () => {
  refresher.request('unlock-screen', HUD_QUICK_REFRESH_DELAY_MS);
  vi.advanceTimersByTime(HUD_QUICK_REFRESH_DELAY_MS);
  expect(refresh).toHaveBeenCalledWith('unlock-screen', false);
});

it('does not let a quick request cut short the wait after a display change', () => {
  refresher.request('display-added');
  vi.advanceTimersByTime(1000);
  refresher.request('unlock-screen', HUD_QUICK_REFRESH_DELAY_MS);
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS - 1001);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('does not let the idle timer cut short a new display recovery wait', () => {
  refresher.idle();
  vi.advanceTimersByTime(HUD_IDLE_REFRESH_MS - 1000);
  refresher.request('display-metrics-changed');

  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS - 1);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledExactlyOnceWith('display-metrics-changed', false);
});

it('does not let an older pending refresh jump ahead of a new display event when the HUD closes', () => {
  idle = false;
  refresher.busy();
  refresher.request('unlock-screen', HUD_QUICK_REFRESH_DELAY_MS);
  vi.advanceTimersByTime(HUD_QUICK_REFRESH_DELAY_MS);

  refresher.request('display-added');
  vi.advanceTimersByTime(500);
  idle = true;
  refresher.idle();
  expect(refresh).not.toHaveBeenCalled();

  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS - 501);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledExactlyOnceWith('display-added', false);
});

it('starts a fresh forced-refresh timeout after a new GPU event even if a busy HUD delayed an older wait', () => {
  gpu = false;
  refresher.request('display-removed');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS);

  idle = false;
  refresher.busy();
  vi.advanceTimersByTime(HUD_GPU_MAX_WAIT_MS);
  refresher.request('gpu-process-gone');
  vi.advanceTimersByTime(250);
  idle = true;
  refresher.idle();

  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS + HUD_GPU_MAX_WAIT_MS - 251);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledExactlyOnceWith('gpu-process-gone', true);
});

it('with software rendering, replaces the window right after the display wait without checking the GPU', () => {
  const onWaitForGpu = vi.fn();
  refresher.dispose();
  refresher = new HudRefresher({ refresh, isIdle: () => idle, onWaitForGpu });
  refresher.request('gpu-process-gone');
  vi.advanceTimersByTime(HUD_EVENT_REFRESH_DELAY_MS - 1);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledExactlyOnceWith('gpu-process-gone', false);
  expect(onWaitForGpu).not.toHaveBeenCalled();
});