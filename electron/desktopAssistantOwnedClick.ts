import { execFile } from 'node:child_process';
import { win32 as path } from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { foregroundWindow } from './win32';

type OwnedButton = Readonly<{ hwnd: string; left: number; top: number; right: number; bottom: number; stamp: string }>;
type CursorPhase = 'inspect' | 'invoke';
const windowId = /^-?[1-9]\d{0,18}$/;
const buttonStamp = /^(-?\d+),(-?\d+),(-?\d+),(-?\d+)\|(-?\d+(?:,-?\d+){0,23})$/;

// No caller-provided label, path, pointer coordinates or script. Only the actual
// Settings button in the app-owned foreground window can yield an InvokePattern.

const script = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class YapYapPointerForeground {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
}
'@
$hwnd = [IntPtr]::new([long]$env:YAPYAP_OWN_CLICK_WINDOW)
if ([YapYapPointerForeground]::GetForegroundWindow() -ne $hwnd) { exit 0 }
$auto = [Windows.Automation.AutomationElement]
$window = $auto::FromHandle($hwnd)
$type = [Windows.Automation.ControlType]::Button
$byName = [Windows.Automation.PropertyCondition]::new($auto::NameProperty, 'Settings')
$byType = [Windows.Automation.PropertyCondition]::new($auto::ControlTypeProperty, $type)
$items = $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.AndCondition]::new($byName, $byType))
if ($items.Count -gt 16) { exit 0 }
$found = @(
  foreach ($item in $items) {
    $state = $item.Current
    if ($state.IsOffscreen -or $state.IsPassword -or !$state.IsEnabled) { continue }
    $box = $state.BoundingRectangle
    if ($box.IsEmpty -or $box.Width -lt 8 -or $box.Height -lt 8 -or $box.Width -gt 540 -or $box.Height -gt 320) { continue }
    $pattern = $null
    if (!$item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { continue }
    $stamp = '{0},{1},{2},{3}|{4}' -f ([int]$box.Left), ([int]$box.Top), ([int]$box.Right), ([int]$box.Bottom), ($item.GetRuntimeId() -join ',')
    @{ Stamp = $stamp; Pattern = $pattern }
  }
)
if ($found.Count -ne 1 -or [YapYapPointerForeground]::GetForegroundWindow() -ne $hwnd) { exit 0 }
if ($env:YAPYAP_OWN_CLICK_PHASE -eq 'inspect') { $found[0].Stamp; exit 0 }
if ($env:YAPYAP_OWN_CLICK_PHASE -ne 'invoke' -or $found[0].Stamp -cne $env:YAPYAP_OWN_CLICK_STAMP) { exit 0 }
$found[0].Pattern.Invoke()
'invoked'
`, 'utf16le').toString('base64');

type OwnClickDeps = {
  foreground(): string | undefined;
  probe(hwnd: string, phase: CursorPhase, signal: AbortSignal, stamp?: string): Promise<string>;
};

async function runProbe(hwnd: string, phase: CursorPhase, signal: AbortSignal, stamp?: string) {
  const exe = desktopAssistantPowerShell();
  if (!exe) return '';
  const result = await promisify(execFile)(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
    cwd: path.dirname(exe), shell: false, windowsHide: true, timeout: 4_500, maxBuffer: 1024, signal,
    env: { ...process.env, YAPYAP_OWN_CLICK_WINDOW: hwnd, YAPYAP_OWN_CLICK_PHASE: phase, YAPYAP_OWN_CLICK_STAMP: stamp ?? '' },
  });
  return result.stdout.trim();
}

function parseButton(hwnd: string, stamp: string): OwnedButton | undefined {
  if (stamp.length > 320) return undefined;
  const match = buttonStamp.exec(stamp);
  if (!match) return undefined;
  const [left, top, right, bottom] = match.slice(1, 5).map(Number);
  if (![left, top, right, bottom].every(coord => Number.isSafeInteger(coord) && Math.abs(coord) < 100_000)
    || right - left < 8 || bottom - top < 8 || right - left > 540 || bottom - top > 320) return undefined;
  return Object.freeze({ hwnd, left, top, right, bottom, stamp });
}

/** First narrow interaction: an immutable candidate from the owned, foreground app. */
export function createDesktopAssistantOwnedClick(
  ownedWindow: () => string | undefined,
  deps: OwnClickDeps = { foreground: foregroundWindow, probe: runProbe },
) {
  const prepared = new WeakSet<OwnedButton>();
  const stillOwned = (hwnd: string, current: () => boolean, signal: AbortSignal) =>
    !signal.aborted && current() && ownedWindow() === hwnd && deps.foreground() === hwnd;
  return {
    async inspect(current: () => boolean, signal: AbortSignal) {
      const hwnd = ownedWindow();
      if (!hwnd || !windowId.test(hwnd) || !stillOwned(hwnd, current, signal)) return undefined;
      try {
        const candidate = parseButton(hwnd, await deps.probe(hwnd, 'inspect', signal));
        if (!candidate || !stillOwned(hwnd, current, signal)) return undefined;
        prepared.add(candidate);
        return candidate;
      } catch { return undefined; }
    },
    async activate(candidate: OwnedButton, current: () => boolean, signal: AbortSignal) {
      if (!prepared.delete(candidate) || !stillOwned(candidate.hwnd, current, signal)) return false;
      try {
        const resolved = await deps.probe(candidate.hwnd, 'inspect', signal);
        if (resolved !== candidate.stamp || !stillOwned(candidate.hwnd, current, signal)) return false;
        // The native runner rechecks UIA identity, size, and foreground again, in the same call as Invoke.
        return await deps.probe(candidate.hwnd, 'invoke', signal, candidate.stamp) === 'invoked';
      } catch { return false; }
    },
  };
}
export type DesktopAssistantOwnedButton = OwnedButton;
