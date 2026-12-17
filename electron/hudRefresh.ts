/**
 * On Windows the HUD window stays on screen, transparent, for as long as the app runs. After
 * hours of that its drawing surface can stop reaching the screen: the page keeps rendering, but
 * nothing shows, and moving, resizing or re-showing the window does not bring it back. A new
 * window always draws. So the HUD window is replaced, while nothing is showing, after events
 * that can break its surface (sleep, unlock, display changes, a GPU restart) and after every long
 * idle stretch, since the trigger is not always known.
 *
 * A driver update resets the displays several times over tens of seconds, so a replacement waits
 * until a burst of display events has stopped and replaces the window once.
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

interface Options {
  /** Replaces the HUD window. Only called while `isIdle()`. */
  refresh(reason: string): void;
  /** Nothing is on the HUD and no pill is shrinking out. */
  isIdle(): boolean;
}

export class HudRefresher {
  private eventTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private pending: string | undefined;
  private eventDue: number | undefined;

  constructor(private readonly options: Options) {}

  /**
   * Something happened that can break the window's surface. Display events use the default
   * delay. Quick requests never shorten a pending wait.
   */
  request(reason: string, delay = HUD_EVENT_REFRESH_DELAY_MS): void {
    const now = Date.now();
    this.pending = reason;
    this.eventDue = Math.max(now + delay, this.eventDue ?? 0);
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

    clearTimeout(this.eventTimer);
    this.eventTimer = undefined;
    this.pending = undefined;
    this.options.refresh(reason);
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

