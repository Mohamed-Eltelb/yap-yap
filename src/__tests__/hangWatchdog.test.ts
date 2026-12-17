import { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { waitForReplacedProcess } from '../../electron/hangWatchdog';
import {
  allowRelaunch,
  HangDetector,
  HISTORY_ATTEMPTS,
  HISTORY_RETRY_MS,
  MAX_RELAUNCHES,
  RELAUNCH_WINDOW_MS,
  recoverFromHang,
  relaunchArgs,
  replacedPid,
} from '../../electron/hangWatchdogWorker';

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

function recoveryFixture(state = '[]') {
  const child = new ChildProcess();
  vi.spyOn(child, 'unref').mockImplementation(() => {});
  return {
    child,
    actions: {
      readState: vi.fn(() => state),
      saveState: vi.fn(),
      spawnReplacement: vi.fn(() => child),
      terminate: vi.fn(),
      log: vi.fn(),
      sleep: vi.fn(async (_ms: number) => {}),
    },
  };
}

it('records the first attempt and starts the replacement before terminating the frozen process', async () => {
  const { child, actions } = recoveryFixture();
  actions.readState.mockImplementation(() => { throw Object.assign(new Error('Missing'), { code: 'ENOENT' }); });
  const recovery = recoverFromHang(45, 45_000, actions);
  await vi.waitFor(() => expect(actions.spawnReplacement).toHaveBeenCalled());
  expect(actions.saveState).toHaveBeenCalledWith('[45000]');
  expect(actions.saveState.mock.invocationCallOrder[0]).toBeLessThan(actions.spawnReplacement.mock.invocationCallOrder[0]);
  expect(actions.terminate).not.toHaveBeenCalled();
  child.emit('spawn');
  await recovery;
  expect(child.unref).toHaveBeenCalledOnce();
  expect(actions.terminate).toHaveBeenCalledOnce();
});

it('does not relaunch or terminate across hangs when the attempt cannot be persisted', async () => {
  for (let hang = 1; hang <= 4; hang++) {
    const { actions } = recoveryFixture();
    actions.saveState.mockImplementation(() => { throw new Error('EROFS'); });
    await recoverFromHang(45, 45_000 * hang, actions);
    expect(actions.spawnReplacement).not.toHaveBeenCalled();
    expect(actions.terminate).not.toHaveBeenCalled();
    expect(actions.log).toHaveBeenCalledWith(expect.stringContaining('restart budget'));
  }
});

it.each(['invalid JSON', '[45000, "90000"]'])('leaves the app running if history is corrupt: %s', async state => {
  const { actions } = recoveryFixture(state);
  await recoverFromHang(45, 100_000, actions);
  expect(actions.saveState).not.toHaveBeenCalled();
  expect(actions.spawnReplacement).not.toHaveBeenCalled();
  expect(actions.terminate).not.toHaveBeenCalled();
});

it('does not assume an empty budget when existing history cannot be read', async () => {
  const { actions } = recoveryFixture();
  actions.readState.mockImplementation(() => { throw Object.assign(new Error('Denied'), { code: 'EACCES' }); });
  await recoverFromHang(45, 45_000, actions);
  expect(actions.saveState).not.toHaveBeenCalled();
  expect(actions.spawnReplacement).not.toHaveBeenCalled();
  expect(actions.terminate).not.toHaveBeenCalled();
});

it('keeps the original if starting the replacement throws', async () => {
  const { actions } = recoveryFixture();
  actions.spawnReplacement.mockImplementation(() => { throw new Error('Launch failed'); });
  await recoverFromHang(45, 45_000, actions);
  expect(actions.terminate).not.toHaveBeenCalled();
  expect(actions.log).toHaveBeenCalledWith(expect.stringContaining('Could not start'));
});

it('keeps the original if the OS reports an asynchronous launch error', async () => {
  const { child, actions } = recoveryFixture();
  const recovery = recoverFromHang(45, 45_000, actions);
  await vi.waitFor(() => expect(actions.spawnReplacement).toHaveBeenCalled());
  child.emit('error', new Error('Launch failed'));
  await recovery;
  expect(child.unref).not.toHaveBeenCalled();
  expect(actions.terminate).not.toHaveBeenCalled();
  expect(actions.log).toHaveBeenCalledWith(expect.stringContaining('Could not start'));
});

it('does not attempt another launch when the stored budget is exhausted', async () => {
  const { actions } = recoveryFixture('[45000,90000]');
  await recoverFromHang(45, 135_000, actions);
  expect(actions.saveState).not.toHaveBeenCalled();
  expect(actions.spawnReplacement).not.toHaveBeenCalled();
  expect(actions.terminate).toHaveBeenCalledOnce();
});


/** An error with a Node file error code. */
const fileError = (code: string) => Object.assign(new Error(code), { code });

/** Fails the first `failures` calls with `code`, then runs `then`. */
function flaky<A extends unknown[], T>(failures: number, code: string, then: (...args: A) => T) {
  let calls = 0;
  return (...args: A) => {
    if (calls++ < failures) throw fileError(code);
    return then(...args);
  };
}

/** A fixture whose replacement reports a successful launch. */
function launchingFixture(state = '[]') {
  const fixture = recoveryFixture(state);
  fixture.actions.spawnReplacement.mockImplementation(() => {
    queueMicrotask(() => fixture.child.emit('spawn'));
    return fixture.child;
  });
  return fixture;
}

it('retries a briefly locked history read, then restarts', async () => {
  const { actions } = launchingFixture();
  actions.readState.mockImplementation(flaky(HISTORY_ATTEMPTS - 1, 'EBUSY', () => '[]'));
  await recoverFromHang(45, 45_000, actions);
  expect(actions.readState).toHaveBeenCalledTimes(HISTORY_ATTEMPTS);
  expect(actions.sleep).toHaveBeenCalledTimes(HISTORY_ATTEMPTS - 1);
  expect(actions.sleep).toHaveBeenCalledWith(HISTORY_RETRY_MS);
  expect(actions.saveState).toHaveBeenCalledExactlyOnceWith('[45000]');
  expect(actions.spawnReplacement).toHaveBeenCalledOnce();
  expect(actions.terminate).toHaveBeenCalledOnce();
});

it('retries a briefly locked history save, then restarts', async () => {
  const { actions } = launchingFixture();
  actions.saveState.mockImplementation(flaky(1, 'EPERM', () => {}));
  await recoverFromHang(45, 45_000, actions);
  expect(actions.saveState).toHaveBeenCalledTimes(2);
  expect(actions.saveState).toHaveBeenNthCalledWith(2, '[45000]');
  expect(actions.saveState.mock.invocationCallOrder[1]).toBeLessThan(actions.spawnReplacement.mock.invocationCallOrder[0]);
  expect(actions.terminate).toHaveBeenCalledOnce();
});

it.each(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE'])('fails closed when the history read stays locked: %s', async code => {
  const { actions } = launchingFixture();
  actions.readState.mockImplementation(() => { throw fileError(code); });
  await recoverFromHang(45, 45_000, actions);
  expect(actions.readState).toHaveBeenCalledTimes(HISTORY_ATTEMPTS);
  expect(actions.saveState).not.toHaveBeenCalled();
  expect(actions.spawnReplacement).not.toHaveBeenCalled();
  expect(actions.terminate).not.toHaveBeenCalled();
});

