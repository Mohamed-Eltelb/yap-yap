// The PowerShell half of agent mode on Windows: it reads the front window through UI Automation and sends real mouse and
// keyboard input. Every check that protects the user runs in the process that sends the input, right before sending, and
// the same functions describe a control when it is observed and when it is acted on. Whenever something does not match or
// cannot be read, it prints a word such as STALE and sends nothing.
//
// The source is ASCII, because it travels through stdin, and it never contains a value: those arrive in YAPYAP_AGENT_*.
import { AGENT_BROWSERS, AGENT_NAMED_ITEMS, EXPLORER_FIELD, EXPLORER_SEARCH, LAUNCHERS, UNSEEN_STAMP, WRITES_NOTHING } from './desktopAssistantAgentActions';
import { GLIDE_SCRIPT, GLIDE_TYPE } from './desktopAssistantGlideScript';
import { CODE_EDITORS, JETBRAINS_IDES } from './selectionCopy';

/** The same rule as `LooksLikeTerminalElement` in native/windows/selection.cpp; a test keeps the two in step. */
export const AGENT_TERMINAL_RULE = {
  nameWords: ['terminal', 'xterm'],
  idWords: ['terminal', 'xterm', 'console'],
  /** The game console. The Xbox app has it in the class names of its search boxes. */
  notIds: 'xbox-console',
  /** The element itself and its ancestors, together. */
  depth: 5,
} as const;

/**
 * JetBrains IDEs: even when they name a focused field, it can be their terminal. So nothing is ever typed there; clicks are fine.
 * Process names without `.exe`, lower case.
 */
export const AGENT_NO_TYPING: readonly string[] = [...JETBRAINS_IDES, 'fleet64', 'androidstudio64'].flatMap((name) => [name, name.replace(/64$/, '')]);

/**
 * Programs with a terminal inside. When such a program does not say which part of it has the focus, it may be the terminal.
 * Process names without `.exe`, lower case.
 */
export const AGENT_CODE_EDITORS: readonly string[] = [
  ...CODE_EDITORS, ...AGENT_NO_TYPING, 'vscodium', 'codium', 'code - oss', 'cursor nightly', 'windsurf - next', 'zed-editor',
  'eclipse', 'netbeans', 'netbeans64', 'qtcreator', 'rstudio', 'spyder', 'atom', 'pulsar', 'lapce', 'arduino ide',
];

/** So many texts by the mouse are sent on top of the 150 controls. */
export const NEAR_TEXTS = 50;
/** Longer names are not sent whole, so the driver has to treat the element as unnamed. */
const NAME_CAP = 2000;
/** How much of a field's text is sent. The focused one can end up on a card, which has to show what Enter would send. */
const VALUE_CAP = 1000;
const FOCUSED_VALUE_CAP = 5000;
/** How far into the focused field's text a change is noticed. */
const MARK_CAP = 100_000;

const list = (words: readonly string[]) => words.map((word) => `'${word}'`).join(', ');

