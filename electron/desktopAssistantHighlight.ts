import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { desktopAssistantHighlightLabel } from './desktopAssistantActions';

// Reads only the names and bounds of visible controls in one window, never their values or text fields.
// find: the first visible control with that name. list: the window title, then the names of visible controls.
const probe = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$automation = [Windows.Automation.AutomationElement]
$types = [Windows.Automation.ControlType]
$root = $automation::FromHandle([IntPtr]::new([long]$env:YAPYAP_MARK_WINDOW))
$scope = [Windows.Automation.TreeScope]::Descendants
function Visible($item) {
  $state = $item.Current
  if ($state.IsOffscreen -or $state.IsPassword) { return $null }
  $box = $state.BoundingRectangle
  if ($box.IsEmpty -or $box.Width -lt 3 -or $box.Height -lt 3) { return $null }
  return $box
}
if ($env:YAPYAP_MARK_MODE -eq 'list') {
  $kinds = @($types::Button, $types::Hyperlink, $types::TabItem, $types::MenuItem, $types::CheckBox, $types::RadioButton,
    $types::ListItem, $types::TreeItem, $types::SplitButton, $types::ComboBox) | ForEach-Object {
    [Windows.Automation.PropertyCondition]::new($automation::ControlTypeProperty, $_) }
  $items = $root.FindAll($scope, [Windows.Automation.OrCondition]::new([Windows.Automation.Condition[]]$kinds))
  'TITLE ' + ($root.Current.Name -replace '[\r\n]+', ' ')
  $seen = @{}
  foreach ($item in $items) {
    if ($seen.Count -ge 250) { break }
    $name = ($item.Current.Name -replace '[\r\n\t]+', ' ').Trim()
    if (!$name -or $name.Length -gt 100 -or $seen.ContainsKey($name)) { continue }
    if (Visible $item) { $seen[$name] = $true; ($item.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') + [char]9 + $name }
  }
  exit 0
}
$target = $env:YAPYAP_MARK_LABEL
$shorter = $target -replace ' (button|link|checkbox|toggle|switch|field|tab|icon|menu)$', ''
foreach ($name in (@($target, $shorter) | Select-Object -Unique)) {
  $match = [Windows.Automation.PropertyCondition]::new($automation::NameProperty, $name, [Windows.Automation.PropertyConditionFlags]::IgnoreCase)
  $items = $root.FindAll($scope, $match)
  if ($items.Count -gt 64) { exit 0 }
  $boxes = @(foreach ($item in $items) {
    $box = Visible $item
    if ($box) { [pscustomobject]@{ Key = '{0},{1},{2},{3}' -f ([int]$box.Left), ([int]$box.Top), ([int]$box.Right), ([int]$box.Bottom); Area = $box.Width * $box.Height } }
  }) | Sort-Object Key -Unique
  # Pointing is harmless, so with several controls of the same name (Discord shows Disconnect in the
  # sidebar and in the call) show the largest, usually the main one.
  if ($boxes) { 'COUNT ' + @($boxes).Count; (@($boxes) | Sort-Object Area -Descending | Select-Object -First 1).Key; exit 0 }
}
`, 'utf16le').toString('base64');

const windowId = /^-?[1-9]\d{0,18}$/;

async function run(hwnd: string, mode: 'find' | 'list', label: string, signal: AbortSignal, maxBuffer: number) {
  const powershell = desktopAssistantPowerShell();
  if (!powershell) return undefined;
  const result = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', probe], {
    env: { ...process.env, YAPYAP_MARK_WINDOW: hwnd, YAPYAP_MARK_LABEL: label, YAPYAP_MARK_MODE: mode },
    cwd: path.dirname(powershell), windowsHide: true, shell: false, timeout: 6_000, maxBuffer, signal, encoding: 'utf8',
  });
  return result.stdout;
}

export type DesktopAssistantHighlightBox = { left: number; top: number; right: number; bottom: number; matches: number };

export async function findDesktopAssistantHighlight(hwnd: string, label: string, signal: AbortSignal): Promise<DesktopAssistantHighlightBox | undefined> {
  if (!windowId.test(hwnd) || !desktopAssistantHighlightLabel(label)) return undefined;
  try {
    const lines = (await run(hwnd, 'find', label, signal, 4096))?.trim().split(/\r?\n/) ?? [];
    const matches = Number(/^COUNT (\d+)$/.exec(lines[0] ?? '')?.[1]);
    const coordinates = /^(-?\d+),(-?\d+),(-?\d+),(-?\d+)$/.exec(lines[1]?.trim() ?? '');
    if (!coordinates || !(matches >= 1)) return undefined;
    const [left, top, right, bottom] = coordinates.slice(1).map(Number);
    if (![left, top, right, bottom].every(value => Number.isSafeInteger(value) && Math.abs(value) < 100_000)
      || right - left < 3 || bottom - top < 3) return undefined;
    return { left, top, right, bottom, matches };
  } catch {
    return undefined;
  }
}

/** The visible control names in a window, for the model to pick the one the user described. */
export type DesktopAssistantControlList = { title: string; names: string[]; kinds: string[] };

export async function listDesktopAssistantControls(hwnd: string, signal: AbortSignal): Promise<DesktopAssistantControlList | undefined> {
  if (!windowId.test(hwnd)) return undefined;
  try {
    const lines = (await run(hwnd, 'list', '', signal, 64 * 1024))?.split(/\r?\n/) ?? [];
    const title = /^TITLE (.*)$/.exec(lines[0] ?? '')?.[1]?.trim().slice(0, 120) ?? '';
    const names: string[] = [], kinds: string[] = [];
    for (const line of lines.slice(1)) {
      const [kind = '', ...rest] = line.split('\t');
      const name = rest.join(' ').trim();
      if (!/^[A-Za-z]{1,20}$/.test(kind) || desktopAssistantHighlightLabel(name) !== name || names.includes(name)) continue;
      names.push(name);
      kinds.push(kind);
      if (names.length >= 250) break;
    }
    return names.length ? { title, names, kinds } : undefined;
  } catch {
    return undefined;
  }
}
