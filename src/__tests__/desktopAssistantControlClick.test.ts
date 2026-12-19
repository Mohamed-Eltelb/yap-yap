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
  probe.mockResolvedValue('none');
  expect(await click.check('55', 'Nope', () => true, signal)).toBeUndefined();
  probe.mockResolvedValue(found);
  expect(await click.check('55', 'Reload', () => true, signal)).toMatchObject({ name: expect.any(String) });
});

it('says when it could not tell, which is not the same as not there', async () => {
  const probe = vi.fn();
  let foreground = '55';
  const click = createDesktopAssistantControlClick({ foreground: () => foreground, probe });
  const asked = async () => [await click.check('55', 'Continue', () => true, signal), await click.inspect('55', 'Continue', () => true, signal)];
  probe.mockRejectedValue(new Error('exit code 1'));
  expect(await asked()).toEqual(['unknown', undefined]);
  probe.mockRejectedValue(Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM', stdout: 'none' }));
  expect(await asked()).toEqual(['unknown', undefined]);
  for (const output of ['', 'garbage', 'none\nmore', `${stamp}\n\nShop`, 'x'.repeat(2_000), '1,2,3,4|1|invoke\nContinue\nShop']) {
    probe.mockResolvedValue(output);
    expect(await asked(), output.slice(0, 30)).toEqual(['unknown', undefined]);
  }
  probe.mockImplementation(async () => { foreground = '77'; return 'none'; });
  expect(await click.check('55', 'Continue', () => true, signal)).toBe('unknown');
});

// The real search of the script over pretend windows, so no window on this PC is read. One process runs every case,
// so each `exit` of the script only ends its own case.
const search = desktopAssistantClickScript.slice(desktopAssistantClickScript.indexOf('$target = $env:YAPYAP_CLICK_LABEL'), desktopAssistantClickScript.indexOf('$hit = $found[0]'));
const pretendWindows = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
class YapYapDesk { static [int]$InFront = 5; static [IntPtr] Front() { return [IntPtr]::new([YapYapDesk]::InFront) } }
class Item { $Current; [int[]] GetRuntimeId() { return @(1, 2) } [bool] TryGetCurrentPattern($pattern, [ref]$out) { return $true } }
class Root { [object[]]$Items; [object[]] FindAll($scope, $match) { return $this.Items } }
function New-Control([string]$kind, [bool]$hidden = $false) {
  $item = [Item]::new()
  $item.Current = @{ IsOffscreen = $hidden; IsPassword = $false; IsEnabled = $true; Name = 'Continue'; BoundingRectangle = [Windows.Rect]::new(10, 10, 80, 30); ControlType = @{ ProgrammaticName = "ControlType.$kind" } }
  $item
}
$auto = [Windows.Automation.AutomationElement]
$hwnd = [IntPtr]::new(5)
$kinds = @('Button')
$env:YAPYAP_CLICK_LABEL = 'Continue'
function Search-Window($root) {
${search.replaceAll('exit 0', 'return')}
'one'
}
function Show-Case([string]$name, [object[]]$items, [int]$front = 5) {
  [YapYapDesk]::InFront = $front
  $root = [Root]::new()
  $root.Items = $items
  '{0}: {1}' -f $name, ((Search-Window $root) -join ',')
}
Show-Case 'nothing with that name' @()
Show-Case 'one button' @(New-Control Button)
Show-Case 'two buttons' @((New-Control Button), (New-Control Button))
Show-Case 'a kind it does not click' @(New-Control Pane)
Show-Case 'a hidden button' @(New-Control Button $true)
Show-Case 'too many to look through' @(1..33 | ForEach-Object { New-Control Button })
Show-Case 'another window in front at the end' @() 6
`;
it.skipIf(process.platform !== 'win32')('the script says “none” only when it looked to the end and nothing has that name', async () => {
  const encoded = Buffer.from(pretendWindows, 'utf16le').toString('base64');
  const { stdout } = await promisify(execFile)(desktopAssistantPowerShell()!, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true });
  expect(stdout.trim().split(/\r?\n/).map(line => line.trim())).toEqual([
    'nothing with that name: none',
    'one button: one',
    'two buttons:',
    'a kind it does not click:',
    'a hidden button:',
    'too many to look through:',
    'another window in front at the end:',
  ]);
}, 20_000);