const AGENT_TYPE = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class YapYapAgent {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort Vk, Scan; public uint Flags, Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int X, Y; public int Data; public uint Flags, Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT Mouse; [FieldOffset(0)] public KEYBDINPUT Key; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint Type; public UNION Data; }
  delegate bool Each(IntPtr window, IntPtr extra);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr extra);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint size);
  [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int needed);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

  static INPUT Key(ushort key, ushort scan, uint flags) {
    INPUT input = new INPUT(); input.Type = 1;
    input.Data.Key.Vk = key; input.Data.Key.Scan = scan; input.Data.Key.Flags = flags;
    return input;
  }
  static INPUT Press(ushort key, bool up) {
    // Arrows, Home, End, Page Up, Page Down and Delete are extended keys; without the flag they act as the number pad.
    bool extended = (key >= 0x21 && key <= 0x28) || key == 0x2E;
    return Key(key, (ushort)MapVirtualKey(key, 0), (extended ? 1u : 0u) | (up ? 2u : 0u));
  }
  static bool Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length; }

  // Presses and releases in one call, so nothing can stop this process while a key is down.
  public static bool Combo(int[] keys) {
    List<INPUT> all = new List<INPUT>(), ups = new List<INPUT>();
    foreach (int key in keys) all.Add(Press((ushort)key, false));
    for (int i = keys.Length - 1; i >= 0; i--) ups.Add(Press((ushort)keys[i], true));
    all.AddRange(ups);
    bool sent = false;
    try { sent = Send(all.ToArray()); } finally { if (!sent) Send(ups.ToArray()); }
    return sent;
  }
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScanEx(char letter, IntPtr layout);
  // The key that types this letter alone in that window, 0 when its keyboard has none, such as an Arabic one for "a".
  public static int KeyOf(char letter, IntPtr window) {
    uint process; short key = VkKeyScanEx(letter, GetKeyboardLayout(GetWindowThreadProcessId(window, out process)));
    return key == -1 || (key >> 8) != 0 ? 0 : key & 0xFF;
  }
  public static bool Text(string text) {
    List<INPUT> all = new List<INPUT>();
    foreach (char unit in text) { all.Add(Key(0, unit, 4)); all.Add(Key(0, unit, 4 | 2)); }
    return Send(all.ToArray());
  }
  [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  // One line with the button held, through all points. A single point is a click. False when someone else moved the mouse:
  // the button is let go of at once.
  public static bool Stroke(int[] points, uint down, uint up) {
    if (!Reach(points[0], points[1], 12)) return false;
    mouse_event(down, 0, 0, 0, UIntPtr.Zero);
    try {
      Pause(points.Length == 2 ? 30 : 12);
      for (int i = 2; i < points.Length; i += 2) {
        int fromX = points[i - 2], fromY = points[i - 1], x = points[i] - fromX, y = points[i + 1] - fromY;
        // Paint leaves single pixels out of a slanted line when the mouse goes 40 pixels at a time, and colors run through them. With 16 it left out none.
        int steps = Math.Max(1, (Math.Max(Math.Abs(x), Math.Abs(y)) + 15) / 16);
        for (int step = 1; step <= steps; step++)
          if (!Reach(fromX + (int)Math.Round((double)x * step / steps), fromY + (int)Math.Round((double)y * step / steps), step == steps ? 10 : 3)) return false;
      }
      return true;
    } finally { mouse_event(up, 0, 0, 0, UIntPtr.Zero); Pause(12); }
  }
  static bool Reach(int x, int y, int wait) {
    // Moved as a mouse would, over all displays. An app such as Paint asks Windows for the way the mouse took, and a
    // pointer that was only put somewhere leaves none: it draws one straight line from the first point to the last.
    int left = GetSystemMetrics(76), top = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
    mouse_event(0x0001 | 0x4000 | 0x8000, Part(x - left, width), Part(y - top, height), 0, UIntPtr.Zero);
    Pause(wait);
    POINT at;
    return GetPhysicalCursorPos(out at) && Math.Abs(at.X - x) <= 3 && Math.Abs(at.Y - y) <= 3;
  }
  // Of 65,536 parts of the whole width or height, rounded up, so that it is this very pixel.
  static uint Part(int at, int size) { return (uint)Math.Max(0, Math.Min(65535, (at * 65536L + size - 1) / size)); }
  // Sleeping would take 15 ms at least, which adds up over hundreds of points.
  static void Pause(int ms) { var watch = System.Diagnostics.Stopwatch.StartNew(); while (watch.ElapsedMilliseconds < ms) System.Threading.Thread.SpinWait(200); }
  public static bool Wheel(int amount) {
    INPUT input = new INPUT(); input.Data.Mouse.Flags = 0x0800; input.Data.Mouse.Data = amount;
    return Send(new INPUT[] { input });
  }
  // Notches with Ctrl held, which zooms. Browsers leave some out when they come all at once. Ctrl goes down only once,
  // because Edge takes Ctrl pressed twice for its picture magnifier, and it is let go of whatever happens.
  public static bool Zoom(int amount, int times) {
    bool sent = Send(new INPUT[] { Press(0x11, false) });
    try { for (int i = 0; sent && i < times; i++) { Pause(i == 0 ? 20 : 60); sent = Wheel(amount); } Pause(60); }
    finally { Send(new INPUT[] { Press(0x11, true) }); }
    return sent;
  }
  // Mouse buttons, Shift, Ctrl, Alt and both Windows keys: held by the user, they would change what the input means.
  public static bool Held() {
    foreach (int key in new int[] { 1, 2, 0x10, 0x11, 0x12, 0x5B, 0x5C }) if ((GetAsyncKeyState(key) & 0x8000) != 0) return true;
    return false;
  }
  [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
  // Whether Windows really gives this process physical pixels on every display.
  public static bool PhysicalPixels() { return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) == 2; }
  public static bool ButtonsSwapped() { return GetSystemMetrics(23) != 0; }

  public static string ClassOf(IntPtr window) { StringBuilder text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
  public static bool Owned(IntPtr window) { return GetWindow(window, 4) != IntPtr.Zero; }
  public static int Style(IntPtr window) { return GetWindowLong(window, -16); }
  public static IntPtr RootAt(int x, int y) { POINT at; at.X = x; at.Y = y; return GetAncestor(WindowFromPoint(at), 2); }
  public static string Frame(IntPtr window) {
    RECT r;
    return DwmGetWindowAttribute(window, 9, out r, 16) == 0 ? r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom : "";
  }
  // Store apps live in a shared frame process; the app itself owns the window inside it.
  public static uint ProcessOf(IntPtr window) {
    uint process; GetWindowThreadProcessId(window, out process);
    if (ClassOf(window) != "ApplicationFrameWindow") return process;
    uint inner = process;
    EnumChildWindows(window, delegate(IntPtr child, IntPtr extra) {
      if (ClassOf(child) != "Windows.UI.Core.CoreWindow") return true;
      GetWindowThreadProcessId(child, out inner); return false;
    }, IntPtr.Zero);
    return inner;
  }
  public static string PathOf(uint process) {
    IntPtr handle = OpenProcess(0x1000, false, process);
    if (handle == IntPtr.Zero) return "";
    try { StringBuilder path = new StringBuilder(1024); uint size = 1024; return QueryFullProcessImageName(handle, 0, path, ref size) ? path.ToString() : ""; }
    finally { CloseHandle(handle); }
  }
  // The integrity level of a process, or -1 when Windows will not say.
  static int Level(uint process) {
    IntPtr handle = OpenProcess(0x1000, false, process), token = IntPtr.Zero, data = IntPtr.Zero;
    if (handle == IntPtr.Zero) return -1;
    try {
      int needed;
      if (!OpenProcessToken(handle, 8, out token)) return -1;
      GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
      if (needed <= 0) return -1;
      data = Marshal.AllocHGlobal(needed);
      if (!GetTokenInformation(token, 25, data, needed, out needed)) return -1;
      IntPtr sid = Marshal.ReadIntPtr(data);
      return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(Marshal.ReadByte(GetSidSubAuthorityCount(sid)) - 1)));
    } finally { if (data != IntPtr.Zero) Marshal.FreeHGlobal(data); if (token != IntPtr.Zero) CloseHandle(token); CloseHandle(handle); }
  }
  // Windows drops input sent to a program that runs with more rights, and SendInput does not say so.
  public static bool Above(uint process) { int level = Level(process); return level < 0 || level > Level(GetCurrentProcessId()); }

  // Open windows a person would see in the taskbar, front to back.
  public static IntPtr[] Windows() {
    List<IntPtr> found = new List<IntPtr>();
    EnumWindows(delegate(IntPtr window, IntPtr extra) {
      if (Listed(window)) found.Add(window);
      return found.Count < 60;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  public static bool Listed(IntPtr window) {
    if (!IsWindowVisible(window) || GetWindowTextLength(window) == 0) return false;
    int cloaked; if (DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
    int extended = GetWindowLong(window, -20);
    if ((extended & 0x80) != 0 || ClassOf(window) == "Progman") return false;
    return !Owned(window) || (extended & 0x40000) != 0;
  }
  public static void BringToFront(IntPtr window) { if (IsIconic(window)) ShowWindow(window, 9); SetForegroundWindow(window); }
}
'@
`;

// The only part that names real UI Automation classes the rules call. A test puts pretend ones under the same names.
const SETUP = String.raw`
$auto = [Windows.Automation.AutomationElement]
# Without these, plain Windows controls are only nameless panes and a password box does not say it is one. The first line
# has to come before the second, and a failure here must end the script.
[void]$auto::RootElement
$proxies = [Reflection.AssemblyName]::new(($auto.Assembly.FullName -replace '^UIAutomationClient', 'UIAutomationClientsideProviders'))
[Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($proxies)

$request = [Windows.Automation.CacheRequest]::new()
foreach ($property in @(
  $auto::RuntimeIdProperty, $auto::ControlTypeProperty, $auto::NameProperty, $auto::AutomationIdProperty, $auto::ClassNameProperty,
  [Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty, $auto::IsPasswordProperty, $auto::IsEnabledProperty, $auto::IsOffscreenProperty, $auto::BoundingRectangleProperty,
  $auto::IsKeyboardFocusableProperty, $auto::NativeWindowHandleProperty, $auto::IsDialogProperty, $auto::IsValuePatternAvailableProperty,
  $auto::IsTextPatternAvailableProperty,
  [Windows.Automation.ValuePattern]::IsReadOnlyProperty, [Windows.Automation.WindowPattern]::IsModalProperty,
  $auto::IsTogglePatternAvailableProperty, [Windows.Automation.TogglePattern]::ToggleStateProperty
)) { $request.Add($property) }
[void]$request.Activate()
$walker = [Windows.Automation.TreeWalker]::ControlViewWalker
$rawWalker = [Windows.Automation.TreeWalker]::RawViewWalker

function Get-Shown($elements) {
  foreach ($element in $elements) {
    try {
      $now = $element.Current; $box = $now.BoundingRectangle
      if ($now.IsOffscreen -or $box.IsEmpty -or $box.Width -lt 4 -or $box.Height -lt 4) { continue }
      @{ Name = [string]$now.Name; X = [int][Math]::Floor($box.X + $box.Width / 2); Y = [int][Math]::Floor($box.Y + $box.Height / 2) }
    } catch {}
  }
}
# The apps on the taskbar, without Start, Search and the icons next to the clock.
function Get-TaskbarApps {
  $ofKind = [Windows.Automation.PropertyCondition]::new($auto::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
  foreach ($class in 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd') {
    foreach ($bar in $auto::RootElement.FindAll('Children', [Windows.Automation.PropertyCondition]::new($auto::ClassNameProperty, $class))) {
      Get-Shown ($bar.FindAll('Descendants', $ofKind) | Where-Object { @('StartButton', 'SearchButton', 'TaskViewButton', 'WidgetsButton', 'SystemTrayIcon') -notcontains $_.Current.AutomationId })
    }
  }
}
function Test-Taskbar([int]$x, [int]$y) { return @('Shell_TrayWnd', 'Shell_SecondaryTrayWnd') -contains [YapYapAgent]::ClassOf([YapYapAgent]::RootAt($x, $y)) }
# What Windows Search has found so far, best match first.
function Get-SearchResults([IntPtr]$window) {
  $ofKind = [Windows.Automation.PropertyCondition]::new($auto::ControlTypeProperty, [Windows.Automation.ControlType]::ListItem)
  Get-Shown ($auto::FromHandle($window).FindAll('Descendants', $ofKind))
}
# Every app in the Start menu, by name.
function Get-AppNames { (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder').Items() | ForEach-Object { [string]$_.Name } }
# What the search shows now, to tell when it has stopped changing.
function Get-SearchLook([IntPtr]$window) {
  $frame = [int[]]([YapYapAgent]::Frame($window) -split ',')
  $wide = [Math]::Max(1, $frame[2] - $frame[0]); $high = [Math]::Max(1, [int](($frame[3] - $frame[1]) / 2))
  $picture = [Drawing.Bitmap]::new($wide, $high); $graphics = [Drawing.Graphics]::FromImage($picture)
  $small = [Drawing.Bitmap]::new($picture.Width -shr 3, $picture.Height -shr 3); $shrink = [Drawing.Graphics]::FromImage($small)
  $stream = [IO.MemoryStream]::new()
  try {
    $graphics.CopyFromScreen($frame[0], $frame[1], 0, 0, $picture.Size)
    $shrink.DrawImage($picture, 0, 0, $small.Width, $small.Height)
    $small.Save($stream, [Drawing.Imaging.ImageFormat]::Bmp)
    return [Convert]::ToBase64String($hasher.ComputeHash($stream.ToArray()))
  } catch { return '' } finally { $graphics.Dispose(); $shrink.Dispose(); $picture.Dispose(); $small.Dispose(); $stream.Dispose() }
}
function Find-ById([int[]]$id) {
  return $root.FindFirst([Windows.Automation.TreeScope]::Subtree, [Windows.Automation.PropertyCondition]::new($auto::RuntimeIdProperty, $id))
}
`;

// Reading controls: shared by observe and by every action.
const READING = String.raw`
$hasher = [Security.Cryptography.SHA256]::Create()
$nodes = @{}

# One control and everything that is judged about it, from one cached read.
function Get-Node($element) {
  $state = $element.Cached
  $id = $element.GetCachedPropertyValue($auto::RuntimeIdProperty) -join ','
  if (!$id) { throw 'no runtime id' }
  if ($nodes.ContainsKey($id)) { return $nodes[$id] }
  $box = $state.BoundingRectangle
  $kind = $state.ControlType.ProgrammaticName -replace '^ControlType\.', ''
  $window = [IntPtr]::new($state.NativeWindowHandle)
  $isEditWindow = $window -ne [IntPtr]::Zero -and $state.ClassName -match 'edit'
  $style = if ($isEditWindow) { [YapYapAgent]::Style($window) } else { 0 }
  # Asked through a method, because PowerShell turns a property that fails into $null, which would read as "no password".
  $password = $element.GetCachedPropertyValue($auto::IsPasswordProperty)
  if ($password -isnot [bool]) { throw 'nobody knows whether this is a password field' }
  # A password box that UI Automation does not recognise still has the password style.
  $password = $password -or ($style -band 0x20) -ne 0
  $node = @{
    Element = $element; Id = $id; Kind = $kind; Name = [string]$state.Name; AutomationId = [string]$state.AutomationId
    ClassName = [string]$state.ClassName; Password = $password; Enabled = $state.IsEnabled; Offscreen = $state.IsOffscreen
    Dialog = $element.GetCachedPropertyValue($auto::IsDialogProperty) -eq $true
    Focusable = $state.IsKeyboardFocusable; EditWindow = $isEditWindow; Style = $style
    HasValue = $element.GetCachedPropertyValue($auto::IsValuePatternAvailableProperty) -eq $true
    HasText = $element.GetCachedPropertyValue($auto::IsTextPatternAvailableProperty) -eq $true
    NativeText = $window -ne [IntPtr]::Zero -and $state.ClassName -match 'edit|scintilla'
    ReadOnly = $element.GetCachedPropertyValue([Windows.Automation.ValuePattern]::IsReadOnlyProperty) -ne $false
    # 'On' or 'Off' for a switch. Its name often stays the same: Discord's "Mute" is called that while muted too.
    Switch = if ($element.GetCachedPropertyValue($auto::IsTogglePatternAvailableProperty) -eq $true) { [string]$element.GetCachedPropertyValue([Windows.Automation.TogglePattern]::ToggleStateProperty) } else { '' }
    # A row of a menu that has a menu of its own, which is closed.
    Closed = $kind -eq 'MenuItem' -and [string]$element.GetCachedPropertyValue([Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty) -eq 'Collapsed'
    Box = if ($box.IsEmpty) { @(0, 0, 0, 0) } else { @([int]$box.Left, [int]$box.Top, [int]$box.Right, [int]$box.Bottom) }
  }
  # Windows names a control without a label after its text, which here is the password. A label cannot be told from that.
  if ($password -and ($window -ne [IntPtr]::Zero -or $kind -ne 'Edit')) { $node.Name = '' }
  $nodes[$id] = $node
  return $node
}
# The same control again, as it is now and not as it was remembered.
function Read-Again($element) {
  $nodes.Clear()
  return (Get-Node ($element.GetUpdatedCache($request)))
}
function Test-Inside($box, $around) { return $box[0] -ge $around[0] -and $box[1] -ge $around[1] -and $box[2] -le $around[2] -and $box[3] -le $around[3] }
function Get-Up($node) {
  if ($node.ContainsKey('Up')) { return $node.Up }
  # Asking for a parent is slow in windows with many controls. When observe came down from a control and one of its
  # children names it as the parent, its other children are taken to have the same one.
  $from = $node.From
  if ($from -and $from.Agreed) { $node.Up = $from; return $from }
  $parent = $walker.GetParent($node.Element, $request)
  $node.Up = if ($parent) { Get-Node $parent } else { $null }
  if ($from -and $node.Up -and $node.Up.Id -eq $from.Id) { $from.Agreed = $true }
  return $node.Up
}
# Browsers call the menu that opens beside a row of another menu "off screen", because it is drawn outside of that one, and
# at its place they even name what lies behind it. It is open all the same: a closed one is not there at all.
function Test-InSubmenu($node) {
  $own = $null
  $up = $node
  for ($depth = 0; $up -and $depth -lt 16; $depth++) {
    if ($up.Kind -eq 'Menu') {
      if (!$up.Offscreen) { return $null -ne $own }
      if (!$own) {
        $own = $up
        if (!(Test-Inside $node.Box $own.Box) -or !(Test-Inside $own.Box ([int[]]([YapYapAgent]::Frame($hwnd) -split ',')))) { return $false }
      }
    }
    $up = Get-Up $up
  }
  return $false
}
# Name of the nearest dialog or window around the control, below the front window itself. $null when it cannot be told.
# On the way it notes whether the control is the app's own: with a document around it, it belongs to a page, which can call
# a field whatever it likes.
function Get-Context($node) {
  # What lies around a control is the same for all controls next to it, so every parent remembers it.
  $path = [Collections.Generic.List[object]]::new()
  $up = Get-Up $node
  while ($up -and $up.Id -ne $rootId -and !$up.Around -and $path.Count -lt 80) { $path.Add($up); $up = Get-Up $up }
  $around = if (!$up) { @{ Name = ''; Page = $true } } # without the front window at the top nobody knows what was above
    elseif ($up.Id -eq $rootId) { @{ Name = ''; Page = $false } }
    elseif ($up.Around) { $up.Around }
    else { @{ Name = $null; Page = $true } }
  for ($i = $path.Count - 1; $i -ge 0; $i--) {
    $one = $path[$i]
    if ($one.Kind -eq 'Window' -or $one.Dialog) { $around = @{ Name = $one.Name; Page = $around.Page -or $one.Kind -eq 'Document' } }
    elseif ($one.Kind -eq 'Document' -and !$around.Page) { $around = @{ Name = $around.Name; Page = $true } }
    $one.Around = $around
  }
  $node.OwnUi = !$around.Page
  return $around.Name
}
$terminalNames = @(${list(AGENT_TERMINAL_RULE.nameWords)})
$terminalIds = @(${list(AGENT_TERMINAL_RULE.idWords)})
function Test-Word([string]$text, $words) {
  foreach ($word in $words) { if ($text.IndexOf($word, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true } }
  return $false
}
function Test-Terminal($node) {
  for ($depth = 0; $node -and $depth -lt ${AGENT_TERMINAL_RULE.depth}; $depth++) {
    if ($null -eq $node.Shell) { $node.Shell = (Test-Word $node.Name $terminalNames) -or (Test-Word ($node.AutomationId -replace '${AGENT_TERMINAL_RULE.notIds}', '') $terminalIds) -or (Test-Word ($node.ClassName -replace '${AGENT_TERMINAL_RULE.notIds}', '') $terminalIds) }
    if ($node.Shell) { return $true }
    $node = Get-Up $node
  }
  return $false
}
# '' for an ordinary window, otherwise its title after a mark.
function Get-DialogTitle {
  $state = $root.GetUpdatedCache($request)
  $modal = $state.GetCachedPropertyValue([Windows.Automation.WindowPattern]::IsModalProperty) -eq $true
  if ($modal -or [YapYapAgent]::Owned($hwnd) -or [YapYapAgent]::ClassOf($hwnd) -eq '#32770') { return 'dialog:' + $state.Cached.Name }
  return ''
}
# Equal stamps mean that the risk decision and the approved card still describe this control.
function Get-Stamp($node, $context, $dialog) {
  if ($null -eq $context) { $context = '?' }
  $parts = foreach ($part in @($node.Kind, $node.Name, $node.AutomationId, $context, $node.Password, $node.Enabled, $node.OwnUi, $node.Switch, $dialog)) {
    $text = [string]$part
    # With its length in front, no text can pass for the end of one part and the start of the next.
    '{0}:{1}' -f $text.Length, $text
  }
  $hash = $hasher.ComputeHash([Text.Encoding]::Unicode.GetBytes($parts -join ''))
  return '{0}|{1}|{2}' -f $node.Id, ($node.Box -join ','), ([BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
}
function Get-StampNow($node) { return (Get-Stamp $node (Get-Context $node) (Get-DialogTitle)) }
# Throws when the focus cannot be read. Written plainly as $auto::FocusedElement, PowerShell would hide the error and answer
# $null, the same as "nothing has the focus".
function Get-Focused {
  $nodes.Clear()
  $element = $auto.GetProperty('FocusedElement').GetValue($null)
  if (!$element) { return $null }
  $node = Get-Node $element # it comes with the cached properties, because the request is active
  # The keys still go to the search box while one of its suggestions is marked, although Windows names the suggestion.
  if ($script:searchBox -and $node.Kind -eq 'ListItem') { return (Read-Again $script:searchBox.Element) }
  return $node
}
function Get-ProcessName([uint32]$process) {
  $file = [YapYapAgent]::PathOf($process)
  if ($file) { return [IO.Path]::GetFileNameWithoutExtension($file) }
  try { return (Get-Process -Id $process).ProcessName } catch { return '' }
}
function Test-Editable($node) {
  # A search box with suggestions. A list that only opens to choose from holds no text to put a cursor in.
  if ($node.Kind -eq 'ComboBox') { return $node.Enabled -and $node.HasValue -and $node.HasText -and !$node.ReadOnly }
  if (!$node.Enabled -or @('Edit', 'Document', 'Group', 'Custom', 'Pane') -notcontains $node.Kind) { return $false }
  if ($node.HasValue) { return !$node.ReadOnly }
  if ($node.EditWindow) { return ($node.Style -band 0x800) -eq 0 }
  return $node.Kind -eq 'Edit' -and $node.Focusable
}
$noTyping = @(${list(AGENT_NO_TYPING)})
$codeEditors = @(${list(AGENT_CODE_EDITORS)})
$browsers = @(${list(AGENT_BROWSERS)})
# True when only the frame of the app is known to have the focus. Keys would then go to a part nobody has named, which in
# many apps can be a terminal.
function Test-Frame($node) {
  $inCodeEditor = $codeEditors -contains (Get-ProcessName ([YapYapAgent]::ProcessOf($hwnd)))
  if (!$node) { return $inCodeEditor }
  if ($node.Id -eq $rootId) { return $true }
  if ($node.Kind -eq 'Window' -or $node.Kind -eq 'Pane') { return !($node.HasValue -or $node.HasText -or $node.NativeText) }
  # The whole page of an editor built like a web page. A pane with an id of its own is a real part of the editor.
  if ($inCodeEditor -and $node.Kind -eq 'Document' -and @('', 'RootWebArea') -contains $node.AutomationId) { return !(Test-Editable $node) }
  return $false
}
# Never called for a password field. $null when it cannot be read.
function Get-Text($node, [int]$max) {
  try {
    # Some message boxes have no value, only text.
    if ($node.Kind -eq 'Document' -or (!$node.HasValue -and $node.HasText)) {
      return $node.Element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText($max)
    }
    if ($node.HasValue) { return Get-Short ($node.Element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value) $max }
  } catch {}
  return $null
}
# What is selected in the list around a focused item, $null when nobody can tell. Told says how many items, '1 this' when it
# is only that one. Mark stands for which ones, with their names, because the ids are only places in the list and another
# file can take one. Beyond ${AGENT_NAMED_ITEMS} the names are left out, because there can be thousands.
function Get-Selection($node) {
  for ($depth = 0; $node -and $depth -lt 4 -and @('ListItem', 'DataItem') -notcontains $node.Kind; $depth++) { $node = Get-Up $node }
  if (!$node) { return $null }
  try {
    $holder = $node.Element.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.SelectionContainer
    $selected = $holder.GetCurrentPattern([Windows.Automation.SelectionPattern]::Pattern).Current.GetSelection()
    if ($null -eq $selected) { return $null }
    $ids = [string[]]@(foreach ($item in $selected) { $item.GetRuntimeId() -join ',' })
    if ($ids -contains '') { return $null }
    $parts = $ids
    $names = $null
    if ($ids.Count -le ${AGENT_NAMED_ITEMS}) {
      $names = [string[]]@(foreach ($item in $selected) { [string]$item.Current.Name })
      foreach ($name in $names) { if (!$name.Trim()) { return $null } }
      $parts = [string[]]@(for ($i = 0; $i -lt $ids.Count; $i++) { '{0}:{1}:{2}' -f $ids[$i], $names[$i].Length, $names[$i] })
      $names = [string[]]@(foreach ($name in $names) { Get-Short $name ${NAME_CAP} })
    }
    $told = if ($ids.Count -eq 1 -and $ids[0] -ceq $node.Id) { '1 this' } else { [string]$ids.Count }
    [Array]::Sort($parts, [StringComparer]::Ordinal)
    return @{ Told = $told; Mark = Get-Mark ($parts -join ';'); Names = $names }
  } catch { return $null }
}
# Stands for a text without holding it. Equal marks mean that nothing in it changed.
function Get-Mark($text) {
  if ($null -eq $text) { return 'none' }
  $hash = $hasher.ComputeHash([Text.Encoding]::Unicode.GetBytes([string]$text))
  return '{0}:{1}' -f ([string]$text).Length, ([BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
}
function Get-Short([string]$text, [int]$max) { if ($text.Length -gt $max) { return $text.Substring(0, $max) } return $text }
function Get-AppOf([uint32]$process) {
  $file = [YapYapAgent]::PathOf($process)
  if (!$file) { try { return (Get-Process -Id $process).ProcessName } catch { return '' } }
  try { $label = ([string][Diagnostics.FileVersionInfo]::GetVersionInfo($file).FileDescription).Trim() } catch { $label = '' }
  if ($label) { return (Get-Short $label 100) }
  return [IO.Path]::GetFileNameWithoutExtension($file)
}
`;

const OBSERVE = String.raw`
function Get-OtherWindows {
  foreach ($window in [YapYapAgent]::Windows()) {
    if ($window -ne $hwnd) { @{ hwnd = $window.ToInt64().ToString(); app = Get-AppOf ([YapYapAgent]::ProcessOf($window)) } }
  }
}
# For when Yap Yap's own window is in front: what else is open, and nothing about that window.
function Show-Windows {
  $json = ConvertTo-Json -InputObject @{ windows = @(Get-OtherWindows) } -Depth 3 -Compress
  [Console]::Out.WriteLine($json)
}
# All text of the largest page or document in the window, or else its labels. Nothing at all when there is a password field.
function Show-Text {
  $within = [Windows.Automation.TreeScope]::Descendants
  $is = { param($property, $value) [Windows.Automation.PropertyCondition]::new($property, $value) }
  if ($root.FindFirst($within, (& $is $auto::IsPasswordProperty $true))) { return }
  $best = $null; $size = 0
  $pages = $root.FindAll($within, [Windows.Automation.AndCondition]::new((& $is $auto::IsTextPatternAvailableProperty $true), (& $is $auto::IsOffscreenProperty $false),
    [Windows.Automation.OrCondition]::new((& $is $auto::ControlTypeProperty ([Windows.Automation.ControlType]::Document)), (& $is $auto::ControlTypeProperty ([Windows.Automation.ControlType]::Edit)))))
  foreach ($page in $pages) {
    $box = $page.Current.BoundingRectangle
    if (!$box.IsEmpty -and $box.Width * $box.Height -gt $size) { $best = $page; $size = $box.Width * $box.Height }
  }
  $text = ''
  # A line to type in is not what the window is about.
  if ($best -and $best.Current.BoundingRectangle.Height -gt 100) { $text = $best.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(60000) }
  if (!$text.Trim()) {
    $names = [Collections.Generic.List[string]]::new()
    foreach ($label in $root.FindAll($within, (& $is $auto::ControlTypeProperty ([Windows.Automation.ControlType]::Text)))) { if ($names.Count -lt 1500 -and $label.Current.Name) { $names.Add($label.Current.Name) } }
    $text = $names -join ' '
  }
  if ([YapYapDesk]::Front() -ne $hwnd) { return }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ text = (Get-Short $text 60000) } -Compress))
}
# File Explorer lists only the files in view as controls. The others are known by name, and have no place yet.
function Get-UnseenFiles($list) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $holder = $list.GetCurrentPattern([Windows.Automation.ItemContainerPattern]::Pattern)
  $file = $null
  for ($n = 0; $n -lt 3000 -and $clock.ElapsedMilliseconds -lt 300; $n++) {
    $file = $holder.FindItemByProperty($file, $null, $null)
    if (!$file) { return }
    if ($file.Current.BoundingRectangle.IsEmpty) { Get-Short $file.Current.Name ${NAME_CAP} }
  }
}
function Show-Observation {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $always = @('Button', 'Hyperlink', 'CheckBox', 'RadioButton', 'TabItem', 'MenuItem', 'ListItem', 'SplitButton', 'TreeItem', 'ComboBox', 'Edit', 'Slider', 'Spinner', 'DataItem', 'HeaderItem')
  # What is inside these only repeats them.
  $leaves = @('Button', 'Hyperlink', 'CheckBox', 'RadioButton', 'Edit', 'Text', 'Image', 'Slider', 'ScrollBar', 'ProgressBar', 'Separator', 'Thumb')
  # False as soon as a part of the window could not be read: then nobody knows whether it shows a password field.
  $complete = $true
  $focused = $null
  try {
    $focused = Get-Focused
    # A browser names the focused part of a page only after it has been asked once.
    if ($focused -and (Test-Frame $focused)) { Start-Sleep -Milliseconds 250; $focused = Get-Focused }
  } catch { $complete = $false }
  $title = Get-DialogTitle
  $top = Get-Node ($root.GetUpdatedCache($request))
  $seen = @{}
  $front = [Collections.Generic.List[object]]::new()
  $texts = [Collections.Generic.List[object]]::new()
  $hidden = [Collections.Generic.List[object]]::new()
  $anyPassword = $focused -and $focused.Password
  # Where they are, so that a picture of the window can be covered there.
  $secrets = [Collections.Generic.List[object]]::new()
  if ($anyPassword) { $secrets.Add($focused.Box) }
  $files = $null
  $stack = [Collections.Generic.Stack[object]]::new()
  $later = [Collections.Generic.Queue[object]]::new()
  $stack.Push($top)
  $frame = [int[]]([YapYapAgent]::Frame($hwnd) -split ',')
  # An open menu goes first, or a large window uses up the time before it is reached. It holds the focus or the mouse.
  $mouse = [YapYapDesk]::Position()
  $under = $null
  try { if ($mouse) { $under = Get-Node $auto::FromPoint([Windows.Point]::new($mouse[0], $mouse[1])) } } catch {}
  foreach ($node in @($under, $focused)) {
    $menu = $null
    try { for ($depth = 0; $node -and $node.Id -ne $top.Id -and $depth -lt 12; $depth++) { if ($node.Kind -eq 'Menu') { $menu = $node }; $node = Get-Up $node } } catch {}
    # The mouse can be over another window, and that one's menu is not for this list.
    if ($menu -and [YapYapAgent]::RootAt([int](($menu.Box[0] + $menu.Box[2]) / 2), [int](($menu.Box[1] + $menu.Box[3]) / 2)) -eq $hwnd) { $menu.InMenu = !$menu.Offscreen; $stack.Push($menu) }
  }
  while ($stack.Count -or $later.Count) {
    if ($seen.Count -ge 2000 -or (Test-Cancelled)) { $complete = $false; break }
    $node = if ($stack.Count) { $stack.Pop() } else { $later.Dequeue() }
    if ($seen.ContainsKey($node.Id)) { continue }
    $seen[$node.Id] = $true
    if ($node.ClassName -ceq 'UIItemsView') { $files = $node }
    if ($node.Password) { $anyPassword = $true; $secrets.Add($node.Box) }
    if ($node.Id -ne $top.Id -and (!$focused -or $node.Id -ne $focused.Id)) {
      $wanted = $always -contains $node.Kind -or ($node.Name.Trim() -and ($node.Kind -eq 'Text' -or $node.Kind -eq 'Document' -or $node.Focusable)) -or (Test-Editable $node)
      if ($wanted) {
        if ($node.Offscreen -or $node.Box[2] -le $node.Box[0]) { $hidden.Add($node) }
        elseif ($node.Kind -eq 'Text') { $texts.Add($node) }
        else { $front.Add($node) }
      }
    }
    if ($node.Id -ne $top.Id -and $leaves -contains $node.Kind) { continue }
    # Out of time: what was already read still counts, but nothing more is asked of the window.
    if ($clock.ElapsedMilliseconds -gt 1200) { $complete = $false; continue }
    try {
      $children = $node.Element.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)
      for ($i = $children.Count - 1; $i -ge 0; $i--) {
        $child = Get-Node $children[$i]
        $child.From = $node
        # Its place in the tree tells the same as Test-InSubmenu, without asking for the parents.
        $child.InMenu = $node.InMenu -or ($child.Kind -eq 'Menu' -and !$child.Offscreen)
        if ($child.Offscreen -and $child.Box[2] -gt $child.Box[0] -and $(if ($node.Popup) { Test-Inside $child.Box $node.Box } else { $child.Kind -eq 'Menu' -and $node.InMenu -and (Test-Inside $child.Box $frame) })) {
          $child.Popup = $true
          $child.Offscreen = $false
        }
        if ($child.Offscreen) { $later.Enqueue($child) } else { $stack.Push($child) }
      }
    } catch { $complete = $false }
  }
  $chosen = [Collections.Generic.List[object]]::new()
  if ($focused) { $chosen.Add($focused) }
  # When not everything fits, the fields come first, so that the search box of a long list of files is there. In such a
  # list every name is a field too.
  $away = {
    if (!$mouse) { return 0 }
    $box = $_.Box
    [Math]::Max(0, [Math]::Max($box[0] - $mouse[0], $mouse[0] - $box[2])) + [Math]::Max(0, [Math]::Max($box[1] - $mouse[1], $mouse[1] - $box[3]))
  }
  if ($front.Count -ge 150) {
    $fields = [Collections.Generic.List[object]]::new()
    $others = [Collections.Generic.List[object]]::new()
    foreach ($node in $front) { if ($node.AutomationId -notlike 'System.*' -and (Test-Editable $node)) { $fields.Add($node) } else { $others.Add($node) } }
    # Then what lies by the mouse: a menu that has just opened comes last in many windows, and it is what matters now.
    $near = @{}
    if ($mouse) { foreach ($node in @($others | Sort-Object $away | Select-Object -First 40)) { $near[$node.Id] = $true; $fields.Add($node) } }
    foreach ($node in $others) { if (!$near.ContainsKey($node.Id)) { $fields.Add($node) } }
    $front = $fields
  }
  # The rows of many menus are nothing but text. In a window full of buttons they get places of their own, by the mouse first.
  $besides = [Collections.Generic.List[object]]::new()
  if ($mouse -and $front.Count + $texts.Count -ge 150) {
    $near = @{}
    foreach ($node in @($texts | Sort-Object $away | Select-Object -First ${NEAR_TEXTS})) { $near[$node.Id] = $true }
    $rest = [Collections.Generic.List[object]]::new()
    foreach ($node in $texts) { if ($near.ContainsKey($node.Id)) { $besides.Add($node) } else { $rest.Add($node) } }
    $texts = $rest
  }
  foreach ($group in @($front, $besides, $texts, $hidden)) {
    $most = if ([object]::ReferenceEquals($group, $besides)) { ${150 + NEAR_TEXTS} } else { 150 }
    foreach ($node in $group) { if ($chosen.Count -lt $most) { $chosen.Add($node) } else { $complete = $false } }
  }
  $process = [YapYapAgent]::ProcessOf($hwnd)
  $app = Get-ProcessName $process
  $elements = foreach ($node in $chosen) {
    try {
      $context = Get-Context $node
      $item = @{
        stamp = Get-Stamp $node $context $title; kind = $node.Kind; box = $node.Box
        name = Get-Short $node.Name ${NAME_CAP}; context = Get-Short ([string]$context) ${NAME_CAP}; automationId = Get-Short $node.AutomationId ${NAME_CAP}
      }
      # The risk rules need the whole text. When it does not fit, the driver is told, so that it does not trust the rest.
      if ($null -eq $context -or $node.Name.Length -gt ${NAME_CAP} -or $context.Length -gt ${NAME_CAP} -or $title.Length -gt ${NAME_CAP}) { $item.cut = $true }
      if ($node.AutomationId.Length -gt ${NAME_CAP}) { $item.cutId = $true }
      if ($node.Offscreen) { $item.offscreen = $true }
      # Not File, Edit and View at the top of a window: those open with a click.
      if ($node.Closed) { $above = Get-Up $node; if (!$above -or $above.Kind -ne 'MenuBar') { $item.submenu = $true } }
      if ($focused -and $node.Id -eq $focused.Id) {
        $item.focused = $true
        if (Test-Frame $node) { $item.frame = $true }
        if ($title -or $app -eq 'explorer') {
          $selection = Get-Selection $node
          if ($selection) { $item.selection = $selection.Told; $item.selectionMark = $selection.Mark; if ($null -ne $selection.Names) { $item.selectedNames = $selection.Names } }
        }
      }
      if ($node.OwnUi) { $item.ownUi = $true }
      if (!$node.Enabled) { $item.disabled = $true }
      if ($node.Switch -eq 'On' -or $node.Switch -eq 'Off') { $item.on = $node.Switch -eq 'On' }
      # The address bar and the search box of File Explorer differ only in what lies around them.
      if ($node.AutomationId -ceq '${EXPLORER_FIELD}') {
        $around = Get-Up $node
        if ($around) { $item.parentId = Get-Short $around.AutomationId ${NAME_CAP} }
      }
      if (Test-Terminal $node) { $item.terminal = $true }
      $editable = Test-Editable $node
      if ($editable) { $item.editable = $true }
      if ($node.Password) { $item.password = $true }
      elseif ($editable -or $node.Kind -eq 'Edit' -or $node.Kind -eq 'ComboBox') {
        $isFocused = $focused -and $node.Id -eq $focused.Id
        $value = Get-Text $node $(if ($isFocused) { ${MARK_CAP} } else { ${VALUE_CAP + 1} })
        if ($null -ne $value) {
          $item.value = Get-Short $value $(if ($isFocused) { ${FOCUSED_VALUE_CAP} } else { ${VALUE_CAP} })
          if ($item.value.Length -lt $value.Length) { $item.valueCut = $true }
          if ($isFocused -or !$item.valueCut) { $item.mark = Get-Mark $value }
        }
      }
      if ($editable -and ($node.Kind -eq 'Document' -or ($node.EditWindow -and ($node.Style -band 4)) -or $item.value -match '[\r\n]')) { $item.multiline = $true }
      $item
    } catch { $complete = $false }
  }
  # A program with more rights hides its controls, so nothing is known about its fields.
  if ([YapYapAgent]::Above($process)) { $complete = $false }
  $windows = Get-OtherWindows
  $unseen = @(if ($files -and $app -eq 'explorer') { try { Get-UnseenFiles $files.Element } catch {} })
  $result = @{
    window = @{ hwnd = $hwnd.ToInt64().ToString(); title = Get-Short $top.Name ${NAME_CAP}; process = $app; className = [YapYapAgent]::ClassOf($hwnd); dialog = [bool]$title }
    complete = $complete; password = [bool]$anyPassword; secrets = @($secrets); elements = @($elements); unseen = $unseen; windows = @($windows)
  }
  $json = ConvertTo-Json -InputObject $result -Depth 5 -Compress
  if ([YapYapDesk]::Front() -ne $hwnd) { return }
  [Console]::Out.WriteLine($json)
}
`;

// Sending input. `Stop-With` is the only way out, so there is always exactly one word that says what happened.
const ACTING = String.raw`
$script:moving = $false
function Stop-With([string]$word) {
  # The driver has to know where this script left the mouse, or it would take that for the user's hand.
  if ($script:moving -and $word -ne 'MOVED') {
    $at = [YapYapDesk]::Position()
    if (Test-YapYapPointer $script:yapYapLeftAt) { $word = '{0} {1},{2}' -f $word, $at[0], $at[1] }
  }
  [Console]::Out.WriteLine($word)
  [Console]::Out.Flush()
  exit 0
}
# What must hold before any input, '' when it does.
function Get-Refusal {
  if (Test-Cancelled) { return 'CANCELLED' }
  if ([YapYapAgent]::Held()) { return 'HELD' }
  if ([YapYapDesk]::Front() -ne $hwnd) { return 'WINDOW' }
  return ''
}
# Lets Yap Yap do its part (compare the picture, switch its Escape shortcut off) while this script is already running.
function Wait-Go {
  [Console]::Out.WriteLine('READY')
  [Console]::Out.Flush()
  for ($i = 0; $i -lt 150; $i++) {
    if (Test-Cancelled) { Stop-With 'CANCELLED' }
    if ($script:go) { return }
    Start-Sleep -Milliseconds 20
  }
  Stop-With 'LATE'
}
function Assert-Ready { $word = Get-Refusal; if ($word) { Stop-With $word } }
function Assert-Pointer { if (!(Test-YapYapPointer $expectedAt)) { Stop-With 'MOVED' } }

# The slow reading (parents, dialog, terminal) comes first and these come last, right before the input: one quick question
# to the control itself, then the keys, the front window and the mouse.
function Get-Own($node) {
  $node.Id, $node.Kind, $node.Name, $node.AutomationId, $node.Password, $node.Enabled, $node.Offscreen, $node.Switch, ($node.Box -join ',') -join [char]0
}
function Test-Same($node) {
  try { return (Get-Own (Read-Again $node.Element)) -ceq (Get-Own $node) } catch { return $false }
}

function Find-Target {
  $wanted = $env:YAPYAP_AGENT_TARGET
  if ($wanted.StartsWith('${UNSEEN_STAMP}')) { Stop-With 'HIDDEN' }
  $id, $box, $hash = $wanted -split '\|'
  $element = $null
  # Usually the control is right where it was, and asking that point is much faster than searching the window.
  $edges = [int[]]($box -split ',')
  try { $element = $auto::FromPoint([Windows.Point]::new(($edges[0] + $edges[2]) / 2, ($edges[1] + $edges[3]) / 2)) } catch {}
  for ($depth = 0; $element; $depth++) {
    if (($element.GetRuntimeId() -join ',') -ceq $id) { break }
    $element = if ($depth -lt 8) { $rawWalker.GetParent($element) } else { $null }
  }
  if (!$element) { $element = Find-ById ([int[]]($id -split ',')) }
  if (!$element) { Stop-With 'STALE' }
  $node = Read-Again $element
  if ((Get-StampNow $node) -cne $wanted) { Stop-With 'STALE' }
  return $node
}
# The middle of the part of the control that lies inside the window.
function Get-Middle($node) {
  if ($node.Offscreen -and !(Test-InSubmenu $node)) { Stop-With 'HIDDEN' }
  $frame = [int[]]([YapYapAgent]::Frame($hwnd) -split ',')
  $left = [Math]::Max($node.Box[0], $frame[0]); $top = [Math]::Max($node.Box[1], $frame[1])
  $right = [Math]::Min($node.Box[2], $frame[2]); $bottom = [Math]::Min($node.Box[3], $frame[3])
  if ($right - $left -lt 2 -or $bottom - $top -lt 2) { Stop-With 'HIDDEN' }
  return @([int][Math]::Floor(($left + $right) / 2), [int][Math]::Floor(($top + $bottom) / 2))
}

# An address bar, the Run box or the search box of a program that starts things. The rules have refused these already; this
# looks once more at the field that really has the focus.
$launchers = @(${list([...LAUNCHERS])})
function Test-RunsTyped($node) {
  $app = Get-ProcessName ([YapYapAgent]::ProcessOf($hwnd))
  if ($launchers -contains $app -or $node.AutomationId -eq '41477') { return $true }
  if (@('explorer', 'taskmgr') -notcontains $app) { return $false }
  $up = Get-Up $node
  if ($node.Name -eq 'Address Bar' -or $node.AutomationId -eq '12298' -or ($up -and $up.AutomationId -eq '12298')) { return $true }
  if ($app -ne 'explorer' -or $node.AutomationId -ne '${EXPLORER_FIELD}') { return $false }
  # Only the search box is known to run nothing. By its name only where nothing else tells, and that is English.
  if ($up -and $up.AutomationId) { return $up.AutomationId -cne '${EXPLORER_SEARCH}' }
  return $node.Name -notmatch '^\s*search\b'
}
# Enter, Space, letters and digits, also with modifiers, except for the few that write and run nothing.
$writing = @(13, 32) + (48..57) + (65..90)
$writesNothing = @(${list(WRITES_NOTHING.map((combo) => `17,${combo.slice(-1).toUpperCase().charCodeAt(0)}`))})
function Test-Writes([int[]]$keys) { return $writing -contains $keys[-1] -and $writesNothing -notcontains ($keys -join ',') }

function Invoke-Click {
  $node = Find-Target
  if (!$node.Enabled) { Stop-With 'DISABLED' }
  $x, $y = Get-Middle $node
  $element = $node.Element
  $id = $node.Id
  Assert-Pointer
  Assert-Ready
  $script:moving = $true
  $said = Invoke-YapYapGlideClick $x $y {
    # The whole stamp is what the user approved: it also holds the dialog around the control.
    try { $now = Read-Again $element; if ((Get-StampNow $now) -cne $env:YAPYAP_AGENT_TARGET) { return 'STALE' } } catch { return 'STALE' }
    if (!(Test-Same $now)) { return 'STALE' }
    $under = $null
    try { $under = $auto::FromPoint([Windows.Point]::new($x, $y)) } catch {}
    $onTarget = $false
    for ($depth = 0; $under -and $depth -lt 8; $depth++) {
      if (($under.GetRuntimeId() -join ',') -ceq $id) { $onTarget = $true; break }
      $under = $rawWalker.GetParent($under)
    }
    $word = Get-Refusal
    if ($word) { return $word }
    if (!$onTarget -and $now.Offscreen -and [YapYapAgent]::RootAt($x, $y) -eq $hwnd) { $onTarget = Test-InSubmenu $now }
    if (!$onTarget) { return 'covered' }
  }
  if ($said -ne 'covered') { Stop-With $(if ($said -eq 'clicked') { 'OK' } else { $said }) }
  # Something lies over the control, so it is activated without the mouse.
  $now = Read-Again $element
  $pattern = $null
  $verb = $null
  # A click selects a file. Invoking one opens it, and with that starts a program.
  if (@('ListItem', 'DataItem') -contains $now.Kind -and (Get-ProcessName ([YapYapAgent]::ProcessOf($hwnd))) -eq 'explorer' -and
    $element.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $verb = 'Select' }
  elseif ($element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $verb = 'Invoke' }
  elseif ($element.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $verb = 'Toggle' }
  elseif ($element.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $verb = 'Select' }
  elseif ($element.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
    # A button that opens a menu. Some pages name what lies around it instead of the button, so it can also look covered when it is not.
    $verb = switch ([string]$pattern.Current.ExpandCollapseState) { 'Collapsed' { 'Expand' } 'Expanded' { 'Collapse' } }
  }
  if (!$verb) { Stop-With 'COVERED' }
  $now = Read-Again $element
  if ((Get-StampNow $now) -cne $env:YAPYAP_AGENT_TARGET) { Stop-With 'STALE' }
  if (!(Test-Same $now)) { Stop-With 'STALE' }
  Assert-Ready
  if (!(Test-YapYapPointer $script:yapYapLeftAt)) { Stop-With 'MOVED' }
  # Said before, like DOWN: if this process is stopped in between, nobody may claim that nothing was pressed.
  Write-YapYapMark 'PRESSED'
  $pattern.$verb()
  Stop-With 'OK'
}

# Moves the mouse there and leaves it, so that what only shows under the mouse comes up: a submenu, a tip, hidden buttons.
function Invoke-Hover {
  $node = $null
  if ($env:YAPYAP_AGENT_TARGET) { $node = Find-Target; $x, $y = Get-Middle $node }
  else { $x, $y = [int[]]($env:YAPYAP_AGENT_POINT -split ',') }
  $check = {
    if (!$node -and [YapYapAgent]::Frame($hwnd) -cne $env:YAPYAP_AGENT_FRAME) { return 'STALE' }
    if ([YapYapAgent]::RootAt($x, $y) -ne $hwnd) { return $(if ($node) { 'COVERED' } else { 'STALE' }) }
    return (Get-Refusal)
  }
  $word = & $check
  if ($word) { Stop-With $word }
  Assert-Pointer
  $script:moving = $true
  if (!(Move-YapYapPointer $x $y)) { Stop-With 'MOVED' }
  Start-Sleep -Milliseconds 500
  if (!(Test-YapYapPointer $script:yapYapLeftAt)) { Stop-With 'MOVED' }
  $word = Get-Refusal
  if ($word) { Stop-With $word }
  Stop-With 'OK'
}

function Invoke-ClickAt {
  $x, $y = [int[]]($env:YAPYAP_AGENT_POINT -split ',')
  $recheck = {
    if ([YapYapAgent]::Frame($hwnd) -cne $env:YAPYAP_AGENT_FRAME -or [YapYapAgent]::RootAt($x, $y) -ne $hwnd) { return 'STALE' }
    return (Get-Refusal)
  }
  $word = & $recheck
  if ($word) { Stop-With $word }
  Wait-Go
  Assert-Pointer
  Assert-Ready
  $script:moving = $true
  $said = Invoke-YapYapGlideClick $x $y $recheck
  Stop-With $(if ($said -eq 'clicked') { 'OK' } elseif ($said -eq 'covered') { 'STALE' } else { $said })
}

function Invoke-Draw {
  $strokes = @($env:YAPYAP_AGENT_STROKES -split ';' | ForEach-Object { , [int[]]($_ -split ',') })
  # The window has to be where it was, with nothing over the ends of the stroke that comes next.
  $check = {
    param([int[]]$stroke)
    if ([YapYapAgent]::Frame($hwnd) -cne $env:YAPYAP_AGENT_FRAME -or [YapYapAgent]::RootAt($stroke[0], $stroke[1]) -ne $hwnd -or [YapYapAgent]::RootAt($stroke[-2], $stroke[-1]) -ne $hwnd) { return 'STALE' }
    return (Get-Refusal)
  }
  foreach ($stroke in $strokes) { $word = & $check $stroke; if ($word) { Stop-With $word } }
  Wait-Go
  Assert-Pointer
  Assert-Ready
  $script:moving = $true
  if (!(Move-YapYapPointer $strokes[0][0] $strokes[0][1])) { Stop-With 'MOVED' }
  # An app that has just switched to another tool misses the corners of the first line.
  Start-Sleep -Milliseconds 150
  foreach ($stroke in $strokes) {
    if (!(Test-YapYapPointer $script:yapYapLeftAt)) { Stop-With 'MOVED' }
    $word = & $check $stroke
    if ($word) { Stop-With $word }
    Write-YapYapMark 'DOWN'
    $made = [YapYapAgent]::Stroke($stroke, $yapYapMouseDown, $yapYapMouseUp)
    Write-YapYapMark 'UP'
    if (!$made) { Stop-With 'MOVED' }
    $script:yapYapLeftAt = @($stroke[-2], $stroke[-1])
  }
  Stop-With 'OK'
}

# The focused control has to be the one that was observed, 'none' when nothing had the focus.
function Get-JudgedFocus([string]$wanted) {
  $node = Get-Focused
  $stamp = if ($node) { Get-StampNow $node } else { 'none' }
  if ($stamp -cne $wanted) { Stop-With 'STALE' }
  # Undo, in a window that Yap Yap has just drawn in: that is no terminal, although a canvas does not tell what it is.
  $ownUndo = $env:YAPYAP_AGENT_DREW -ceq '1' -and $env:YAPYAP_AGENT_MODE -ceq 'keys' -and $env:YAPYAP_AGENT_KEYS -ceq '17,90'
  if (!$ownUndo -and (Test-Frame $node)) { Stop-With 'FRAME' }
  if (Test-Terminal $(if ($node) { $node } else { Read-Again $root })) { Stop-With 'BLOCKED' }
  return $node
}

function Assert-TypingAllowed { if ($noTyping -contains (Get-ProcessName ([YapYapAgent]::ProcessOf($hwnd)))) { Stop-With 'IDE' } }

function Invoke-Keys {
  Assert-TypingAllowed
  $keys = [int[]]($env:YAPYAP_AGENT_KEYS -split ',')
  $node = Get-JudgedFocus $env:YAPYAP_AGENT_FOCUS
  # Tab, Shift+Tab and Esc only leave a password field.
  if ($node -and $node.Password -and @('9', '16,9', '27') -notcontains $env:YAPYAP_AGENT_KEYS) { Stop-With 'SECRET' }
  # In Start, Enter on a result is for the user to allow, so here it is only about fields.
  if ($node -and (Test-Writes $keys) -and ($node.Kind -eq 'ComboBox' -or (Test-Editable $node)) -and (Test-RunsTyped $node)) { Stop-With 'COMMAND' }
  if ($env:YAPYAP_AGENT_WAIT) { Wait-Go }
  # Enter sends or opens what is in the field, so that has to be the text that was judged and shown.
  if ($env:YAPYAP_AGENT_VALUE) {
    if (!$node -or $node.Password -or (Get-Mark (Get-Text $node ${MARK_CAP})) -cne $env:YAPYAP_AGENT_VALUE) { Stop-With 'CHANGED' }
  }
  # Enter opens everything that is selected and Delete deletes it, so that has to be what was judged: 'none' when it could
  # not be read.
  if ($env:YAPYAP_AGENT_SELECTION) {
    $selection = Get-Selection $node
    $mark = if ($selection) { $selection.Mark } else { 'none' }
    if ($mark -cne $env:YAPYAP_AGENT_SELECTION) { Stop-With 'SELECTION' }
  }
  $now = Get-Focused
  $same = if ($node -and $now) { (Get-Own $now) -ceq (Get-Own $node) } else { !$node -and !$now }
  if (!$same) { Stop-With 'STALE' }
  # Said before the last checks, so that it takes no time between them and the key. If one of them ends the step, it says so.
  Write-YapYapMark 'PRESSED'
  Assert-Pointer
  Assert-Ready
  if (![YapYapAgent]::Combo($keys)) { Stop-With 'LOST' }
  for ($i = 1; $i -lt [int]$env:YAPYAP_AGENT_TIMES; $i++) {
    Start-Sleep -Milliseconds 25
    Assert-Pointer
    Assert-Ready
    if (![YapYapAgent]::Combo($keys)) { Stop-With 'LOST' }
  }
  Stop-With 'OK'
}

# For comparing texts: apps add line ends and marks of their own.
function Get-Flat([string]$text) { return ($text -replace '[\s\u200b\u200e\u200f\u2060\ufeff\ufffc]', '') }
# What is selected in a field, $null when nobody can tell.
function Get-Picked($node) {
  try {
    $ranges = @($node.Element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).GetSelection())
    return Get-Flat $(if ($ranges.Count) { $ranges[0].GetText(${MARK_CAP}) } else { '' })
  } catch { return $null }
}
# Selects all that the field holds, so that what is typed next takes its place.
function Select-FieldText($node, [string]$old) {
  Assert-Pointer
  Assert-Ready
  if (![YapYapAgent]::Combo(@(0x11, 0x41))) { Stop-With 'LOST' }
  Start-Sleep -Milliseconds 50
  $picked = Get-Picked $node
  if ($null -eq $picked -or $picked -ceq $old) { return }
  Start-Sleep -Milliseconds 120
  if ((Get-Picked $node) -ceq $old) { return }
  # Older fields do not know Ctrl+A. These two work there.
  $now = Get-Focused
  if (!$now -or $now.Id -cne $node.Id) { Stop-With 'STALE' }
  Assert-Pointer
  Assert-Ready
  if (![YapYapAgent]::Combo(@(0x11, 0x24)) -or ![YapYapAgent]::Combo(@(0x11, 0x10, 0x23))) { Stop-With 'LOST' }
  Start-Sleep -Milliseconds 80
  $picked = Get-Picked $node
  if ($picked -ceq $old) { return }
  # Either the app uses these keys for something else, or the field is empty and what it shows is a hint such as "Message Ana".
  # Only in an empty field there is nothing to select this way either.
  $now = Get-Focused
  if (!$now -or $now.Id -cne $node.Id) { Stop-With 'STALE' }
  Assert-Pointer
  Assert-Ready
  if (![YapYapAgent]::Combo(@(0x23)) -or ![YapYapAgent]::Combo(@(0x10, 0x24))) { Stop-With 'LOST' }
  Start-Sleep -Milliseconds 80
  $line = Get-Picked $node
  if (!$picked -and !$line) { return }
  if ($line -cne $old) { Stop-With 'UNSELECTED' }
}

# The name of a file in Explorer is no field until it is being renamed. Before that, what is typed on it jumps to another file,
# and Enter opens one. This starts the renaming, and gives back the field that comes up.
function Open-NameField($node) {
  $row = $node
  for ($depth = 0; $row -and $depth -lt 4 -and @('ListItem', 'DataItem') -notcontains $row.Kind; $depth++) { $row = Get-Up $row }
  if (!$row -or !(Test-Same $node)) { Stop-With 'STALE' }
  $name = Get-Flat $row.Name
  Assert-Pointer
  Assert-Ready
  try {
    $row.Element.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
    $row.Element.SetFocus()
  } catch { Stop-With 'NOFOCUS' }
  Start-Sleep -Milliseconds 80
  # F2 renames whatever is selected.
  $now = Get-Focused
  $selection = if ($now) { Get-Selection $now }
  if (!$selection -or @($selection.Names).Count -ne 1 -or (Get-Flat $selection.Names[0]) -cne $name) { Stop-With 'SELECTION' }
  Assert-Pointer
  Assert-Ready
  if (![YapYapAgent]::Combo(@(0x71))) { Stop-With 'LOST' }
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 50
    $now = Get-Focused
    if ($now -and $now.Kind -eq 'Edit' -and $now.AutomationId -notlike 'System.*' -and (Test-Editable $now) -and (Get-Flat (Get-Text $now ${MARK_CAP})) -ceq $name) { return $now }
  }
  Stop-With 'NORENAME'
}
# Whether this is a file in the folder that is open here, and no folder.
function Test-File([string]$name) {
  $places = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'))
  try { $places = @((New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.HWND -eq $hwnd.ToInt64() } | ForEach-Object { $_.Document.Folder.Self.Path }) + $places } catch {}
  $paths = @(foreach ($place in $places) { if ($place) { try { [IO.Path]::Combine($place, $name) } catch {} } })
  return @($paths | Where-Object { [IO.File]::Exists($_) }).Count -gt 0 -and @($paths | Where-Object { [IO.Directory]::Exists($_) }).Count -eq 0
}
# What people call a file mostly leaves out its ending, and without that Windows no longer knows what it is. When Explorer
# opens the field, all but the ending is selected. For a folder, everything is, and also after another click or Ctrl+A.
function Add-Ending([string]$text, $field, [string]$held) {
  $old = Get-Flat $held
  if (!$old -or $field.Kind -ne 'Edit' -or $text -match '\.[A-Za-z][A-Za-z0-9]{0,9}$' -or (Get-Flat $field.Name) -cne $old) { return $text }
  if ((Get-ProcessName ([YapYapAgent]::ProcessOf($hwnd))) -ne 'explorer') { return $text }
  $picked = Get-Picked $field
  $ending = if ($picked -and $picked -cne $old -and $old.StartsWith($picked, [StringComparison]::Ordinal)) { $old.Substring($picked.Length) } else { '' }
  if ($ending -notmatch '^\.[^.]{1,10}$') { $ending = if (Test-File $held) { [IO.Path]::GetExtension($held) } else { '' } }
  if ($ending -match '^\.[^.]{1,10}$') { return $text.TrimEnd() + $ending }
  return $text
}

# Some web apps draw their field anew after a letter and lose the next ones: of "Remnant 2" at once, the search of the Xbox
# app kept "Remnat 2" every time, up to 30 ms a letter, and all of it from 50 ms. Only for a field that holds nothing else.
function Repair-Typed($field, [string]$text) {
  if ($text.Length -gt 100 -or $text -match '[\r\n\t]') { return }
  $new = Get-Flat $text
  for ($i = 0; ; $i++) {
    $now = Get-Focused
    if (!$now -or $now.Id -cne $field.Id -or $now.Password) { return }
    $there = Get-Text $now ${MARK_CAP}
    if ($null -eq $there) { return }
    $there = Get-Flat $there
    if (!$there -or $there.Length -ge $new.Length) { return }
    # Letters are missing when what is there can be found in the text in the same order.
    $at = 0
    foreach ($letter in $new.ToCharArray()) { if ($at -lt $there.Length -and $there[$at] -ceq $letter) { $at++ } }
    if ($at -lt $there.Length) { return }
    # It may only not have told its new text yet.
    if ($i -ge 4) { break }
    Start-Sleep -Milliseconds 40
  }
  Select-FieldText $field $there
  foreach ($letter in [regex]::Matches($text, '[\ud800-\udbff][\udc00-\udfff]|[^\ud800-\udfff]')) {
    $now = Get-Focused
    if (!$now -or $now.Id -cne $field.Id) { Stop-With 'STALE' }
    if ($now.Password) { Stop-With 'SECRET' }
    Assert-Pointer
    Assert-Ready
    if (![YapYapAgent]::Text($letter.Value)) { Stop-With 'LOST' }
    Start-Sleep -Milliseconds 60
  }
}
function Invoke-Type {
  Assert-TypingAllowed
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:YAPYAP_AGENT_TEXT))
  $wanted = $env:YAPYAP_AGENT_FOCUS
  if ($env:YAPYAP_AGENT_TARGET) {
    $wanted = $env:YAPYAP_AGENT_TARGET
    $node = Find-Target
    if ($node.Password) { Stop-With 'SECRET' }
    if (!$node.Enabled) { Stop-With 'DISABLED' }
    # Before it gets the focus, because the address bar turns into another field then.
    if (Test-RunsTyped $node) { Stop-With 'COMMAND' }
    $now = Get-Focused
    if ($env:YAPYAP_AGENT_RENAME) { $first = Open-NameField $node }
    elseif (!$now -or $now.Id -cne $node.Id) {
      if (!(Test-Same $node)) { Stop-With 'STALE' }
      Assert-Pointer
      Assert-Ready
      try { $node.Element.SetFocus() } catch { Stop-With 'NOFOCUS' }
      Start-Sleep -Milliseconds 80
      $entered = $true
      # Select-FieldText proves it: the whole text of the box has to be selected then.
      if ($node.Kind -eq 'ComboBox' -and (Test-Editable $node) -and $env:YAPYAP_AGENT_REPLACE -and (Get-Flat (Get-Text $node ${MARK_CAP}))) { $script:searchBox = $node }
    }
  }
  if (!$first) { $first = Get-JudgedFocus $wanted }
  if (!$first) { Stop-With 'NOFOCUS' }
  if (Test-RunsTyped $first) { Stop-With 'COMMAND' }
  $old = ''
  if (Test-Editable $first) {
    $held = Get-Text $first ${MARK_CAP}
    if ($env:YAPYAP_AGENT_REPLACE) {
      # Only the text that the new one was written for may go.
      if ($env:YAPYAP_AGENT_REPLACE -cne 'none' -and (Get-Mark $held) -cne $env:YAPYAP_AGENT_REPLACE) { Stop-With 'CHANGED' }
      $old = Get-Flat $held
      $text = Add-Ending $text $first $held
      if ($old -or $null -eq $held) { Select-FieldText $first $old }
      if ($script:searchBox -and (!$old -or (Get-Picked $first) -cne $old)) { Stop-With 'UNSELECTED' }
    } elseif ($entered -and (Get-Flat $held)) {
      # A field that gets the focus this way can have its cursor before the text.
      Assert-Pointer
      Assert-Ready
      if (![YapYapAgent]::Combo(@(0x11, 0x23))) { Stop-With 'LOST' }
      Start-Sleep -Milliseconds 30
    }
  }
  # At most 20 characters at a time, never half of an emoji. A line break or a tab ends a piece, because the focus may move there.
  $breaks = '\r\n|[\r\n\u000b\u000c\u0085\u2028\u2029]'
  $pieces = [regex]::Matches($text, $breaks + '|\t|(?:[\ud800-\udbff][\udc00-\udfff]|[^\t\r\n\u000b\u000c\u0085\u2028\u2029]){1,20}')
  $typed = $false
  foreach ($piece in $pieces) {
    if ($typed) {
      $node = Get-Focused
      if ($node -and (Test-Terminal $node)) { Stop-With 'BLOCKED' }
    }
    $now = Get-Focused
    # A message box grows as text goes in, so after the first piece its place and name may differ. What it is may not.
    if (!$now -or $now.Id -cne $first.Id -or $now.Kind -cne $first.Kind -or $now.AutomationId -cne $first.AutomationId) { Stop-With 'STALE' }
    if ($now.Password) { Stop-With 'SECRET' }
    if (!$typed -and (Get-Own $now) -cne (Get-Own $first)) { Stop-With 'STALE' }
    Assert-Pointer
    Assert-Ready
    # Said before sending: if this process is stopped in between, the driver must not claim that nothing was typed.
    if (!$typed) { $typed = $true; [Console]::Out.WriteLine('TYPED'); [Console]::Out.Flush() }
    # Enter alone could send the message.
    if ($piece.Value -match ('^(?:' + $breaks + ')')) { $sent = [YapYapAgent]::Combo(@(0x10, 0x0D)); $pause = 60 }
    elseif ($piece.Value -ceq ([string][char]9)) { $sent = [YapYapAgent]::Combo(@(0x09)); $pause = 60 }
    else { $sent = [YapYapAgent]::Text($piece.Value); $pause = 10 }
    if (!$sent) { Stop-With 'LOST' }
    Start-Sleep -Milliseconds $pause
  }
  if ($old) {
    # The old text next to the new one means that it was not replaced. Whoever presses Enter now would send both.
    $new = Get-Flat $text
    for ($i = 0; $i -lt 8; $i++) {
      $now = Get-Focused
      if (!$now -or $now.Id -cne $first.Id) { break }
      $there = Get-Flat (Get-Text $now ${MARK_CAP})
      $at = $there.IndexOf($new, [StringComparison]::Ordinal)
      if ($at -ge 0 -and $new) {
        if ($there.Remove($at, $new.Length) -ceq $old) { Stop-With 'KEPT' }
        break
      }
      Start-Sleep -Milliseconds 50
    }
  }
  if ((Test-Editable $first) -and $null -ne $held -and ($env:YAPYAP_AGENT_REPLACE -or !(Get-Flat $held))) { Repair-Typed $first $text }
  Stop-With 'OK'
}

# A move in a word game: one word, and Enter. Many games draw their own field, so here nothing needs to have the focus.
function Invoke-Submit {
  Assert-TypingAllowed
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:YAPYAP_AGENT_TEXT))
  $node = Get-JudgedFocus $env:YAPYAP_AGENT_FOCUS
  if ($node -and $node.Password) { Stop-With 'SECRET' }
  if ($node -and (Test-RunsTyped $node)) { Stop-With 'COMMAND' }
  $field = $node -and (Test-Editable $node)
  Assert-Pointer
  Assert-Ready
  [Console]::Out.WriteLine('TYPED'); [Console]::Out.Flush()
  # A word that was not accepted can still be there.
  if ($field -and ![YapYapAgent]::Combo(@(0x11, 0x41))) { Stop-With 'LOST' }
  # A game without a real field listens to the keys themselves.
  $codes = @($text.ToLowerInvariant().ToCharArray() | ForEach-Object { [YapYapAgent]::KeyOf($_, $hwnd) })
  if (!$field -and $codes -notcontains 0) {
    foreach ($code in $codes) { if (![YapYapAgent]::Combo(@($code))) { Stop-With 'LOST' }; Start-Sleep -Milliseconds 8 }
  } elseif (![YapYapAgent]::Text($text)) { Stop-With 'LOST' }
  Start-Sleep -Milliseconds 40
  if ($field) { Repair-Typed $node $text }
  $now = Get-Focused
  if ($(if ($now) { $now.Id }) -cne $(if ($node) { $node.Id })) { Stop-With 'STALE' }
  Assert-Pointer
  Assert-Ready
  if (![YapYapAgent]::Combo(@(0x0D))) { Stop-With 'LOST' }
  Stop-With 'OK'
}

# Over these, or with the focus in them, the wheel changes a value instead of scrolling. Their text box lies inside them.
function Test-HoldsValue($node) {
  for ($depth = 0; $node -and $depth -lt 4; $depth++) {
    if (@('ComboBox', 'Slider', 'Spinner') -contains $node.Kind) { return $true }
    $node = Get-Up $node
  }
  return $false
}
function Invoke-Scroll {
  $node = if ($env:YAPYAP_AGENT_TARGET) { Find-Target } else { $null }
  if ($node) { $x, $y = Get-Middle $node }
  else {
    $frame = [int[]]([YapYapAgent]::Frame($hwnd) -split ',')
    $x = [int](($frame[0] + $frame[2]) / 2); $y = [int](($frame[1] + $frame[3]) / 2)
  }
  Assert-Pointer
  Assert-Ready
  $script:moving = $true
  if (!(Move-YapYapPointer $x $y)) { Stop-With 'MOVED' }
  $under = $auto::FromPoint([Windows.Point]::new($x, $y))
  if ($under -and (Test-HoldsValue (Read-Again $under))) { Stop-With 'VALUE' }
  if (Test-HoldsValue (Get-Focused)) { Stop-With 'VALUE' }
  if ($node) {
    $now = Read-Again $node.Element
    if ((Get-StampNow $now) -cne $env:YAPYAP_AGENT_TARGET -or !(Test-Same $now)) { Stop-With 'STALE' }
  }
  if ([YapYapAgent]::RootAt($x, $y) -ne $hwnd) { Stop-With 'COVERED' }
  Assert-Ready
  if (!(Test-YapYapPointer $script:yapYapLeftAt)) { Stop-With 'MOVED' }
  if ($env:YAPYAP_AGENT_ZOOM) {
    # Said before, so that nobody ends this process while Ctrl is down.
    Write-YapYapMark 'CTRL'
    $zoomed = [YapYapAgent]::Zoom($(if ($env:YAPYAP_AGENT_DIRECTION -ceq 'down') { -120 } else { 120 }), [int]$env:YAPYAP_AGENT_ZOOM)
    Write-YapYapMark 'UP'
    if (!$zoomed) { Stop-With 'LOST' }
    Stop-With 'OK'
  }
  if (![YapYapAgent]::Wheel($(if ($env:YAPYAP_AGENT_DIRECTION -ceq 'down') { -600 } else { 600 }))) { Stop-With 'LOST' }
  Stop-With 'OK'
}

# Lets the app itself scroll a control into view. This presses and chooses nothing.
function Invoke-Reveal {
  if ($env:YAPYAP_AGENT_TARGET.StartsWith('${UNSEEN_STAMP}')) {
    $name = $env:YAPYAP_AGENT_TARGET.Substring(${UNSEEN_STAMP.length})
    $list = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.PropertyCondition]::new($auto::ClassNameProperty, 'UIItemsView'))
    if (!$list) { Stop-With 'STALE' }
    $holder = $list.GetCurrentPattern([Windows.Automation.ItemContainerPattern]::Pattern)
    $file = $holder.FindItemByProperty($null, $auto::NameProperty, $name)
    # Two of one name, as "Hard" and "Hard" when the endings are hidden: only the user knows which.
    if (!$file -or $holder.FindItemByProperty($file, $auto::NameProperty, $name)) { Stop-With 'STALE' }
    Assert-Ready
    $pattern = $null
    if ($file.TryGetCurrentPattern([Windows.Automation.VirtualizedItemPattern]::Pattern, [ref]$pattern)) { $pattern.Realize(); Start-Sleep -Milliseconds 100; Assert-Ready }
    if ($file.TryGetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) { $pattern.ScrollIntoView() }
    Start-Sleep -Milliseconds 250
    Stop-With 'OK'
  }
  $node = Find-Target
  $pattern = $null
  if (!$node.Element.TryGetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) { Stop-With 'HIDDEN' }
  Assert-Ready
  $pattern.ScrollIntoView()
  Start-Sleep -Milliseconds 250
  Stop-With 'OK'
}

# What the user said in a few plain words, such as "scroll down" or "next tab". Nothing was read before it.
function Invoke-Instant {
  if ($env:YAPYAP_AGENT_KEYS) {
    $app = Get-ProcessName ([YapYapAgent]::ProcessOf($hwnd))
    $files = $app -eq 'explorer' -and $env:YAPYAP_AGENT_TABS -and [YapYapAgent]::ClassOf($hwnd) -ceq 'CabinetWClass'
    if (!$files -and $browsers -notcontains $app) { Stop-With 'ELSEWHERE' }
    Assert-Ready
    if (![YapYapAgent]::Combo([int[]]($env:YAPYAP_AGENT_KEYS -split ','))) { Stop-With 'LOST' }
    Stop-With 'OK'
  }
  $frame = [int[]]([YapYapAgent]::Frame($hwnd) -split ',')
  $x, $y = $expectedAt
  # Where the user points decides which part scrolls. The title and the toolbar do not, so then it is the middle.
  if ([YapYapAgent]::RootAt($x, $y) -ne $hwnd -or $y -lt $frame[1] + 120) {
    $x = [int](($frame[0] + $frame[2]) / 2); $y = [int](($frame[1] + $frame[3]) / 2)
    $script:moving = $true
    if (!(Move-YapYapPointer $x $y)) { Stop-With 'MOVED' }
  }
  $under = $auto::FromPoint([Windows.Point]::new($x, $y))
  if ($under -and (Test-HoldsValue (Read-Again $under))) { Stop-With 'VALUE' }
  if (Test-HoldsValue (Get-Focused)) { Stop-With 'VALUE' }
  if ([YapYapAgent]::RootAt($x, $y) -ne $hwnd) { Stop-With 'COVERED' }
  $left = if ($env:YAPYAP_AGENT_NOTCHES -ceq 'page') { [Math]::Max(3, [int](($frame[3] - $frame[1]) * 0.8 / 125)) } else { [int]$env:YAPYAP_AGENT_NOTCHES }
  while ($left -gt 0) {
    Assert-Ready
    # Windows passes the amount on as a small number, so a long way takes several turns.
    $turn = [Math]::Min(200, $left); $left -= $turn
    if (![YapYapAgent]::Wheel($(if ($env:YAPYAP_AGENT_DIRECTION -ceq 'down') { -120 } else { 120 }) * $turn)) { Stop-With 'LOST' }
    if ($left -gt 0) { Start-Sleep -Milliseconds 60 }
  }
  Stop-With 'OK'
}

# Opens an app the way a person does: its button on the taskbar, or else Windows Search. Nothing is started by a command.
function Get-Plain([string]$name) { return ($name.ToLowerInvariant() -replace '[^\p{L}\p{N}]', '') }
# "Edge" is what people call Microsoft Edge. Any other longer name can be another app: Visual Studio is not Visual Studio Code.
function Test-AppName([string]$label, [string]$wanted) {
  $plain = Get-Plain $label
  return $plain -ceq $wanted -or @('microsoft', 'google', 'mozilla', 'windows') -contains ($plain -replace ([regex]::Escape($wanted) + '$'), '')
}
# The name of an installed app as the Start menu and the search show it. Nothing is started here. $null when the list cannot be read.
function Get-InstalledName([string]$wanted) {
  try { $names = @(Get-AppNames | Where-Object { $_ }) } catch { return $null }
  if (!$names.Count) { return $null }
  $fits = @($names | Where-Object { Test-AppName $_ $wanted } | Sort-Object { (Get-Plain $_) -cne $wanted }, Length)
  if ($fits.Count) { return $fits[0] }
  return ''
}
function Close-Search([IntPtr]$window) {
  if ([YapYapDesk]::Front() -eq $window -and ![YapYapAgent]::Held()) { [void][YapYapAgent]::Combo(@(0x5B)) }
}
function Invoke-Open {
  $name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:YAPYAP_AGENT_NAME))
  $wanted = Get-Plain $name
  if (!$wanted) { Stop-With 'NOTFOUND' }
  # "Discord - 1 running window pinned"
  $buttons = @(Get-TaskbarApps | Where-Object { Test-AppName ($_.Name -replace '( - \d+ running windows?)?( pinned)?$', '') $wanted })
  Assert-Pointer
  Assert-Ready
  $script:moving = $true
  if ($buttons.Count -eq 1) {
    $x = $buttons[0].X; $y = $buttons[0].Y
    $said = Invoke-YapYapGlideClick $x $y {
      $word = Get-Refusal
      if ($word) { return $word }
      if (!(Test-Taskbar $x $y)) { return 'covered' }
    }
    if ($said -eq 'clicked') { Stop-With 'OK' }
    # A program that fills the screen can lie over the taskbar.
    if ($said -ne 'covered') { Stop-With $said }
    Assert-Ready
  } else { $script:yapYapLeftAt = $expectedAt }
  $installed = Get-InstalledName $wanted
  if ($installed -ceq '') { Stop-With 'NOTFOUND' }
  if ($installed) { $name = $installed; $wanted = Get-Plain $installed; Add-Type -AssemblyName System.Drawing }
  Assert-Ready
  if (![YapYapAgent]::Combo(@(0x5B, 0x53))) { Stop-With 'LOST' }
  $searching = [IntPtr]::Zero
  for ($i = 0; $i -lt 60 -and $searching -eq [IntPtr]::Zero; $i++) {
    Start-Sleep -Milliseconds 50
    $front = [YapYapDesk]::Front()
    if (@('searchhost', 'searchapp', 'searchui', 'startmenuexperiencehost') -contains (Get-ProcessName ([YapYapAgent]::ProcessOf($front)))) { $searching = $front }
    if (Test-Cancelled) { Stop-With 'CANCELLED' }
  }
  if ($searching -eq [IntPtr]::Zero) { Stop-With 'NOSEARCH' }
  # From here on, the search is the window in front that every check asks for.
  $hwnd = $searching
  Start-Sleep -Milliseconds 200
  $word = Get-Refusal
  if ($word) { Close-Search $searching; Stop-With $word }
  if (![YapYapAgent]::Text($name)) { Close-Search $searching; Stop-With 'LOST' }
  $look = ''; $still = 0
  $english = [Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName -eq 'en'
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 100
    $word = Get-Refusal
    if ($word) { Close-Search $searching; Stop-With $word }
    # "Paint, App, Press right to switch preview". A file or a page with that name is no app.
    $listed = @(Get-SearchResults $searching)
    $found = @($listed | Where-Object {
      $label, $kind = ($_.Name -split ',\s*')
      (Test-AppName $label $wanted) -and (!$english -or @($kind)[0] -eq 'App')
    })
    if (!$found.Count) {
      # Newer versions of Windows show the results without telling other programs what they are. The best match is on top then,
      # and it is the app: it was typed by its full name, and it is installed.
      if (!$installed -or $listed.Count) { continue }
      $now = Get-SearchLook $searching
      if ($now -and $now -ceq $look) { $still++ } else { $still = 0 }
      $look = $now
      if ($i -lt 6 -or ($still -lt 3 -and $i -lt 25)) { continue }
      $word = Get-Refusal
      if ($word) { Close-Search $searching; Stop-With $word }
      if (![YapYapAgent]::Combo(@(0x0D))) { Close-Search $searching; Stop-With 'LOST' }
      Stop-With 'OK'
    }
    $x = $found[0].X; $y = $found[0].Y; $label = $found[0].Name
    $said = Invoke-YapYapGlideClick $x $y {
      $word = Get-Refusal
      if ($word) { return $word }
      # Results still move while more of them come in.
      if (!@(Get-SearchResults $searching | Where-Object { $_.Name -ceq $label -and $_.X -eq $x -and $_.Y -eq $y }).Count) { return 'moved on' }
      if ([YapYapAgent]::RootAt($x, $y) -ne $searching) { return 'covered' }
    }
    if ($said -eq 'clicked') { Stop-With 'OK' }
    if ($said -eq 'moved on') { continue }
    Close-Search $searching
    Stop-With $(if ($said -eq 'covered') { 'COVERED' } else { $said })
  }
  Close-Search $searching
  Stop-With 'NOTFOUND'
}

