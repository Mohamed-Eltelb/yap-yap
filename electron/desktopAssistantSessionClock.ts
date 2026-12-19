export const ASSISTANT_SESSION_IDLE_MS = 3 * 60_000;
export const ASSISTANT_SESSION_LIMIT_MS = 15 * 60_000;
export const ASSISTANT_EMPTY_RETRY_MIN_MS = 500;
export const ASSISTANT_EMPTY_RETRY_MAX_MS = 4_000;
export type AssistantSessionEnd = 'idle' | 'limit';

/** True activity and automatic retries are intentionally distinct. */
export function createDesktopAssistantSessionClock(onEnd: (reason: AssistantSessionEnd) => void) {
  let active = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let emptyCount = 0;
  /** A task is running or waiting for the user: only the session limit counts then. */
  let paused = false;

  function stop() {
    active = false;
    clearTimeout(idle);
    clearTimeout(limit);
    clearTimeout(retry);
    idle = limit = retry = undefined;
    emptyCount = 0;
    paused = false;
  }

  function end(reason: AssistantSessionEnd) {
    if (!active) return;
    stop();
    onEnd(reason);
  }

  function activity() {
    if (!active) return;
    emptyCount = 0;
    clearTimeout(idle);
    if (paused) return;
    idle = setTimeout(() => end('idle'), ASSISTANT_SESSION_IDLE_MS);
  }

  return {
    start() {
      stop();
      active = true;
      activity();
      limit = setTimeout(() => end('limit'), ASSISTANT_SESSION_LIMIT_MS);
    },
    verifyActivity: activity,
    /** Holds the idle timer. The session limit keeps running. */
    pause() {
      if (!active) return;
      paused = true;
      clearTimeout(idle);
    },
    resume() {
      if (!paused) return;
      paused = false;
      activity();
    },
    retryAfterEmpty(wake: () => void) {
      if (!active) return;
      clearTimeout(retry);
      const delay = Math.min(ASSISTANT_EMPTY_RETRY_MAX_MS, ASSISTANT_EMPTY_RETRY_MIN_MS * 2 ** emptyCount);
      emptyCount = Math.min(8, emptyCount + 1);
      retry = setTimeout(() => {
        retry = undefined;
        if (active) wake();
      }, delay);
    },
    stop,
  };
}
