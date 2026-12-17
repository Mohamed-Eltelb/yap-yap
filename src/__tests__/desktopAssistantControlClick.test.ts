import { expect, it, vi } from 'vitest';
import { createDesktopAssistantControlClick } from '../../electron/desktopAssistantControlClick';

const stamp = '94,60,135,100|42,7,-2|invoke';
const found = `${stamp}\nReload\nRouter - Comet`;
const signal = new AbortController().signal;

it('finds one named control, then clicks it once after re-checking identity, bounds and pattern', async () => {
  const probe = vi.fn(async (_hwnd: string, _label: string, phase: string) => phase === 'invoke' ? 'invoked' : found);
  const click = createDesktopAssistantControlClick({ foreground: () => '55', probe });
  const target = await click.inspect('55', 'reload button', () => true, signal);
  expect(target).toMatchObject({ hwnd: '55', name: 'Reload', window: 'Router - Comet', left: 94, bottom: 100 });
  expect(await click.activate(target!, () => true, signal)).toBe(true);
  expect(probe).toHaveBeenLastCalledWith('55', 'reload button', 'invoke', signal, stamp);
  // One approval, one click.
  expect(await click.activate(target!, () => true, signal)).toBe(false);
  expect(probe).toHaveBeenCalledTimes(3);
});

it.each([
  ['moved', `95,60,135,100|42,7,-2|invoke\nReload\nRouter`],
  ['replaced', `94,60,135,100|43,7,-2|invoke\nReload\nRouter`],
  ['gone', ''],
])('does not click a control that %s after approval', async (_case, again) => {
  const probe = vi.fn().mockResolvedValueOnce(found).mockResolvedValueOnce(again);
  const click = createDesktopAssistantControlClick({ foreground: () => '55', probe });
  const target = await click.inspect('55', 'Reload', () => true, signal);
  expect(await click.activate(target!, () => true, signal)).toBe(false);
  expect(probe).not.toHaveBeenCalledWith('55', 'Reload', 'invoke', signal, stamp);
});

it('refuses risky labels and controls whose real name is risky, and never acts on a background window', async () => {
  const probe = vi.fn().mockResolvedValue(`${stamp}\nDelete account\nMail`);
  let foreground = '55';
  const click = createDesktopAssistantControlClick({ foreground: () => foreground, probe });
  expect(await click.inspect('55', 'Send', () => true, signal)).toBeUndefined();
  expect(probe).not.toHaveBeenCalled();
  expect(await click.inspect('55', 'Account', () => true, signal)).toBeUndefined();
  probe.mockResolvedValue(`${stamp}\nOK\nDelete this file?`);
  expect(await click.inspect('55', 'OK', () => true, signal)).toBeUndefined();
  probe.mockResolvedValue(found);
  foreground = '77';
  expect(await click.inspect('55', 'Reload', () => true, signal)).toBeUndefined();
  foreground = '55';
  const target = await click.inspect('55', 'Reload', () => true, signal);
  foreground = '77';
  expect(await click.activate(target!, () => true, signal)).toBe(false);
  expect(await click.activate({ ...target! }, () => true, signal)).toBe(false);
});

it('reports a real mouse click as done, and anything else as not done', async () => {
  for (const [result, expected] of [['clicked', true], ['invoked', true], ['', false], ['clicked twice', false]] as const) {
    const probe = vi.fn(async (_hwnd: string, _label: string, phase: string) => phase === 'invoke' ? result : found);
    const click = createDesktopAssistantControlClick({ foreground: () => '55', probe });
    const target = await click.inspect('55', 'Reload', () => true, signal);
    expect(await click.activate(target!, () => true, signal)).toBe(expected);
  }
});
