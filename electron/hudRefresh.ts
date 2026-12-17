/**
 * On Windows the HUD window stays on screen, transparent, for as long as the app runs. After
 * hours of that its drawing surface can stop reaching the screen: the page keeps rendering, but
 * nothing shows, and moving, resizing or re-showing the window does not bring it back. A new
 * window always draws. So the HUD window is replaced, while nothing is showing, after events
 * that can break its surface (sleep, unlock, display changes, a GPU restart) and after every long
 * idle stretch, since the trigger is not always known.
 *
 * Creating a window while the graphics driver is being swapped (a driver update resets the
 * displays and kills the GPU process, sometimes several times over a minute) froze the whole
 * main process once, taking the shortcuts with it. So a replacement waits until the events have
 * stopped and the GPU process has been up for a while.
 */

/** How long the HUD sits idle before its window is replaced anyway. */
export const HUD_IDLE_REFRESH_MS = 15 * 60_000;
/**
 * Waits for a burst of display or GPU events to settle before replacing the window once. Long,
 * since a driver update resets the displays several times over tens of seconds.
 */
export const HUD_EVENT_REFRESH_DELAY_MS = 10_000;
/** The wait after events that do not come from the graphics stack (resume, unlock, a retry). */
export const HUD_QUICK_REFRESH_DELAY_MS = 2000;
/** How long the GPU process must have been running before a window is created. */
export const HUD_GPU_SETTLE_MS = 10_000;
/** How often a replacement that is waiting for the GPU checks again. */
export const HUD_GPU_RECHECK_MS = 2000;
/**
 * Replaces the window anyway after waiting this long for the GPU, since Chromium may not start a
 * GPU process again until something needs one, and a HUD that never refreshes can stay invisible.
 */
export const HUD_GPU_MAX_WAIT_MS = 2 * 60_000;

interface Options {
  /** Replaces the HUD window. Only called while `isIdle()`. `forced` when the GPU never settled. */
  refresh(reason: string, forced: boolean): void;
  /** Nothing is on the HUD and no pill is shrinking out. */
  isIdle(): boolean;
  /** The GPU process is up and has been for a while, so creating a window is safe. */
  gpuSettled?(): boolean;
  /** A replacement started waiting for the GPU. */
  onWaitForGpu?(reason: string): void;
}

export class HudRefresher {
  private eventTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private pending: string | undefined;
  private gpuWaitStart: number | undefined;
  private eventDue: number | undefined;

  constructor(private readonly options: Options) {}

  /**
   * Something happened that can break the window's surface. Graphics events use the default
   * delay and start a new GPU recovery period. Quick requests never shorten a pending wait.
   */
  request(reason: string, delay?: number): void {
    const now = Date.now();
    if (delay === undefined) this.gpuWaitStart = undefined;
    this.pending = reason;
    this.eventDue = Math.max(now + (delay ?? HUD_EVENT_REFRESH_DELAY_MS), this.eventDue ?? 0);
    this.schedule(this.eventDue - now);
  }

  /** The HUD emptied: process any queued refresh without bypassing its recovery deadline. */
  idle(): void {
    if (this.pending) this.fire();
    else this.restartIdleTimer();
  }

  /** The HUD is on screen, so this is not idle time. */
  busy(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  dispose(): void {
    clearTimeout(this.eventTimer);
    clearTimeout(this.idleTimer);
    this.eventTimer = undefined;
    this.idleTimer = undefined;
    this.pending = undefined;
    this.gpuWaitStart = undefined;
    this.eventDue = undefined;
  }

  private schedule(delay: number): void {
    clearTimeout(this.eventTimer);
    this.eventTimer = setTimeout(() => {
      this.eventTimer = undefined;
      this.fire();
    }, delay);
  }

  private fire(): void {
    const reason = this.pending;
    if (!reason || !this.options.isIdle()) return;

    const now = Date.now();
    if (this.eventDue !== undefined && now < this.eventDue) {
      this.schedule(this.eventDue - now);
      return;
    }
    this.eventDue = undefined;

    let forced = false;
    if (this.options.gpuSettled && !this.options.gpuSettled()) {
      if (this.gpuWaitStart === undefined) {
        this.gpuWaitStart = now;
        this.options.onWaitForGpu?.(reason);
      }
      if (now - this.gpuWaitStart < HUD_GPU_MAX_WAIT_MS) {
        this.schedule(Math.min(HUD_GPU_RECHECK_MS, this.gpuWaitStart + HUD_GPU_MAX_WAIT_MS - now));
        return;
      }
      forced = true;
    }

    clearTimeout(this.eventTimer);
    this.eventTimer = undefined;
    this.pending = undefined;
    this.gpuWaitStart = undefined;
    this.options.refresh(reason, forced);
    this.restartIdleTimer();
  }

  private restartIdleTimer(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      this.pending ??= 'idle';
      this.fire();
    }, HUD_IDLE_REFRESH_MS);
  }
}

/** The fields of Electron's `ProcessMetric` the GPU check reads. */
export interface ProcessInfo {
  type: string;
  creationTime: number;
}

/** Whether a GPU process is running and has been for at least `settleMs`. */
export function gpuProcessSettled(metrics: ProcessInfo[], now: number, settleMs = HUD_GPU_SETTLE_MS): boolean {
  return metrics.some(metric => metric.type === 'GPU' && now - metric.creationTime >= settleMs);
}