function Invoke-Switch {
  $to = [IntPtr]::new([long]$env:YAPYAP_AGENT_TO)
  $app = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:YAPYAP_AGENT_APP))
  # Windows reuses window numbers, so the number alone does not prove it is still that app.
  if (![YapYapAgent]::Listed($to) -or (Get-AppOf ([YapYapAgent]::ProcessOf($to))) -cne $app) { Stop-With 'STALE' }
  if (Test-Cancelled) { Stop-With 'CANCELLED' }
  if ([YapYapDesk]::Front() -ne $hwnd) { Stop-With 'WINDOW' }
  [YapYapAgent]::BringToFront($to)
  for ($i = 0; $i -lt 20; $i++) {
    if ([YapYapDesk]::Front() -eq $to) { Stop-With 'OK' }
    Start-Sleep -Milliseconds 50
  }
  Stop-With 'REFUSED'
}
`;

/** Runs the one mode it was started for. */
export const AGENT_MAIN = String.raw`
$mode = $env:YAPYAP_AGENT_MODE
# Started once ahead of time, so that Windows has scanned this script before the first task. It looks at nothing.
if ($mode -eq 'warm') { exit 0 }
$hwnd = [IntPtr]::new([long]$env:YAPYAP_AGENT_WINDOW)
if ($mode -eq 'observe' -or $mode -eq 'read' -or $mode -eq 'windows') {
  if (![YapYapAgent]::PhysicalPixels() -or [YapYapDesk]::Front() -ne $hwnd) { exit 0 }
} else {
  if (![YapYapAgent]::PhysicalPixels()) { Stop-With 'SCALED' }
  if ([YapYapDesk]::Front() -ne $hwnd) { Stop-With 'WINDOW' }
  if ($mode -ne 'switch' -and $mode -ne 'open' -and [YapYapAgent]::Above([YapYapAgent]::ProcessOf($hwnd))) { Stop-With 'ADMIN' }
  if (!$env:YAPYAP_AGENT_CURSOR) { Stop-With 'MOVED' }
  # A plain order goes to where the mouse is by now. Nothing was decided about where it was.
  $expectedAt = if ($mode -ceq 'instant') { [YapYapDesk]::Position() } else { [int[]]($env:YAPYAP_AGENT_CURSOR -split ',') }
  Assert-Pointer
  # The user may still be letting go of the shortcut that started this.
  for ($i = 0; $i -lt 20 -and [YapYapAgent]::Held(); $i++) { Start-Sleep -Milliseconds 50 }
}
$script:yapYapSideways = $env:YAPYAP_AGENT_SIDEWAYS -ceq '1'
try {
  # Neither of these needs to know what is in the window in front, which can be Yap Yap's own.
  if ($mode -ne 'windows' -and $mode -ne 'switch' -and $mode -ne 'open') {
    $root = $auto::FromHandle($hwnd)
    $rootId = $root.GetRuntimeId() -join ','
  }
  switch ($mode) {
    'observe' { Show-Observation }
    'read' { Show-Text }
    'windows' { Show-Windows }
    'click' { Invoke-Click }
    'click_at' { Invoke-ClickAt }
    'hover' { Invoke-Hover }
    'draw' { Invoke-Draw }
    'type' { Invoke-Type }
    'submit' { Invoke-Submit }
    'keys' { Invoke-Keys }
    'scroll' { Invoke-Scroll }
    'instant' { Invoke-Instant }
    'reveal' { Invoke-Reveal }
    'switch' { Invoke-Switch }
    'open' { Invoke-Open }
  }
} catch [Windows.Automation.ElementNotAvailableException] { if ($mode -ne 'observe' -and $mode -ne 'read') { Stop-With 'STALE' } }
catch { if ($mode -ne 'observe' -and $mode -ne 'read' -and $mode -ne 'windows') { Stop-With 'ERROR' } }
`;

/** Every decision the script makes, without the Windows calls it rests on. */
export const AGENT_RULES = String.raw`
# Yap Yap keeps this process's input open while it wants the action. When it closes, also because Yap Yap is gone, stop.
$goneBuffer = [byte[]]::new(1)
$script:gone = $yapYapInput.ReadAsync($goneBuffer, 0, 1)
$script:go = $false
# The one thing Yap Yap may say is G, for "go ahead". Anything else, and the end of the input, means stop.
function Test-Cancelled {
  if (!$script:gone.IsCompleted) { return $false }
  if ($script:gone.Status -ne 'RanToCompletion' -or $script:gone.Result -ne 1 -or $goneBuffer[0] -ne 0x47) { return $true }
  $script:go = $true
  $script:gone = $yapYapInput.ReadAsync($goneBuffer, 0, 1)
  return $false
}
${GLIDE_SCRIPT}
function Write-YapYapMark([string]$mark) {
  if ($mark -eq 'DOWN' -and $yapYapMouseDown -eq 0x0008) { $mark = 'DOWN right' }
  [Console]::Out.WriteLine($mark)
  [Console]::Out.Flush()
}
if ([YapYapAgent]::ButtonsSwapped()) { $yapYapMouseDown = 0x0008; $yapYapMouseUp = 0x0010 }
${READING}${OBSERVE}${ACTING}`;

// This process is started before it is needed, because starting takes a second. What to do arrives as ten digits of length and
// JSON. When Yap Yap is gone, or has no work for it, the input ends instead.
const ORDERS = String.raw`
$yapYapLength = $yapYapReader.ReadBytes(10)
if ($yapYapLength.Length -ne 10) { exit 0 }
$yapYapLength = [int][Text.Encoding]::ASCII.GetString($yapYapLength)
$yapYapOrders = $yapYapReader.ReadBytes($yapYapLength)
if ($yapYapOrders.Length -ne $yapYapLength) { exit 0 }
foreach ($order in (ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($yapYapOrders))).PSObject.Properties) {
  if ($order.Name -like 'YAPYAP_AGENT_*') { [Environment]::SetEnvironmentVariable($order.Name, [string]$order.Value) }
}
`;

export const AGENT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
${GLIDE_TYPE}${AGENT_TYPE}
# Before anything touches a window, so every position is in physical pixels on every display.
[YapYapDesk]::UsePhysicalPixels()
${SETUP}${ORDERS}${AGENT_RULES}${AGENT_MAIN}`;

/**
 * The script is too long for a command line, so this short one reads it from stdin: ten digits of length, then the source.
 * Stdin then stays open as the signal to keep going.
 */
export const AGENT_BOOTSTRAP = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$yapYapInput = [Console]::OpenStandardInput()
$yapYapReader = [IO.BinaryReader]::new($yapYapInput)
$yapYapLength = [int][Text.Encoding]::ASCII.GetString($yapYapReader.ReadBytes(10))
$yapYapSource = $yapYapReader.ReadBytes($yapYapLength)
if ($yapYapSource.Length -ne $yapYapLength) { exit 1 }
& ([ScriptBlock]::Create([Text.Encoding]::ASCII.GetString($yapYapSource)))
`;
