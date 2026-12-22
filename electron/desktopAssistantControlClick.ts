import { execFile } from 'node:child_process';
import { win32 as path } from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { desktopAssistantHighlightLabel } from './desktopAssistantActions';
import { isRiskyDesktopAssistantControl } from './desktopAssistantRequest';
import { GLIDE_SCRIPT, GLIDE_TYPE, glideEnv } from './desktopAssistantGlideScript';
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
// (Invoke, Toggle or Select) activates it without the mouse. If the user moves the mouse during the
// glide, or the control changes, neither happens.
export const desktopAssistantClickScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
${GLIDE_TYPE}
${GLIDE_SCRIPT}
# Physical pixels for both UI Automation bounds and the cursor.
[YapYapDesk]::UsePhysicalPixels()
$hwnd = [IntPtr]::new([long]$env:YAPYAP_CLICK_WINDOW)
if ([YapYapDesk]::Front() -ne $hwnd) { exit 0 }
$auto = [Windows.Automation.AutomationElement]
$root = $auto::FromHandle($hwnd)
$kinds = @('Button', 'Hyperlink', 'CheckBox', 'RadioButton', 'TabItem', 'MenuItem', 'ListItem', 'SplitButton', 'TreeItem')
$target = $env:YAPYAP_CLICK_LABEL
$shorter = $target -replace ' (button|link|checkbox|toggle|switch|tab)$', ''
$found = @()
$named = 0
foreach ($name in (@($target, $shorter) | Select-Object -Unique)) {
  $match = [Windows.Automation.PropertyCondition]::new($auto::NameProperty, $name, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $items = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $match)
  if ($items.Count -gt 32) { exit 0 }
  $named += $items.Count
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
if ([YapYapDesk]::Front() -ne $hwnd) { exit 0 }
# Said only after looking to the end. No output means it could not tell, also when what has that name can't be clicked here.
if ($named -eq 0) { 'none'; exit 0 }
if ($found.Count -ne 1) { exit 0 }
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
$wanted = $hit.Element.GetRuntimeId() -join ','
$done = Invoke-YapYapGlideClick $x $y {
  $under = $null
  try { $under = $auto::FromPoint([Windows.Point]::new($x, $y)) } catch {}
  $onTarget = $false
  $walker = [Windows.Automation.TreeWalker]::RawViewWalker
  for ($depth = 0; $under -and $depth -lt 8; $depth++) {
    if (($under.GetRuntimeId() -join ',') -eq $wanted) { $onTarget = $true; break }
    $under = $walker.GetParent($under)
  }
  # A button can turn from Next into Pay in place while the mouse is on its way.
  $now = $hit.Element.Current
  if (($now.Name -replace '[\r\n\t]+', ' ') -cne $hit.Name -or !$now.IsEnabled -or $now.IsPassword) { return 'CHANGED' }
  if ([YapYapDesk]::Front() -ne $hwnd) { return 'WINDOW' }
  if (!$onTarget) { return 'covered' }
}
# Only a control that is covered by something else is activated without the mouse.
if ($done -ne 'covered') { $done; exit 0 }
switch ($hit.Verb) {
  'invoke' { $hit.Pattern.Invoke() }
  'toggle' { $hit.Pattern.Toggle() }
  'select' { $hit.Pattern.Select() }
}
'invoked'
`;
const script = Buffer.from(desktopAssistantClickScript, 'utf16le').toString('base64');

type Deps = {
  foreground(): string | undefined;
  probe(hwnd: string, label: string, phase: Phase, signal: AbortSignal, stamp?: string): Promise<string>;
};

async function runProbe(hwnd: string, label: string, phase: Phase, signal: AbortSignal, stamp?: string) {
  const exe = desktopAssistantPowerShell();
  if (!exe) return '';
  const result = await promisify(execFile)(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
    cwd: path.dirname(exe), shell: false, windowsHide: true, timeout: 6_000, maxBuffer: 4096, signal, encoding: 'utf8',
    env: { ...process.env, ...glideEnv(), YAPYAP_CLICK_WINDOW: hwnd, YAPYAP_CLICK_LABEL: label, YAPYAP_CLICK_PHASE: phase, YAPYAP_CLICK_STAMP: stamp ?? '' },
  });
  return result.stdout.trim();
}

const tidy = (text: string, max: number) => {
  const clean = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
};

/** Undefined only when nothing in the window has that name. 'unknown' when the check could not tell. */
type Checked = ClickTarget | 'risky' | 'unknown' | undefined;

function parseTarget(hwnd: string, label: string, output: string): Checked {
  if (output === 'none') return undefined;
  if (output.length > 1_200) return 'unknown';
  const [stamp = '', rawName = '', rawWindow = ''] = output.split(/\r?\n/);
  const match = targetStamp.exec(stamp.trim());
  if (!match) return 'unknown';
  const [left, top, right, bottom] = match.slice(1, 5).map(Number);
  if (![left, top, right, bottom].every(value => Number.isSafeInteger(value) && Math.abs(value) < 100_000)
    || right - left < 6 || bottom - top < 6 || right - left > 640 || bottom - top > 320) return 'unknown';
  const name = tidy(rawName, 60);
  // The label matched by name, but re-check what the control actually calls itself.
  // "OK" in a "Delete this file?" dialog is still a delete, so the window title counts too.
  const window = tidy(rawWindow, 80);
  if (!name) return 'unknown';
  if (isRiskyDesktopAssistantControl(name) || isRiskyDesktopAssistantControl(window)) return 'risky';
  return Object.freeze({ hwnd, label, stamp: stamp.trim(), left, top, right, bottom, name, window });
}

export function createDesktopAssistantControlClick(deps: Deps = { foreground: foregroundWindow, probe: runProbe }) {
  const prepared = new WeakSet<ClickTarget>();
  const stillActive = (hwnd: string, current: () => boolean, signal: AbortSignal) =>
    !signal.aborted && current() && deps.foreground() === hwnd;
  /** Like `inspect`, but tells a risky control, and a check that could not tell, apart from one that is not there. */
  async function check(hwnd: string, label: string, current: () => boolean, signal: AbortSignal): Promise<Checked> {
    const clean = desktopAssistantHighlightLabel(label);
    if (!clean || !windowId.test(hwnd) || !stillActive(hwnd, current, signal)) return 'unknown';
    if (isRiskyDesktopAssistantControl(clean)) return 'risky';
    try {
      const target = parseTarget(hwnd, clean, await deps.probe(hwnd, clean, 'inspect', signal));
      if (!stillActive(hwnd, current, signal)) return 'unknown';
      if (typeof target === 'object') prepared.add(target);
      return target;
    } catch { return 'unknown'; }
  }
  return {
    check,
    async inspect(hwnd: string, label: string, current: () => boolean, signal: AbortSignal) {
      const target = await check(hwnd, label, current, signal);
      return typeof target === 'object' ? target : undefined;
    },
    /** One approval, one activation: a target can only be used once. */
    async activate(target: ClickTarget, current: () => boolean, signal: AbortSignal) {
      if (!prepared.delete(target) || !stillActive(target.hwnd, current, signal)) return false;
      try {
        const again = parseTarget(target.hwnd, target.label, await deps.probe(target.hwnd, target.label, 'inspect', signal));
        if (typeof again !== 'object' || again.stamp !== target.stamp || !stillActive(target.hwnd, current, signal)) return false;
        const done = await deps.probe(target.hwnd, target.label, 'invoke', signal, target.stamp);
        return done === 'clicked' || done === 'invoked';
      } catch { return false; }
    },
  };
}
export type DesktopAssistantClickTarget = ClickTarget;
