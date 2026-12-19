import { expect, it, vi } from 'vitest';
import { createEscapeCancel } from '../../electron/escapeCancel';

function setup() {
  let press: (() => void) | undefined;
  const now = { hud: 'idle' as string | undefined, session: false, task: false };
  const did: string[] = [];
  const escape = createEscapeCancel({
    register: cb => { press = cb; return true; },
    unregister: () => { press = undefined; },
    hudStatus: () => now.hud,
    cancelHud: () => { did.push('dictation'); },
    assistant: () => ({
      isActive: () => now.session,
      stopTask: () => { if (!now.task) return false; now.task = false; did.push('task'); return true; },
      cancel: () => { now.session = false; did.push('session'); },
    }),
  });
  return { escape, now, did, taken: () => press !== undefined, press: () => press?.() };
}

it('takes Esc only while there is something to cancel', () => {
  const t = setup();
  t.escape.sync();
  expect(t.taken()).toBe(false);
  for (const hud of ['recording', 'processing', 'transform-picker']) { t.now.hud = hud; t.escape.sync(); expect(t.taken()).toBe(true); }
  t.now.hud = undefined;
  t.escape.sync();
  expect(t.taken()).toBe(false);
});

it('ends the task first, then the session', () => {
  const t = setup();
  t.now.session = t.now.task = true;
  t.escape.sync();
  t.press();
  expect(t.did).toEqual(['task']);
  t.press();
  expect(t.did).toEqual(['task', 'session']);
});

it('stops a running task before it cancels a dictation, and the dictation before the session', () => {
  const t = setup();
  Object.assign(t.now, { hud: 'recording', session: true, task: true });
  t.escape.sync();
  t.press();
  expect(t.did).toEqual(['task']);
  t.press();
  expect(t.did).toEqual(['task', 'dictation']);
  t.now.hud = 'idle';
  t.press();
  expect(t.did).toEqual(['task', 'dictation', 'session']);
});

it('gives Esc away while a task presses it, and takes it back', () => {
  const t = setup();
  t.now.session = true;
  t.escape.sync();
  t.escape.pause(true);
  expect(t.taken()).toBe(false);
  t.escape.sync();
  expect(t.taken()).toBe(false);
  t.escape.pause(false);
  expect(t.taken()).toBe(true);
});

it('registers again after every shortcut was released', () => {
  const register = vi.fn(() => true);
  const escape = createEscapeCancel({ register, unregister: vi.fn(), hudStatus: () => 'recording', cancelHud: vi.fn(), assistant: () => ({ isActive: () => false, stopTask: () => false, cancel: vi.fn() }) });
  escape.sync();
  escape.sync();
  expect(register).toHaveBeenCalledOnce();
  escape.released();
  escape.sync();
  expect(register).toHaveBeenCalledTimes(2);
});
