import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ASSISTANT_EMPTY_RETRY_MAX_MS, ASSISTANT_EMPTY_RETRY_MIN_MS, ASSISTANT_SESSION_IDLE_MS, ASSISTANT_SESSION_LIMIT_MS, createDesktopAssistantSessionClock } from '../../electron/desktopAssistantSessionClock';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('never renews the real deadline for empty turns, canceling a retry that would outlast it', () => {
  const ended = vi.fn();
  const wake = vi.fn();
  const clock = createDesktopAssistantSessionClock(ended);
  clock.start();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS - 100);
  clock.retryAfterEmpty(wake);
  vi.advanceTimersByTime(100);
  expect(ended).toHaveBeenCalledExactlyOnceWith('idle');
  vi.advanceTimersByTime(ASSISTANT_EMPTY_RETRY_MAX_MS);
  expect(wake).not.toHaveBeenCalled();
});

it('keeps real conversation beyond the old two-minute cutoff, but honors the separate hard cap', () => {
  const ended = vi.fn();
  const clock = createDesktopAssistantSessionClock(ended);
  clock.start();
  const interval = ASSISTANT_SESSION_IDLE_MS - 15_000;
  for (let now = interval; now < ASSISTANT_SESSION_LIMIT_MS; now += interval) {
    vi.advanceTimersByTime(interval);
    expect(ended).not.toHaveBeenCalled();
    clock.verifyActivity();
  }
  vi.advanceTimersByTime(ASSISTANT_SESSION_LIMIT_MS % interval);
  expect(ended).toHaveBeenCalledExactlyOnceWith('limit');
});

it('backs off repeated empty attempts, resets after verified activity, and never retries after Stop', () => {
  const clock = createDesktopAssistantSessionClock(vi.fn());
  const wake = vi.fn();
  clock.start();
  for (let attempt = 0; attempt < 6; attempt++) {
    const delay = Math.min(ASSISTANT_EMPTY_RETRY_MAX_MS, ASSISTANT_EMPTY_RETRY_MIN_MS * 2 ** attempt);
    clock.retryAfterEmpty(wake);
    vi.advanceTimersByTime(delay - 1);
    expect(wake).toHaveBeenCalledTimes(attempt);
    vi.advanceTimersByTime(1);
    expect(wake).toHaveBeenCalledTimes(attempt + 1);
  }
  clock.verifyActivity();
  clock.retryAfterEmpty(wake);
  vi.advanceTimersByTime(ASSISTANT_EMPTY_RETRY_MIN_MS);
  expect(wake).toHaveBeenCalledTimes(7);
  clock.retryAfterEmpty(wake);
  clock.stop();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS);
  expect(wake).toHaveBeenCalledTimes(7);
});

it('opens a fresh idle window after real activity even late in the first idle interval', () => {
  const ended = vi.fn();
  const clock = createDesktopAssistantSessionClock(ended);
  clock.start();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS - 500);
  clock.verifyActivity();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS - 1);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(ended).toHaveBeenCalledExactlyOnceWith('idle');
});

it('holds only the idle timer while paused, whatever else happens, and starts it afresh on resume', () => {
  const ended = vi.fn();
  const clock = createDesktopAssistantSessionClock(ended);
  clock.start();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS - 500);
  clock.pause();
  clock.verifyActivity();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS + 1_000);
  expect(ended).not.toHaveBeenCalled();
  clock.resume();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS - 1);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(ended).toHaveBeenCalledExactlyOnceWith('idle');
});

it('keeps the 15-minute limit running while paused, and a new session starts unpaused', () => {
  const ended = vi.fn();
  const clock = createDesktopAssistantSessionClock(ended);
  clock.start();
  clock.pause();
  vi.advanceTimersByTime(ASSISTANT_SESSION_LIMIT_MS);
  expect(ended).toHaveBeenCalledExactlyOnceWith('limit');
  clock.resume();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS);
  expect(ended).toHaveBeenCalledOnce();
  clock.start();
  vi.advanceTimersByTime(ASSISTANT_SESSION_IDLE_MS);
  expect(ended).toHaveBeenLastCalledWith('idle');
});
