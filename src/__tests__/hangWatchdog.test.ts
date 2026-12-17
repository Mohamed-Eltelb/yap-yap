import { expect, it } from 'vitest';
import { waitForReplacedProcess } from '../../electron/hangWatchdog';
import { allowRelaunch, HangDetector, relaunchArgs, replacedPid } from '../../electron/hangWatchdogWorker';

const HANG = 45_000;
const CHECK = 5000;

/** Checks every CHECK ms from `start` until `end`, with the heartbeat from `beatAt`. */
function runChecks(detector: HangDetector, start: number, end: number, beatAt: (time: number) => number) {
  const verdicts: string[] = [];
  for (let time = start; time <= end; time += CHECK) verdicts.push(detector.check(time, beatAt(time)));
  return verdicts;
}

it('stays calm while the heartbeat keeps moving', () => {
  const detector = new HangDetector(0, HANG, CHECK);
  expect(runChecks(detector, CHECK, 10 * 60_000, time => time / 1000)).not.toContain('hung');
});

it('reports a hang once the heartbeat has stood still long enough', () => {
  const detector = new HangDetector(0, HANG, CHECK);
  runChecks(detector, CHECK, 20_000, time => time / 1000);
  const frozen = runChecks(detector, 25_000, 20_000 + HANG, () => 20);
  expect(frozen.slice(0, -1)).not.toContain('hung');
  expect(frozen.at(-1)).toBe('hung');
  expect(detector.stalledFor(20_000 + HANG)).toBe(HANG);
});

it('does not count a sleep as a hang', () => {
  const detector = new HangDetector(0, HANG, CHECK);
  runChecks(detector, CHECK, 20_000, time => time / 1000);
  // Two hours of sleep: the watchdog's own timer and the main thread both stopped.
  expect(detector.check(20_000 + 2 * 3600_000, 20)).toBe('suspended');
  expect(detector.check(20_000 + 2 * 3600_000 + CHECK, 21)).toBe('ok');
});

it('still reports a hang that starts right after waking from sleep', () => {
  const detector = new HangDetector(0, HANG, CHECK);
  const wake = 3600_000;
  expect(detector.check(wake, 5)).toBe('suspended');
  expect(runChecks(detector, wake + CHECK, wake + HANG, () => 5).at(-1)).toBe('hung');
});

it('caps automatic restarts so a hang at startup cannot loop', () => {
  const window = 10 * 60_000;
  let state = allowRelaunch([], 1000, window, 2);
  expect(state.allowed).toBe(true);
  state = allowRelaunch(state.history, 2000, window, 2);
  expect(state.allowed).toBe(true);
  state = allowRelaunch(state.history, 3000, window, 2);
  expect(state.allowed).toBe(false);
  expect(state.history).toEqual([1000, 2000]);
  // Old restarts age out.
  expect(allowRelaunch(state.history, 1000 + window, window, 2)).toEqual({ allowed: true, history: [2000, 1000 + window] });
});

it('tells the new instance which frozen process it replaces', () => {
  const args = relaunchArgs(['--hidden'], 4321);
  expect(args).toEqual(['--hidden', '--replace-pid=4321']);
  expect(replacedPid(['Yap Yap.exe', ...args])).toBe(4321);
  expect(replacedPid(['Yap Yap.exe', '--hidden'])).toBeUndefined();
  expect(replacedPid(['Yap Yap.exe', '--replace-pid=abc'])).toBeUndefined();
});

it('waits for the frozen process to exit before the new instance takes the lock', () => {
  let checks = 0;
  waitForReplacedProcess(['Yap Yap.exe', '--replace-pid=4321'], 5000, pid => {
    expect(pid).toBe(4321);
    return ++checks < 3;
  });
  expect(checks).toBe(3);
});

it('gives up waiting for a process that never exits', () => {
  const start = Date.now();
  waitForReplacedProcess(['--replace-pid=4321'], 300, () => true);
  expect(Date.now() - start).toBeGreaterThanOrEqual(250);
});

it('does not wait on a normal launch', () => {
  let checked = false;
  waitForReplacedProcess(['Yap Yap.exe', '--hidden'], 5000, () => (checked = true));
  expect(checked).toBe(false);
});