import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { desktopAssistantHighlightLabel } from './desktopAssistantActions';

// Only query named visible elements under the supplied window. Return bounds, never text or values.
const probe = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$automation = [Windows.Automation.AutomationElement]
$root = $automation::FromHandle([IntPtr]::new([long]$env:YAPYAP_MARK_WINDOW))
$target = $env:YAPYAP_MARK_LABEL
$shorter = $target -replace ' (button|link|checkbox|toggle|switch|field|tab)$', ''
foreach ($name in (@($target, $shorter) | Select-Object -Unique)) {
  $match = [Windows.Automation.PropertyCondition]::new($automation::NameProperty, $name, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $items = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $match)
  if ($items.Count -gt 32) { exit 0 }
  $boxes = @(
    foreach ($item in $items) {
      $state = $item.Current
      if ($state.IsOffscreen -or $state.IsPassword) { continue }
      $box = $state.BoundingRectangle
      if (!$box.IsEmpty -and $box.Width -ge 3 -and $box.Height -ge 3) {
        '{0},{1},{2},{3}' -f ([int]$box.Left), ([int]$box.Top), ([int]$box.Right), ([int]$box.Bottom)
      }
    }
  ) | Select-Object -Unique
  if (@($boxes).Count -gt 1) { exit 0 }
  if ($boxes) { $boxes; exit 0 }
}
`, 'utf16le').toString('base64');

export async function findDesktopAssistantHighlight(hwnd: string, label: string, signal: AbortSignal) {
  if (!/^-?[1-9]\d{0,18}$/.test(hwnd) || !desktopAssistantHighlightLabel(label)) return undefined;
  const powershell = desktopAssistantPowerShell();
  if (!powershell) return undefined;
  try {
    const result = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', probe], {
      env: { ...process.env, YAPYAP_MARK_WINDOW: hwnd, YAPYAP_MARK_LABEL: label },
      cwd: path.dirname(powershell), windowsHide: true, shell: false, timeout: 5_000, maxBuffer: 2048, signal,
    });
    const coordinates = /^(-?\d+),(-?\d+),(-?\d+),(-?\d+)$/.exec(result.stdout.trim());
    if (!coordinates) return undefined;
    const [left, top, right, bottom] = coordinates.slice(1).map(Number);
    if (![left, top, right, bottom].every(value => Number.isSafeInteger(value) && Math.abs(value) < 100_000)
      || right - left < 3 || bottom - top < 3) return undefined;
    return { left, top, right, bottom };
  } catch {
    return undefined;
  }
}
