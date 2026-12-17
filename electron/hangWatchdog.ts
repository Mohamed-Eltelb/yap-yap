import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { HEARTBEAT_MS, replacedPid, type WatchdogData } from './hangWatchdogWorker';

/** Whether process `pid` is still running. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * When the watchdog restarted the app, waits (up to `timeoutMs`) for the frozen process to be
 * gone, since it still holds the single-instance lock until it exits. Blocks: call before the lock.
 */
export function waitForReplacedProcess(argv: string[], timeoutMs = 30_000, alive = processAlive): void {
  const pid = replacedPid(argv);
  if (pid === undefined || pid === process.pid) return;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const end = Date.now() + timeoutMs;
  while (alive(pid) && Date.now() < end) Atomics.wait(sleeper, 0, 0, 100);
}

interface WatchdogOptions {
  /** The executable to start again, and its arguments. */
  exe: string;
  args: string[];
  /** Folder for watchdog.log and the restart history. */
  logDir: string;
  stateFile: string;
  onError(error: unknown): void;
}

/**
 * Starts the thread that restarts the app if the main thread freezes (see hangWatchdogWorker.ts).
 * The worker is loaded from its source text, which works from inside the app's asar archive.
 * Returns a function that stops it, for quitting.
 */
export function startHangWatchdog(options: WatchdogOptions): () => void {
  const heartbeat = new SharedArrayBuffer(4);
  const beats = new Int32Array(heartbeat);
  const timer = setInterval(() => Atomics.add(beats, 0, 1), HEARTBEAT_MS);
  let worker: Worker | undefined;
  try {
    fs.mkdirSync(options.logDir, { recursive: true });
    const data: WatchdogData = {
      yapYapHangWatchdog: true,
      heartbeat,
      pid: process.pid,
      exe: options.exe,
      args: options.args,
      logFile: path.join(options.logDir, 'watchdog.log'),
      stateFile: options.stateFile,
    };
    const source = fs.readFileSync(path.join(__dirname, 'hangWatchdogWorker.js'), 'utf8');
    worker = new Worker(source, { eval: true, workerData: data });
    worker.unref();
    worker.on('error', options.onError);
  } catch (error) {
    options.onError(error);
  }
  return () => {
    clearInterval(timer);
    void worker?.terminate();
    worker = undefined;
  };
}
