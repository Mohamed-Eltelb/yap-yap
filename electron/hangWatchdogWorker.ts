/**
 * Runs on its own thread (see hangWatchdog.ts) and restarts the app when the main thread stops
 * answering. A frozen main thread leaves Yap Yap in the tray with no shortcuts and no window, and
 * nothing in it can notice, so this thread watches a counter the main thread bumps every second.
 *
 * It is loaded from its source text, so it must not import anything but Node built-ins.
 */
import { spawn, type ChildProcess } from 'node:child_process';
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

/** Tries per restart-history read or write, when the file is briefly locked or out of handles. */
export const HISTORY_ATTEMPTS = 3;
/** The wait between those tries. */
export const HISTORY_RETRY_MS = 250;
/**
 * File errors that usually clear by themselves on Windows: antivirus, backup or indexing tools
 * holding the file, or a brief shortage of file handles. Anything else fails at once.
 */
const TRANSIENT_FILE_ERRORS = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE']);

export function isTransientFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && TRANSIENT_FILE_ERRORS.has(code);
}

interface RecoveryActions {
  readState(): string;
  saveState(contents: string): void;
  spawnReplacement(): Pick<ChildProcess, 'once' | 'unref'>;
  terminate(): void;
  log(message: string): void;
  /** Waits between history retries. Defaults to a timer. */
  sleep?(ms: number): Promise<void>;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Runs a history file operation, retrying transient file errors a bounded number of times. */
async function withFileRetry<T>(what: string, operation: () => T, actions: RecoveryActions): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return operation();
    } catch (error) {
      if (!isTransientFileError(error) || attempt >= HISTORY_ATTEMPTS) throw error;
      actions.log(`WARN  Could not ${what} the restart history (${String(error)}); trying again`);
      await (actions.sleep ?? wait)(HISTORY_RETRY_MS);
    }
  }
}

async function readRelaunchHistory(actions: RecoveryActions): Promise<number[]> {
  let contents: string;
  try {
    contents = await withFileRetry('read', actions.readState, actions);
  } catch (error) {
    // A first run has no restart record. Any other read failure leaves the budget unknown.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  // Corrupt content is not retried: the file is replaced by rename, so a read never sees half a write.
  const history: unknown = JSON.parse(contents);
  if (!Array.isArray(history) || !history.every(time => Number.isSafeInteger(time) && time >= 0)) {
    throw new Error('Invalid restart history');
  }
  return history;
}

/**
 * Persists a restart attempt before launching. If the history can't be read, is corrupt, or can't
 * be saved after the retries, the restart budget is unknown: it neither launches nor kills.
 */
export async function recoverFromHang(stalled: number, now: number, actions: RecoveryActions): Promise<void> {
  let allowed: boolean;
  try {
    const decision = allowRelaunch(await readRelaunchHistory(actions), now, RELAUNCH_WINDOW_MS, MAX_RELAUNCHES);
    allowed = decision.allowed;
    const contents = JSON.stringify(decision.history);
    if (allowed) await withFileRetry('save', () => actions.saveState(contents), actions);
  } catch (error) {
    actions.log(`ERROR Could not record the watchdog restart budget: ${String(error)}; leaving the app running`);
    return;
  }
  if (allowed) {
    actions.log(`WARN  Main process stopped responding for ${stalled}s: starting a replacement`);
    try {
      const child = actions.spawnReplacement();
      // A failed OS launch can emit 'error' asynchronously instead of throwing from spawn().
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', resolve);
      });
      child.unref();
    } catch (error) {
      actions.log(`ERROR Could not start the app again: ${String(error)}; leaving the app running`);
      return;
    }
    actions.log('WARN  Replacement process started; stopping the frozen process');
  } else {
    actions.log(`WARN  Main process stopped responding for ${stalled}s: quitting without a restart (restarted ${MAX_RELAUNCHES} times recently)`);
  }
  try {
    actions.terminate();
  } catch (error) {
    actions.log(`ERROR Could not stop the frozen process: ${String(error)}`);
  }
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

  const saveState = (contents: string) => {
    const temporary = `${data.stateFile}.${data.pid}.tmp`;
    try {
      // Keep the previous record intact if writing the new one fails partway through.
      fs.writeFileSync(temporary, contents, 'utf8');
      fs.renameSync(temporary, data.stateFile);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch { /* Best-effort cleanup. */ }
      throw error;
    }
  };

  const timer = setInterval(() => {
    const now = Date.now();
    const verdict = detector.check(now, Atomics.load(beats, 0));
    if (verdict !== 'hung') return;
    clearInterval(timer);
    const stalled = Math.round(detector.stalledFor(now) / 1000);
    void recoverFromHang(stalled, now, {
      readState: () => fs.readFileSync(data.stateFile, 'utf8'),
      saveState,
      // Keep the replacement alive after the frozen process is terminated.
      spawnReplacement: () => spawn(data.exe, relaunchArgs(data.args, data.pid), { detached: true, stdio: 'ignore' }),
      terminate: () => process.kill(data.pid, 'SIGKILL'),
      log,
    });
  }, data.checkMs ?? CHECK_MS);
}

const data = workerData as Partial<WatchdogData> | null | undefined;
if (data?.yapYapHangWatchdog) run(data as WatchdogData);
