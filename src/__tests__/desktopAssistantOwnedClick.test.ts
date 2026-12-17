import { expect, it, vi } from 'vitest';
import { createDesktopAssistantOwnedClick } from '../../electron/desktopAssistantOwnedClick';

const stamp = '10,20,44,55|42,7,-2';
const signal = new AbortController().signal;

it('resolves the owned Settings button, then invokes only once with the same identity and bounds', async () => {
  const probe = vi.fn(async (_id, mode) => mode === 'invoke' ? 'invoked' : stamp);
  const click = createDesktopAssistantOwnedClick(() => '123', { foreground: () => '123', probe });
  const target = await click.inspect(() => true, signal);
  expect(target).toMatchObject({ hwnd: '123', left: 10, top: 20 });
  expect(probe).toHaveBeenCalledExactlyOnceWith('123', 'inspect', signal);
  expect(await click.activate(target!, () => true, signal)).toBe(true);
  expect(probe).toHaveBeenLastCalledWith('123', 'invoke', signal, stamp);
  expect(await click.activate(target!, () => true, signal)).toBe(false);
  expect(probe).toHaveBeenCalledTimes(3);
});

it.each(['20,20,44,55|42,7,-2', '10,20,44,55|99,7,-2', ''])('blocks changed geometry, identity or ambiguous lookup: %j', async resolved => {
  const probe = vi.fn().mockResolvedValueOnce(stamp).mockResolvedValueOnce(resolved);
  const click = createDesktopAssistantOwnedClick(() => '123', { foreground: () => '123', probe });
  const target = await click.inspect(() => true, signal);
  expect(await click.activate(target!, () => true, signal)).toBe(false);
  expect(probe).toHaveBeenCalledTimes(2);
});

it('fails closed for foreign foreground, a stale turn, or a candidate not minted by the resolver', async () => {
  let fg = '567';
  const probe = vi.fn().mockResolvedValue(stamp);
  const click = createDesktopAssistantOwnedClick(() => '123', { foreground: () => fg, probe });
  expect(await click.inspect(() => true, signal)).toBeUndefined();
  expect(probe).not.toHaveBeenCalled();
  fg = '123';
  const target = await click.inspect(() => true, signal);
  expect(await click.activate({ ...target! }, () => true, signal)).toBe(false);
  fg = '567';
  expect(await click.activate(target!, () => true, signal)).toBe(false);
  expect(probe).toHaveBeenCalledOnce();
});
