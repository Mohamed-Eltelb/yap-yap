/**
 * Runs on its own thread (see hangWatchdog.ts) and restarts the app when the main thread stops
 * answering. A frozen main thread leaves Yap Yap in the tray with no shortcuts and no window, and
 * nothing in it can notice, so this thread watches a counter the main thread bumps every second.
 *
 * It is loaded from its source text, so it must not import anything but Node built-ins.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { workerData } from 'node:worker_threads';

/** How often the main thread bumps the heartbeat. */
export const HEARTBEAT_MS = 1000;
/** How often the watchdog looks at the heartbeat. */
export const CHECK_MS = 5000;
/** How long the heartbeat may stand still before the app is restarted. */
export const HANG_MS = 45_000;
/** At most `MAX_RELAUNCHES` automatic restarts in this window, so a hang at startup cannot loop. */
export const RELAUNCH_WINDOW_MS = 10 * 60_000;
export const MAX_RELAUNCHES = 2;

export type Verdict = 'ok' | 'suspended' | 'hung';

/** Decides from the heartbeat whether the main thread is stuck. */
export class HangDetector {
  private lastBeat: number | undefined;
  private lastChange: number;
  private lastCheck: number;

  constructor(now: number, private readonly hangMs: number, private readonly checkMs: number) {
    this.lastChange = now;
    this.lastCheck = now;
  }

  /** How long the heartbeat has stood still. */
  stalledFor(now: number): number {
    return now - this.lastChange;
  }

  check(now: number, beat: number): Verdict {
    const gap = now - this.lastCheck;
    this.lastCheck = now;
    // This thread's own timer ran far late: the computer slept, so the main thread did too.
    if (gap > this.checkMs * 3) {
      this.lastBeat = beat;
      this.lastChange = now;
      return 'suspended';
    }
    if (beat !== this.lastBeat) {
      this.lastBeat = beat;
      this.lastChange = now;
      return 'ok';
    }
    return now - this.lastChange >= this.hangMs ? 'hung' : 'ok';
  }
}

/** Whether another automatic restart is allowed, and the restart times to keep. */
export function allowRelaunch(history: number[], now: number, windowMs: number, max: number): { allowed: boolean; history: number[] } {
  const recent = history.filter(time => time <= now && now - time < windowMs);
  if (recent.length >= max) return { allowed: false, history: recent };
  return { allowed: true, history: [...recent, now] };
}

/**
 * Passed to the new instance with the frozen process's id. The new instance waits for that
 * process to exit before taking the single-instance lock (see waitForReplacedProcess).
 */
export const REPLACE_PID_FLAG = '--replace-pid=';

/** The process a relaunched instance replaces, from its command line. */
export function replacedPid(argv: string[]): number | undefined {
  const arg = argv.find(value => value.startsWith(REPLACE_PID_FLAG));
  const pid = arg ? Number(arg.slice(REPLACE_PID_FLAG.length)) : NaN;
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/** The arguments for the instance that replaces process `pid`. */
export function relaunchArgs(args: string[], pid: number): string[] {
  return [...args, `${REPLACE_PID_FLAG}${pid}`];
}

export interface WatchdogData {
  yapYapHangWatchdog: true;
  heartbeat: SharedArrayBuffer;
  pid: number;
  exe: string;
  args: string[];
  logFile: string;
  stateFile: string;
  /** Shorter waits, for testing. */
  hangMs?: number;
  checkMs?: number;
}

function run(data: WatchdogData): void {
  const beats = new Int32Array(data.heartbeat);
  const detector = new HangDetector(Date.now(), data.hangMs ?? HANG_MS, data.checkMs ?? CHECK_MS);
  const log = (message: string) => {
    try {
      fs.appendFileSync(data.logFile, `${new Date().toISOString()} ${message}\n`);
    } catch {
      // Logging is best effort.
    }
  };
  const readHistory = (): number[] => {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(data.stateFile, 'utf8'));
      return Array.isArray(parsed) ? parsed.filter((time): time is number => typeof time === 'number') : [];
    } catch {
      return [];
    }
  };

  const timer = setInterval(() => {
    const now = Date.now();
    const verdict = detector.check(now, Atomics.load(beats, 0));
    if (verdict !== 'hung') return;
    clearInterval(timer);
    const stalled = Math.round(detector.stalledFor(now) / 1000);
    const { allowed, history } = allowRelaunch(readHistory(), now, RELAUNCH_WINDOW_MS, MAX_RELAUNCHES);
    try {
      fs.writeFileSync(data.stateFile, JSON.stringify(history));
    } catch {
      // Without the file the cap only holds for this run.
    }
    if (allowed) {
      log(`WARN  Main process stopped responding for ${stalled}s: restarting the app`);
      try {
        // Started straight from here, detached, since a child that is not detached dies with this
        // process, and a detached console helper does not run at all from Electron.
        spawn(data.exe, relaunchArgs(data.args, data.pid), { detached: true, stdio: 'ignore' }).unref();
      } catch (error) {
        log(`ERROR Could not start the app again: ${String(error)}`);
      }
    } else {
      log(`WARN  Main process stopped responding for ${stalled}s: quitting without a restart (restarted ${MAX_RELAUNCHES} times recently)`);
    }
    process.kill(data.pid, 'SIGKILL');
  }, data.checkMs ?? CHECK_MS);
}

const data = workerData as Partial<WatchdogData> | null | undefined;
if (data?.yapYapHangWatchdog) run(data as WatchdogData);
