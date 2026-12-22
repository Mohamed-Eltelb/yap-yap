import type { DesktopAssistantPointerSpeed } from './desktopAssistantProtocol';

// The PowerShell that moves the real mouse to a control and clicks it, shared by the assistant's single click and by
// agent mode, so both stop the same way when the user takes the mouse. It knows nothing about controls: the caller
// passes the check that decides, after the glide, whether the click may still happen.

/** Moves of 15 ms on the way to a control. */
const GLIDES: Record<DesktopAssistantPointerSpeed, number> = { slow: 45, normal: 20, fast: 7 };
let glide = GLIDES.normal;
export function setPointerSpeed(speed: DesktopAssistantPointerSpeed | undefined): void {
  glide = speed && Object.hasOwn(GLIDES, speed) ? GLIDES[speed] : GLIDES.normal;
}
/** For every script that moves the mouse. */
export const glideEnv = () => ({ YAPYAP_AGENT_GLIDE: String(glide) });

/** The user32 calls, compiled once because each Add-Type costs time. A test can define a class with the same name instead, and no real mouse moves. */
export const GLIDE_TYPE = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class YapYapDesk {
  [StructLayout(LayoutKind.Sequential)]
  struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  public static void UsePhysicalPixels() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static IntPtr Front() { return GetForegroundWindow(); }
  public static int[] Position() {
    POINT at;
    return GetPhysicalCursorPos(out at) ? new int[] { at.X, at.Y } : null;
  }
  public static void MoveTo(int x, int y) { SetCursorPos(x, y); }
  public static void Button(uint flags) { mouse_event(flags, 0, 0, 0, UIntPtr.Zero); }
}
'@
`;

/**
 * `Invoke-YapYapGlideClick x y { check }` prints `clicked`, `MOVED` when the user moved the mouse, or whatever the check
 * returned when it did not allow the click (`covered` also when the mouse cannot reach the point). A check that returns
 * nothing allows it.
 */
export const GLIDE_SCRIPT = String.raw`
$yapYapMouseDown = 0x0002
$yapYapMouseUp = 0x0004
function Test-YapYapPointer($wanted) {
  $at = [YapYapDesk]::Position()
  return ($null -ne $at -and $null -ne $wanted -and [Math]::Abs($at[0] - $wanted[0]) -le 3 -and [Math]::Abs($at[1] - $wanted[1]) -le 3)
}
# Agent mode replaces this to tell Yap Yap when the button is down.
function Write-YapYapMark([string]$mark) { }
# Glides, so the user sees where the click goes. False as soon as someone else moves the mouse.
function Move-YapYapPointer([int]$x, [int]$y) {
  $from = [YapYapDesk]::Position()
  if ($null -eq $from) { return $false }
  # Out of a menu row that has opened another menu: sideways first. A straight line would cross the rows in between, and
  # each of them opens its own menu instead.
  if ($script:yapYapSideways -and [Math]::Abs($from[1] - $y) -gt 3 -and [Math]::Abs($from[0] - $x) -gt 3) {
    $script:yapYapSideways = $false
    if (!(Move-YapYapPointer $x $from[1])) { return $false }
    $from = $script:yapYapLeftAt
  }
  $script:yapYapLeftAt = $from
  $glide = if ($env:YAPYAP_AGENT_GLIDE -match '^[1-9]\d?$') { [int]$env:YAPYAP_AGENT_GLIDE } else { 20 }
  for ($step = 1; $step -le $glide; $step++) {
    if (!(Test-YapYapPointer $script:yapYapLeftAt)) { return $false }
    $t = $step / $glide
    $ease = 1 - [Math]::Pow(1 - $t, 3)
    [YapYapDesk]::MoveTo([int]($from[0] + ($x - $from[0]) * $ease), [int]($from[1] + ($y - $from[1]) * $ease))
    # Read back, because Windows pulls a point that falls between two displays onto one of them.
    $script:yapYapLeftAt = [YapYapDesk]::Position()
    Start-Sleep -Milliseconds 15
  }
  return $true
}
function Invoke-YapYapGlideClick([int]$x, [int]$y, [scriptblock]$check) {
  if (!(Move-YapYapPointer $x $y)) { return 'MOVED' }
  Start-Sleep -Milliseconds 120
  $refusal = & $check
  # Last, because the check takes time and the mouse may have moved meanwhile.
  if (!(Test-YapYapPointer $script:yapYapLeftAt)) { return 'MOVED' }
  if ($refusal) { return $refusal }
  # The point lies outside every display, so the mouse could not reach it.
  if ([Math]::Abs($script:yapYapLeftAt[0] - $x) -gt 3 -or [Math]::Abs($script:yapYapLeftAt[1] - $y) -gt 3) { return 'covered' }
  Write-YapYapMark 'DOWN'
  try {
    [YapYapDesk]::Button($yapYapMouseDown)
    Start-Sleep -Milliseconds 40
  } finally { [YapYapDesk]::Button($yapYapMouseUp) }
  Write-YapYapMark 'UP'
  return 'clicked'
}
`;
