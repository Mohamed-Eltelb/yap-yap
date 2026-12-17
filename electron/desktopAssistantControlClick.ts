import { execFile } from 'node:child_process';
import { win32 as path } from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { desktopAssistantHighlightLabel } from './desktopAssistantActions';
import { isRiskyDesktopAssistantControl } from './desktopAssistantRequest';
import { foregroundWindow } from './win32';

type Phase = 'inspect' | 'invoke';
type ClickTarget = Readonly<{
  hwnd: string; label: string; stamp: string;
  left: number; top: number; right: number; bottom: number;
  /** The control's own accessible name and its window's title, for the approval card. */
  name: string; window: string;
}>;
const windowId = /^-?[1-9]\d{0,18}$/;
const targetStamp = /^(-?\d+),(-?\d+),(-?\d+),(-?\d+)\|(-?\d+(?:,-?\d+){0,23})\|(invoke|toggle|select)$/;

// Activates exactly one visible, enabled, named control in the foreground window. The invoke
// phase re-finds the control and compares bounds, runtime id and pattern in the same process
// that acts, after re-checking the foreground window. Then the real mouse glides to the control
// and clicks it, only if that control is what lies under the cursor; otherwise UI Automation
// (Invoke, Toggle or Select) activates it without the mouse.
const script = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class YapYapClickForeground {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")]
  public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
}
'@
# Physical pixels for both UI Automation bounds and the cursor.
try { [void][YapYapClickForeground]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) } catch {}
$hwnd = [IntPtr]::new([long]$env:YAPYAP_CLICK_WINDOW)
if ([YapYapClickForeground]::GetForegroundWindow() -ne $hwnd) { exit 0 }
$auto = [Windows.Automation.AutomationElement]
$root = $auto::FromHandle($hwnd)
$kinds = @('Button', 'Hyperlink', 'CheckBox', 'RadioButton', 'TabItem', 'MenuItem', 'ListItem', 'SplitButton', 'TreeItem')
$target = $env:YAPYAP_CLICK_LABEL
$shorter = $target -replace ' (button|link|checkbox|toggle|switch|tab)$', ''
$found = @()
foreach ($name in (@($target, $shorter) | Select-Object -Unique)) {
  $match = [Windows.Automation.PropertyCondition]::new($auto::NameProperty, $name, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $items = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $match)
  if ($items.Count -gt 32) { exit 0 }
  $found = @(
    foreach ($item in $items) {
      $state = $item.Current
      if ($state.IsOffscreen -or $state.IsPassword -or !$state.IsEnabled) { continue }
      if ($kinds -notcontains ($state.ControlType.ProgrammaticName -replace '^ControlType\.', '')) { continue }
      $box = $state.BoundingRectangle
      if ($box.IsEmpty -or $box.Width -lt 6 -or $box.Height -lt 6 -or $box.Width -gt 640 -or $box.Height -gt 320) { continue }
      $pattern = $null
      $verb = $null
      if ($item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $verb = 'invoke' }
      elseif ($item.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $verb = 'toggle' }
      elseif ($item.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $verb = 'select' }
      else { continue }
      $stamp = '{0},{1},{2},{3}|{4}|{5}' -f ([int]$box.Left), ([int]$box.Top), ([int]$box.Right), ([int]$box.Bottom), ($item.GetRuntimeId() -join ','), $verb
      @{ Stamp = $stamp; Pattern = $pattern; Verb = $verb; Element = $item; Name = ($state.Name -replace '[\r\n\t]+', ' ') }
    }
  )
  if ($found.Count -gt 1) { exit 0 }
  if ($found.Count -eq 1) { break }
}
if ($found.Count -ne 1 -or [YapYapClickForeground]::GetForegroundWindow() -ne $hwnd) { exit 0 }
$hit = $found[0]
if ($env:YAPYAP_CLICK_PHASE -eq 'inspect') {
  $hit.Stamp
  $hit.Name
  $root.Current.Name -replace '[\r\n\t]+', ' '
  exit 0
}
if ($env:YAPYAP_CLICK_PHASE -ne 'invoke' -or $hit.Stamp -cne $env:YAPYAP_CLICK_STAMP) { exit 0 }
$box = $hit.Element.Current.BoundingRectangle
$x = [int]($box.Left + $box.Width / 2)
$y = [int]($box.Top + $box.Height / 2)
$from = [YapYapClickForeground+POINT]::new()
[void][YapYapClickForeground]::GetCursorPos([ref]$from)
# Glide, so the user sees where the click goes.
for ($step = 1; $step -le 20; $step++) {
  $t = $step / 20
  $ease = 1 - [Math]::Pow(1 - $t, 3)
  [void][YapYapClickForeground]::SetCursorPos([int]($from.X + ($x - $from.X) * $ease), [int]($from.Y + ($y - $from.Y) * $ease))
  Start-Sleep -Milliseconds 15
}
Start-Sleep -Milliseconds 120
$under = $null
try { $under = $auto::FromPoint([Windows.Point]::new($x, $y)) } catch {}
$wanted = $hit.Element.GetRuntimeId() -join ','
$onTarget = $false
$walker = [Windows.Automation.TreeWalker]::RawViewWalker
for ($depth = 0; $under -and $depth -lt 8; $depth++) {
  if (($under.GetRuntimeId() -join ',') -eq $wanted) { $onTarget = $true; break }
  $under = $walker.GetParent($under)
}
if ([YapYapClickForeground]::GetForegroundWindow() -ne $hwnd) { exit 0 }
if ($onTarget) {
  [YapYapClickForeground]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [YapYapClickForeground]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  'clicked'
  exit 0
}
switch ($hit.Verb) {
  'invoke' { $hit.Pattern.Invoke() }
  'toggle' { $hit.Pattern.Toggle() }
  'select' { $hit.Pattern.Select() }
}
'invoked'
`, 'utf16le').toString('base64');

type Deps = {
  foreground(): string | undefined;
  probe(hwnd: string, label: string, phase: Phase, signal: AbortSignal, stamp?: string): Promise<string>;
};

async function runProbe(hwnd: string, label: string, phase: Phase, signal: AbortSignal, stamp?: string) {
  const exe = desktopAssistantPowerShell();
  if (!exe) return '';
  const result = await promisify(execFile)(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
    cwd: path.dirname(exe), shell: false, windowsHide: true, timeout: 6_000, maxBuffer: 4096, signal, encoding: 'utf8',
    env: { ...process.env, YAPYAP_CLICK_WINDOW: hwnd, YAPYAP_CLICK_LABEL: label, YAPYAP_CLICK_PHASE: phase, YAPYAP_CLICK_STAMP: stamp ?? '' },
  });
  return result.stdout.trim();
}

const tidy = (text: string, max: number) => {
  const clean = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
};

function parseTarget(hwnd: string, label: string, output: string): ClickTarget | undefined {
  if (output.length > 1_200) return undefined;
  const [stamp = '', rawName = '', rawWindow = ''] = output.split(/\r?\n/);
  const match = targetStamp.exec(stamp.trim());
  if (!match) return undefined;
  const [left, top, right, bottom] = match.slice(1, 5).map(Number);
  if (![left, top, right, bottom].every(value => Number.isSafeInteger(value) && Math.abs(value) < 100_000)
    || right - left < 6 || bottom - top < 6 || right - left > 640 || bottom - top > 320) return undefined;
  const name = tidy(rawName, 60);
  // The label matched by name, but re-check what the control actually calls itself.
  // "OK" in a "Delete this file?" dialog is still a delete, so the window title counts too.
  const window = tidy(rawWindow, 80);
  if (!name || isRiskyDesktopAssistantControl(name) || isRiskyDesktopAssistantControl(window)) return undefined;
  return Object.freeze({ hwnd, label, stamp: stamp.trim(), left, top, right, bottom, name, window });
}

export function createDesktopAssistantControlClick(deps: Deps = { foreground: foregroundWindow, probe: runProbe }) {
  const prepared = new WeakSet<ClickTarget>();
  const stillActive = (hwnd: string, current: () => boolean, signal: AbortSignal) =>
    !signal.aborted && current() && deps.foreground() === hwnd;
  return {
    async inspect(hwnd: string, label: string, current: () => boolean, signal: AbortSignal) {
      const clean = desktopAssistantHighlightLabel(label);
      if (!clean || !windowId.test(hwnd) || isRiskyDesktopAssistantControl(clean) || !stillActive(hwnd, current, signal)) return undefined;
      try {
        const target = parseTarget(hwnd, clean, await deps.probe(hwnd, clean, 'inspect', signal));
        if (!target || !stillActive(hwnd, current, signal)) return undefined;
        prepared.add(target);
        return target;
      } catch { return undefined; }
    },
    /** One approval, one activation: a target can only be used once. */
    async activate(target: ClickTarget, current: () => boolean, signal: AbortSignal) {
      if (!prepared.delete(target) || !stillActive(target.hwnd, current, signal)) return false;
      try {
        const again = parseTarget(target.hwnd, target.label, await deps.probe(target.hwnd, target.label, 'inspect', signal));
        if (again?.stamp !== target.stamp || !stillActive(target.hwnd, current, signal)) return false;
        const done = await deps.probe(target.hwnd, target.label, 'invoke', signal, target.stamp);
        return done === 'clicked' || done === 'invoked';
      } catch { return false; }
    },
  };
}
export type DesktopAssistantClickTarget = ClickTarget;
