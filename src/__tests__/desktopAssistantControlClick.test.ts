import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { createDesktopAssistantControlClick, desktopAssistantClickScript } from '../../electron/desktopAssistantControlClick';
import { GLIDE_SCRIPT } from '../../electron/desktopAssistantGlideScript';
import { desktopAssistantPowerShell } from '../../electron/desktopAssistantWindowsInventory';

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
  for (const [result, expected] of [['clicked', true], ['invoked', true], ['', false], ['clicked twice', false],
    ['MOVED', false], ['CHANGED', false], ['WINDOW', false], ['covered', false]] as const) {
    const probe = vi.fn(async (_hwnd: string, _label: string, phase: string) => phase === 'invoke' ? result : found);
    const click = createDesktopAssistantControlClick({ foreground: () => '55', probe });
    const target = await click.inspect('55', 'Reload', () => true, signal);
    expect(await click.activate(target!, () => true, signal)).toBe(expected);
  }
});

it('uses the shared glide, and fits on a Windows command line', () => {
  expect(desktopAssistantClickScript).toContain(GLIDE_SCRIPT);
  // Nothing else may move or press the mouse.
  expect(desktopAssistantClickScript.replace(GLIDE_SCRIPT, '')).not.toMatch(/::(?:MoveTo|Button)\(/);
  expect(Buffer.from(desktopAssistantClickScript, 'utf16le').toString('base64').length).toBeLessThan(30_000);
});

// The real glide code over a pretend mouse: the class replaces the user32 calls, so nothing on this PC moves.
const pretendMouse = String.raw`
$ErrorActionPreference = 'Stop'
class YapYapDesk {
  static [int[]]$At = @(0, 0)
  static [int]$Moves = 0
  static [int]$NudgeAfterMove = -1
  static [int]$Wall = 100000
  static [string]$Pressed = ''
  static [int[]] Position() { return [YapYapDesk]::At }
  static [void] MoveTo([int]$x, [int]$y) {
    [YapYapDesk]::Moves++
    [YapYapDesk]::At = @([Math]::Min($x, [YapYapDesk]::Wall), $y)
  }
  static [void] Button([uint32]$flags) { [YapYapDesk]::Pressed += "$flags;" }
}
`;
const scenarios = String.raw`
function Start-Sleep { param([int]$Milliseconds)
  # The user's hand moves while the script waits after the given step.
  if ([YapYapDesk]::Moves -eq [YapYapDesk]::NudgeAfterMove) { [YapYapDesk]::At = @(([YapYapDesk]::At[0] + $script:nudge), [YapYapDesk]::At[1]); [YapYapDesk]::NudgeAfterMove = -1 }
}
function Show-Run([int]$after, [int]$by, [scriptblock]$check, [int]$wall = 100000) {
  [YapYapDesk]::At = @(-900, 40); [YapYapDesk]::Moves = 0; [YapYapDesk]::Pressed = ''; [YapYapDesk]::Wall = $wall
  [YapYapDesk]::NudgeAfterMove = $after; $script:nudge = $by
  $said = Invoke-YapYapGlideClick 600 -300 $check
  '{0}|{1}|{2}' -f $said, [YapYapDesk]::Moves, [YapYapDesk]::Pressed
}
Show-Run -1 0 { }
Show-Run 8 4 { }
Show-Run 8 3 { }
Show-Run 20 4 { }
Show-Run -1 0 { [YapYapDesk]::At = @(700, -300) }
Show-Run -1 0 { return 'CHANGED' }
Show-Run 20 9 { return 'covered' }
Show-Run -1 0 { } 500
`;

it.skipIf(process.platform !== 'win32')('never clicks once the mouse was moved or the check refuses', async () => {
  const encoded = Buffer.from(`${pretendMouse}${GLIDE_SCRIPT}${scenarios}`, 'utf16le').toString('base64');
  const { stdout } = await promisify(execFile)(desktopAssistantPowerShell()!, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true });
  expect(stdout.trim().split(/\r?\n/)).toEqual([
    'clicked|20|2;4;',
    'MOVED|8|', // moved during the glide
    'clicked|20|2;4;', // three pixels are a trembling hand
    'MOVED|20|', // moved while settling
    'MOVED|20|', // moved while the control was being checked
    'CHANGED|20|',
    'MOVED|20|', // moved wins, so the caller does not fall back to UI Automation
    'covered|20|', // the point is off every display
  ]);
}, 20_000);

it('tells a risky control apart from one that is not there', async () => {
  const probe = vi.fn().mockResolvedValue(`${stamp}\nContinue\nCheckout - Shop - Chrome`);
  const click = createDesktopAssistantControlClick({ foreground: () => '55', probe });
  expect(await click.check('55', 'Continue', () => true, signal)).toBe('risky');
  expect(await click.inspect('55', 'Continue', () => true, signal)).toBeUndefined();
  expect(await click.check('55', 'Send', () => true, signal)).toBe('risky');
  probe.mockResolvedValue(`${stamp}\nDelete account\nMail`);
  expect(await click.check('55', 'Account', () => true, signal)).toBe('risky');
  probe.mockResolvedValue('');
  expect(await click.check('55', 'Nope', () => true, signal)).toBeUndefined();
  probe.mockResolvedValue(found);
  expect(await click.check('55', 'Reload', () => true, signal)).toMatchObject({ name: expect.any(String) });
});
