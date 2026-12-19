// The exchange between Yap Yap and its running script: the script says READY, and only a yes given in time lets it go on.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), spawn }));
vi.mock('../../electron/desktopAssistantWindowsInventory', () => ({ desktopAssistantPowerShell: () => 'C:\\Windows\\powershell.exe' }));
import { agentInputSettled, runAgentScript } from '../../electron/desktopAssistantAgentDriver';

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  /** Everything sent after the script itself. */
  said: string[] = [];
  ended = false;
  killed = false;
  stdin = Object.assign(new EventEmitter(), {
    destroyed: false,
    write: (text: string) => { if (text.length < 100) this.said.push(text); return true; },
    end: () => { this.ended = true; },
    destroy: () => { this.stdin.destroyed = true; },
  });
  kill() { this.killed = true; }
  print(text: string) { this.stdout.emit('data', Buffer.from(text)); }
  close() { this.emit('close', 0); }
}

let child: FakeChild;
beforeEach(() => {
  child = new FakeChild();
  spawn.mockReset().mockImplementation(() => child);
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function start(onReady?: () => boolean | Promise<boolean>) {
  const stop = new AbortController();
  return { stop, output: runAgentScript('click_at', {}, stop.signal, onReady) };
}
function later() {
  let answer!: (yes: boolean) => void;
  const onReady = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
  return { onReady, answer: (yes: boolean) => answer(yes) };
}

it('says go only after READY and a yes, once', async () => {
  const onReady = vi.fn(() => true);
  const { output } = start(onReady);
  await settle();
  child.print('REA');
  await settle();
  expect(onReady).not.toHaveBeenCalled();
  expect(child.said).toEqual([]);
  child.print('DY\r\n');
  await settle();
  expect(onReady).toHaveBeenCalledOnce();
  expect(child.said).toEqual(['G']);
  child.print('DOWN\r\nUP\r\nOK 1,2\r\n');
  await settle();
  child.close();
  expect(await output).toBe('READY\r\nDOWN\r\nUP\r\nOK 1,2');
  expect(onReady).toHaveBeenCalledOnce();
  expect(child.said).toEqual(['G']);
});

it.each([
  ['a no', () => false],
  ['a failing check', () => Promise.reject(new Error('gone'))],
  ['nobody to ask', undefined],
  ['something that is not a plain yes', () => 'yes' as unknown as boolean],
])('closes the input and never says go after %s', async (_name, onReady) => {
  const { output } = start(onReady);
  child.print('READY\n');
  await settle();
  expect(child.said).toEqual([]);
  expect(child.ended).toBe(true);
  child.print('CANCELLED\n');
  child.close();
  expect(await output).toBe('READY\nCANCELLED');
});

it('never says go after a stop, also when the yes comes later', async () => {
  const check = later();
  const { stop, output } = start(check.onReady);
  child.print('READY\n');
  stop.abort();
  expect(child.killed).toBe(true);
  expect(child.stdin.destroyed).toBe(true);
  check.answer(true);
  await settle();
  expect(child.said).toEqual([]);
  child.close();
  await output;
});

it('never says go when the check finishes after the script gave up or ended', async () => {
  const slow = later();
  const first = start(slow.onReady);
  child.print('READY\n');
  child.print('LATE\n');
  slow.answer(true);
  await settle();
  expect(child.said).toEqual([]);
  child.close();
  expect(await first.output).toBe('READY\nLATE');

  child = new FakeChild();
  const slower = later();
  const second = start(slower.onReady);
  child.print('READY\n');
  child.close();
  expect(await second.output).toBe('READY');
  slower.answer(true);
  await settle();
  expect(child.said).toEqual([]);
});

afterEach(() => { vi.useRealTimers(); });
it('lets a click reach its release before it ends the script', async () => {
  vi.useFakeTimers();
  const { stop, output } = start(() => true);
  child.print('READY\n');
  child.print('DOWN\n');
  stop.abort();
  // Its input closes at once, so it starts nothing else.
  expect(child.stdin.destroyed).toBe(true);
  expect(child.killed).toBe(false);
  await vi.advanceTimersByTimeAsync(60);
  child.print('UP\nOK 1,2\n');
  child.close();
  expect(await output).toBe('READY\nDOWN\nUP\nOK 1,2');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(child.killed).toBe(false);
});

it('does not wait for a release for long, and not at all when no button is down', async () => {
  vi.useFakeTimers();
  const stuck = start();
  child.print('DOWN right\r\n');
  stuck.stop.abort();
  await vi.advanceTimersByTimeAsync(499);
  expect(child.killed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(child.killed).toBe(true);
  child.close();
  await stuck.output;

  child = new FakeChild();
  const released = start();
  child.print('DOWN\nUP\n');
  released.stop.abort();
  expect(child.killed).toBe(true);
});

it('can be waited for when the app quits, for as long as a script still runs', async () => {
  vi.useFakeTimers();
  const { stop, output } = start();
  child.print('DOWN\n');
  stop.abort();
  let settled = false;
  void agentInputSettled().then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toBe(false);
  child.print('UP\n');
  child.close();
  await output;
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(true);
  await agentInputSettled();
});

it('starts nothing once stopped', async () => {
  const stopped = AbortSignal.abort();
  expect(await runAgentScript('click', {}, stopped)).toBe('');
  expect(spawn).not.toHaveBeenCalled();
});