it('fails closed when the history save stays locked', async () => {
  const { actions } = launchingFixture();
  actions.saveState.mockImplementation(() => { throw fileError('EBUSY'); });
  await recoverFromHang(45, 45_000, actions);
  expect(actions.saveState).toHaveBeenCalledTimes(HISTORY_ATTEMPTS);
  expect(actions.spawnReplacement).not.toHaveBeenCalled();
  expect(actions.terminate).not.toHaveBeenCalled();
  expect(actions.log).toHaveBeenLastCalledWith(expect.stringContaining('leaving the app running'));
});

it('does not retry errors that will not clear by themselves', async () => {
  const save = launchingFixture();
  save.actions.saveState.mockImplementation(() => { throw fileError('ENOSPC'); });
  await recoverFromHang(45, 45_000, save.actions);
  expect(save.actions.saveState).toHaveBeenCalledOnce();
  expect(save.actions.sleep).not.toHaveBeenCalled();
  expect(save.actions.spawnReplacement).not.toHaveBeenCalled();
  expect(save.actions.terminate).not.toHaveBeenCalled();

  const corrupt = launchingFixture('[45000,');
  await recoverFromHang(45, 100_000, corrupt.actions);
  expect(corrupt.actions.readState).toHaveBeenCalledOnce();
  expect(corrupt.actions.sleep).not.toHaveBeenCalled();
  expect(corrupt.actions.spawnReplacement).not.toHaveBeenCalled();
  expect(corrupt.actions.terminate).not.toHaveBeenCalled();
});

it('keeps the restart cap through transient and persistent history failures', async () => {
  // One history file shared by every hang, all within one window.
  let stored = '[]';
  let spawns = 0;
  const hang = async (now: number, setup: (actions: ReturnType<typeof launchingFixture>['actions']) => void = () => {}) => {
    const { actions } = launchingFixture();
    actions.readState.mockImplementation(() => stored);
    actions.saveState.mockImplementation((contents: string) => { stored = contents; });
    setup(actions);
    await recoverFromHang(45, now, actions);
    spawns += actions.spawnReplacement.mock.calls.length;
    return actions;
  };

  // Restart 1, after a locked save.
  await hang(10_000, a => a.saveState.mockImplementation(flaky(1, 'EBUSY', (contents: string) => { stored = contents; })));
  // A save that never succeeds neither restarts nor uses up the budget.
  for (let i = 1; i <= 5; i++) await hang(10_000 + i * 1000, a => a.saveState.mockImplementation(() => { throw fileError('EBUSY'); }));
  // A read that never succeeds does not either.
  for (let i = 1; i <= 5; i++) await hang(20_000 + i * 1000, a => a.readState.mockImplementation(() => { throw fileError('EACCES'); }));
  expect(spawns).toBe(1);
  // Restart 2, after a locked read.
  await hang(30_000, a => a.readState.mockImplementation(flaky(2, 'EBUSY', () => stored)));
  expect(spawns).toBe(MAX_RELAUNCHES);

  // The budget is used up: more hangs, flaky or not, in the same window quit without a restart.
  for (let i = 1; i <= 5; i++) {
    const actions = await hang(40_000 + i * 1000, a => a.readState.mockImplementation(flaky(i % HISTORY_ATTEMPTS, 'EBUSY', () => stored)));
    expect(actions.terminate).toHaveBeenCalledOnce();
  }
  expect(spawns).toBe(MAX_RELAUNCHES);
  expect(JSON.parse(stored)).toEqual([10_000, 30_000]);

  // Once the window has passed, a restart is allowed again.
  await hang(10_000 + RELAUNCH_WINDOW_MS);
  expect(spawns).toBe(MAX_RELAUNCHES + 1);
});