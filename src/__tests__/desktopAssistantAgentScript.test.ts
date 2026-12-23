// The real rules of the agent script over a pretend Windows: C# classes take the place of user32 and UI Automation, so the
// order of looking and sending can be followed step by step and nothing on this computer moves. `sent` is everything that
// would have reached the mouse, the keyboard or a control.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_BOOTSTRAP, AGENT_MAIN, AGENT_RULES, AGENT_SCRIPT } from '../../electron/desktopAssistantAgentScript';
import { desktopAssistantPowerShell } from '../../electron/desktopAssistantWindowsInventory';

const PRETEND = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -ReferencedAssemblies ([Windows.Automation.AutomationElement].Assembly.Location), ([Windows.Automation.AutomationIdentifier].Assembly.Location) -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
public static class World {
  public static List<string> Trace, Sent;
  public static System.IO.StringWriter Said;
  static Dictionary<string, int> counts;
  static List<Tuple<string, int, Action>> hooks;
  public static FakeElement Root, Focus, Under;
  // The items of a list that are selected, null when the list does not say.
  public static List<FakeElement> Selected;
  public static bool ArabicKeys; public static bool FocusThrows, HeldDown, Higher, Physical, Swapped;
  public static IntPtr FrontWindow, TopAtPoint;
  public static string FrameNow, Path;
  public static int[] Cursor;
  public static FakeInput Input;
  public static void Reset() {
    Picked = null;
    Said = new System.IO.StringWriter(); hooks = new List<Tuple<string, int, Action>>(); Start();
    Focus = Under = null; Selected = null; FocusThrows = HeldDown = Higher = Swapped = false; Physical = true;
    FrontWindow = TopAtPoint = new IntPtr(1); FrameNow = "0,0,1000,800"; Path = "C:\\apps\\chat.exe"; Cursor = new int[] { 500, 600 }; Input = new FakeInput();
  }
  public static void Start() { Trace = new List<string>(); Sent = new List<string>(); counts = new Dictionary<string, int>(); }
  /** What is selected in the focused field, null when nobody can tell. */
  public static string Picked;
  static int Count(string name) { int count; counts.TryGetValue(name, out count); return count; }
  // Runs the action right after the named thing has happened nth more times.
  public static void On(string name, int nth, Action action) { hooks.Add(Tuple.Create(name, Count(name) + nth, action)); }
  public static void Event(string name) {
    Trace.Add(name);
    int count = Count(name) + 1; counts[name] = count;
    foreach (var hook in hooks.ToArray()) if (hook.Item1 == name && hook.Item2 == count) hook.Item3();
  }
  public static void Send(string what) { Sent.Add(what); Event("!" + what); }
}
public class FakeInput {
  TaskCompletionSource<int> next; byte[] into;
  public Task<int> ReadAsync(byte[] buffer, int offset, int count) { into = buffer; next = new TaskCompletionSource<int>(); return next.Task; }
  public void Say(char letter) { into[0] = (byte)letter; next.SetResult(1); }
  public void Close() { next.TrySetResult(0); }
}
public class FakeKind { public string ProgrammaticName; }
public class FakeBox { public bool IsEmpty; public double Left, Top, Right, Bottom, Width, Height; }
public class FakePattern {
  public FakeElement Of;
  public void ScrollIntoView() { World.Send("reveal:" + Of.Name); }
  public void Realize() { World.Send("realize:" + Of.Name); }
  public void Select() { World.Send("select:" + Of.Name); }
  public void Invoke() { World.Send("invoke:" + Of.Name); }
  public void Expand() { World.Send("expand:" + Of.Name); }
  public void Collapse() { World.Send("collapse:" + Of.Name); }
  public FakePattern Current { get { return this; } }
  public string ExpandCollapseState { get { return Of.Expand; } }
}
// What a control holds, as both patterns that can be asked for it.
public class FakeText {
  public string Value;
  public FakeText Current { get { return this; } }
  public FakeText DocumentRange { get { return this; } }
  public FakeText[] GetSelection() { if (World.Picked == null) throw new InvalidOperationException(); return new[] { new FakeText { Value = World.Picked } }; }
  public string GetText(int max) { return Value.Length > max ? Value.Substring(0, max) : Value; }
}
// An item's own pattern leads to its list, and the list's pattern to everything selected in it.
public class FakeSelection {
  public FakeSelection Current { get { return this; } }
  public FakeSelection SelectionContainer { get { return this; } }
  public FakeSelection GetCurrentPattern(object pattern) { return this; }
  public void Select() { World.Event("select"); }
  public FakeElement[] GetSelection() { World.Event("selection"); return World.Selected.ToArray(); }
}
// The files of a folder, also those out of view.
public class FakeHolder {
  public List<FakeElement> Files;
  public FakeElement FindItemByProperty(object after, object property, object value) {
    for (int i = after == null ? 0 : Files.IndexOf((FakeElement)after) + 1; i < Files.Count; i++) if (property == null || Files[i].Name == (string)value) return Files[i];
    return null;
  }
}
public class FakeElement {
  public List<FakeElement> Files = new List<FakeElement>();
  public int Id; public string Kind = "Edit", Name = "", AutomationId = "", ClassName = "", Text, Switch, Expand;
  public bool IsPassword, IsOffscreen, IsEnabled = true, IsKeyboardFocusable = true, HasValue, ReadOnly, HasText, Dialog, Invokable, Gone;
  public int NativeWindowHandle; public int[] Box = new int[] { 0, 0, 10, 10 };
  public FakeElement Parent, Source; public List<FakeElement> Children = new List<FakeElement>();
  public FakeElement Live { get { return Source ?? this; } }
  public FakeElement Cached { get { return this; } }
  public FakeElement Current { get { return Live; } }
  public FakeKind ControlType { get { return new FakeKind { ProgrammaticName = "ControlType." + Kind }; } }
  public FakeBox BoundingRectangle { get { return new FakeBox { IsEmpty = Box[2] == Box[0], Left = Box[0], Top = Box[1], Right = Box[2], Bottom = Box[3], Width = Box[2] - Box[0], Height = Box[3] - Box[1] }; } }
  public FakeElement Look() { var copy = (FakeElement)Live.MemberwiseClone(); copy.Source = Live; return copy; }
  public FakeElement GetUpdatedCache(object request) {
    if (Live.Gone) throw new System.Windows.Automation.ElementNotAvailableException();
    var copy = Look(); World.Event("read:" + Live.AutomationId); return copy;
  }
  public int[] GetRuntimeId() { return Id < 0 ? null : new int[] { 42, Id }; }
  public object GetCachedPropertyValue(object key) {
    string name = key as string ?? ((System.Windows.Automation.AutomationIdentifier)key).ProgrammaticName;
    if (name == "RuntimeId") return GetRuntimeId();
    if (name == "IsDialog") return Dialog;
    if (name == "IsPassword") return IsPassword;
    if (name == "HasValue") return HasValue;
    if (name == "HasText") return HasText;
    if (name == "HasSwitch") return Switch != null;
    if (name.EndsWith("ToggleStateProperty")) return Switch;
    if (name.EndsWith("ExpandCollapseStateProperty")) return Expand;
    if (name.EndsWith("IsReadOnlyProperty")) return ReadOnly;
    return false;
  }
  public void SetFocus() { World.Focus = Live; World.Send("focus:" + Live.AutomationId); }
  public bool TryGetCurrentPattern(object pattern, out object found) { bool has = ((System.Windows.Automation.AutomationIdentifier)pattern).ProgrammaticName.StartsWith("ExpandCollapse") ? Live.Expand != null : Live.Invokable; found = has ? new FakePattern { Of = Live } : null; return has; }
  public object GetCurrentPattern(object pattern) {
    if (((System.Windows.Automation.AutomationIdentifier)pattern).ProgrammaticName.StartsWith("ItemContainer")) return new FakeHolder { Files = Live.Files };
    if (((System.Windows.Automation.AutomationIdentifier)pattern).ProgrammaticName.StartsWith("SelectionItem")) { if (World.Selected == null) throw new InvalidOperationException(); return new FakeSelection(); }
    World.Event("value:" + Live.AutomationId); if (Live.Text == null) throw new InvalidOperationException(); return new FakeText { Value = Live.Text }; }
  public FakeElement[] FindAll(object scope, object condition) {
    if (Live.Gone) throw new System.Windows.Automation.ElementNotAvailableException();
    var all = new List<FakeElement>(); foreach (var child in Live.Children) all.Add(child.Look()); return all.ToArray();
  }
  public FakeElement FindFirst(object scope, object condition) { return Live.Children.Find(child => child.ClassName == "UIItemsView"); }
}
public class FakeWalker {
  public FakeElement GetParent(FakeElement element, object request) { World.Event("walk"); return element.Live.Parent == null ? null : element.Live.Parent.Look(); }
  public FakeElement GetParent(FakeElement element) { return element.Live.Parent; }
}
public static class FakeAuto {
  public static object ClassNameProperty = System.Windows.Automation.AutomationElement.ClassNameProperty, NameProperty = System.Windows.Automation.AutomationElement.NameProperty;
  public static string RuntimeIdProperty = "RuntimeId", IsDialogProperty = "IsDialog", IsPasswordProperty = "IsPassword", IsValuePatternAvailableProperty = "HasValue", IsTextPatternAvailableProperty = "HasText", IsTogglePatternAvailableProperty = "HasSwitch";
  public static FakeElement FocusedElement { get {
    if (World.FocusThrows) throw new InvalidOperationException("unreadable");
    var now = World.Focus == null ? null : World.Focus.Look(); World.Event("focused"); return now;
  } }
  public static FakeElement FromPoint(object point) { var now = World.Under == null ? null : World.Under.Look(); World.Event("point"); return now; }
  public static FakeElement FromHandle(IntPtr window) { return World.Root; }
}
public static class YapYapDesk {
  public static IntPtr Front() { var now = World.FrontWindow; World.Event("front"); return now; }
  public static int[] Position() { var now = World.Cursor; World.Event("cursor"); return now; }
  public static void MoveTo(int x, int y) { World.Cursor = new int[] { x, y }; World.Event("move"); }
  public static void Button(uint flags) { World.Send("button:" + flags); }
}
public static class YapYapAgent {
  public static bool PhysicalPixels() { return World.Physical; }
  public static bool Combo(int[] keys) { World.Send("combo:" + string.Join(",", keys)); return true; }
  public static int KeyOf(char letter, IntPtr window) { return World.ArabicKeys ? 0 : (int)char.ToUpperInvariant(letter); }
  public static bool Text(string text) { World.Send("text:" + text); return true; }
  public static bool Stroke(int[] points, uint down, uint up) { World.Send("stroke:" + string.Join(",", points)); bool moved = World.Cursor[0] == 1; if (!moved) World.Cursor = new int[] { points[points.Length - 2], points[points.Length - 1] }; return !moved; }
  public static bool Zoom(int amount, int times) { World.Send("zoom:" + amount + "x" + times); return true; }
  public static bool Wheel(int amount) { World.Send("wheel:" + amount); return true; }
  public static bool Held() { var now = World.HeldDown; World.Event("held"); return now; }
  public static bool ButtonsSwapped() { return World.Swapped; }
  public static string ClassOf(IntPtr window) { return "App"; }
  public static bool Owned(IntPtr window) { return false; }
  public static int Style(IntPtr window) { return 0; }
  public static IntPtr RootAt(int x, int y) { var now = World.TopAtPoint; World.Event("top"); return now; }
  public static string Frame(IntPtr window) { var now = World.FrameNow; World.Event("frame"); return now; }
  public static uint ProcessOf(IntPtr window) { return 5; }
  public static string PathOf(uint process) { return World.Path; }
  public static bool Above(uint process) { return World.Higher; }
  public static IntPtr[] Windows() { return new IntPtr[0]; }
}
'@
`;

// Every case gets its own session, because the script ends with exit.
const EACH = String.raw`
$world = {
  function Start-Sleep { param([int]$Milliseconds) [World]::Event('sleep') }
  function New-Fake([string]$id, [hashtable]$with) {
    $element = [FakeElement]::new(); $element.AutomationId = $id; $script:count++; $element.Id = $script:count
    foreach ($key in $with.Keys) { $element.$key = $with[$key] }
    $script:every[$script:count] = $element
    if (!$element.Parent -and $id -ne 'root') { $element.Parent = [World]::Root }
    if ($element.Parent) { $element.Parent.Children.Add($element) }
    return $element
  }
  $script:every = @{}
  function Find-ById([int[]]$id) { return $script:every[$id[1]] }
  [World]::Reset()
  $script:count = 0
  $yapYapInput = [World]::Input
  $auto = [FakeAuto]; $walker = [FakeWalker]::new(); $rawWalker = $walker; $request = 'request'
  $window = New-Fake 'root' @{ Kind = 'Window'; Name = 'Chat'; Box = @(0, 0, 1000, 800) }
  [World]::Root = $window
  $search = New-Fake 'search' @{ Name = 'Search'; HasValue = $true; Box = @(100, 100, 300, 120) }
  $message = New-Fake 'message' @{ Name = 'Message'; HasValue = $true; Box = @(100, 200, 300, 260) }
  $next = New-Fake 'next' @{ Kind = 'Button'; Name = 'Next'; Box = @(100, 300, 200, 340); Invokable = $true }
  [World]::Focus = $search; [World]::Under = $next
  $taskbar = @('Microsoft Edge pinned', 'Visual Studio Code pinned', 'Discord - 1 running window pinned'); $hits = @(); $apps = @()
  function Get-TaskbarApps { $x = 0; foreach ($name in $taskbar) { $x += 50; @{ Name = $name; X = $x; Y = 790 } } }
  function Test-Taskbar { return [World]::TopAtPoint -eq [IntPtr]::new(1) }
  function Get-AppNames { $apps }
  function Get-SearchLook { 'the same picture' }
  function Get-SearchResults { $y = 100; foreach ($name in $hits) { $y += 50; @{ Name = $name; X = 400; Y = $y } } }
  $target = $null
}.ToString()
$stamps = {
  $hwnd = [IntPtr]::new(1); $root = [World]::Root; $rootId = $root.GetRuntimeId() -join ','
  function Get-FakeStamp($element) { if (!$element) { return 'none' } return (Get-StampNow (Read-Again $element)) }
  $env:YAPYAP_AGENT_TARGET = if ($target) { Get-FakeStamp $target } else { [string]$env:YAPYAP_AGENT_UNSEEN }
  $env:YAPYAP_AGENT_FOCUS = Get-FakeStamp ([World]::Focus)
  if ($env:YAPYAP_AGENT_REPLACE -eq 'now') { $env:YAPYAP_AGENT_REPLACE = Get-Mark (Get-Text (Read-Again $(if ($target) { $target } else { [World]::Focus })) 100000) }
  if ($env:YAPYAP_AGENT_VALUE -eq 'now') { $env:YAPYAP_AGENT_VALUE = Get-Mark (Get-Text (Read-Again ([World]::Focus)) 100000) }
  [Console]::SetOut([World]::Said)
  [World]::Start()
}.ToString()
$out = [Console]::Out
$results = foreach ($case in $cases) {
  foreach ($name in 'WAIT', 'KEYS', 'TEXT', 'POINT', 'DIRECTION', 'VALUE', 'SELECTION', 'NAME', 'STROKES', 'TIMES', 'DREW', 'REPLACE', 'RENAME', 'SIDEWAYS', 'NOTCHES', 'TABS', 'GLIDE', 'UNSEEN') { [Environment]::SetEnvironmentVariable("YAPYAP_AGENT_$name", $null) }
  $env:YAPYAP_AGENT_MODE = $case.mode; $env:YAPYAP_AGENT_WINDOW = '1'; $env:YAPYAP_AGENT_CURSOR = '500,600'; $env:YAPYAP_AGENT_FRAME = '0,0,1000,800'
  foreach ($pair in $case.env.PSObject.Properties) { [Environment]::SetEnvironmentVariable("YAPYAP_AGENT_$($pair.Name)", $pair.Value) }
  $shell = [PowerShell]::Create([Management.Automation.Runspaces.InitialSessionState]::CreateDefault2())
  $problem = ''
  try { [void]$shell.AddScript((@('$ErrorActionPreference = "Stop"', $world, $rules, $case.before, $stamps, $case.then, $main) -join [Environment]::NewLine)).Invoke() } catch { $problem = [string]$_ }
  [Console]::SetOut($out)
  @{ said = @([World]::Said.ToString() -split '\r?\n' | Where-Object { $_ }); sent = @([World]::Sent); trace = @([World]::Trace); problem = $problem }
  $shell.Dispose()
}
[Console]::Out.WriteLine((ConvertTo-Json -InputObject @($results) -Depth 4 -Compress))
`;

type Case = {
  name: string; mode: string; env?: Record<string, string>;
  /** PowerShell: the window as it is when it is observed. */
  before?: string;
  /** PowerShell: what changes after that, at once or at a later step. */
  then?: string;
  said: string | string[] | RegExp; sent: string[];
  /** The last steps before the last thing sent. */
  tail?: string[];
  /** The only kinds of things asked of Windows or a control. */
  only?: string[];
  /** Nothing was asked of Windows or a control. */
  untouched?: true;
};
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const type = (text: string) => ({ TEXT: b64(text) });
const on = (event: string, nth: number, action: string) => `[World]::On('${event}', ${nth}, { ${action} })`;
const all = (...steps: string[]) => steps.join('; ');
const CLICK = ['button:2', 'button:4'];
const click = { mode: 'click', before: '$target = $next' };
/** A search box with suggestions. Once it has the focus, Windows names the marked suggestion instead. */
const SUGGESTS = "$target = $find = New-Fake 'find' @{ Kind = 'ComboBox'; Name = 'Find'; HasValue = $true; HasText = $true; Text = 'hello' }; $item = New-Fake 'item' @{ Kind = 'ListItem'; Name = 'Hello world' }";
const MARKED = on('!focus:find', 1, '[World]::Focus = $item');
/** A menu with a row, and beside the row its own menu, drawn outside of the first one. At its place the browser names the page behind. */
const SUBMENU = "$menu = New-Fake 'menu' @{ Kind = 'Menu'; Name = 'Model'; Box = @(100, 280, 300, 400) }; $row = New-Fake 'row' @{ Kind = 'MenuItem'; Name = 'Helium'; Box = @(100, 300, 300, 340); Parent = $menu; Expand = 'Collapsed' }; $sub = New-Fake 'sub' @{ Kind = 'Menu'; Name = 'Helium'; Box = @(310, 280, 600, 400); Parent = $menu; IsOffscreen = $true }; $target = $high = New-Fake 'high' @{ Kind = 'RadioButton'; Name = 'High'; Box = @(400, 300, 500, 340); Parent = $sub; IsOffscreen = $true }; [World]::Under = $message";
const keys = { mode: 'keys', env: { KEYS: '13' } };
const clickAt = { mode: 'click_at', env: { POINT: '150,320' } };
const scroll = { mode: 'scroll', env: { DIRECTION: 'up' } };
const opens = (name: string) => ({ mode: 'open', env: { NAME: b64(name) } });
/** Win+S brings up Windows Search. */
const SEARCHING = on('!combo:91,83', 1, "[World]::Path = 'C:\\Windows\\SearchHost.exe'; [World]::FrontWindow = [World]::TopAtPoint = [IntPtr]::new(2)");
const draws = { mode: 'draw', env: { STROKES: '100,200,300,200;200,300' } };
const GO = on('sleep', 1, "[World]::Input.Say('G')");
const COVER = on('move', 10, '[World]::Under = $search');
const PAY = "$next.Name = 'Pay'";
const DIALOG = "$box = New-Fake 'box' @{ Kind = 'Pane'; Name = 'Delete this?'; Dialog = $true }; $next.Parent = $box";
const FILLED = "$search.Text = 'hello'";
const ENTER = { mode: 'keys', env: { KEYS: '13', VALUE: 'now' } };
const CODE = "[World]::Path = 'C:\\apps\\Code.exe'";
const PAGE = "[World]::Focus = New-Fake 'RootWebArea' @{ Kind = 'Document'; Name = 'README.md - my-app'; HasText = $true; HasValue = $true; ReadOnly = $true }";
const focus = (kind: string, more = '', id = 'w') => `[World]::Focus = New-Fake '${id}' @{ Kind = '${kind}'; Name = 'README.md'${more} }`;
/** One of the two boxes at the top of File Explorer, with the focus. The script's source is ASCII, so the name is too. */
const file = (selected: string, more = '') => `[World]::Path = 'C:\\Windows\\explorer.exe'; $a = New-Fake 'a' @{ Id = 901; Kind = 'ListItem'; Name = 'a.txt' }; $b = New-Fake 'b' @{ Id = 902; Kind = 'ListItem'; Name = 'b.cmd' }; $c = New-Fake 'c' @{ Id = 903; Kind = 'ListItem'; Name = 'c.cmd' }; [World]::Focus = $a; ${selects(selected)}${more}`;
/** What stands for these items, in any order. */
const markOf = (which: string) => {
  const names = { a: 'a.txt', b: 'b.cmd', c: 'c.cmd' };
  const ids = [...which.matchAll(/\$([abc])/g)].map(([, name]) => `42,${901 + 'abc'.indexOf(name)}:5:${names[name as 'a']}`).sort().join(';');
  return `${ids.length}:${createHash('sha256').update(Buffer.from(ids, 'utf16le')).digest('hex')}`;
};
/** So many files selected, "f1" and on. */
const many = (count: number) => `; [World]::Selected = [FakeElement[]]@(1..${count} | ForEach-Object { $f = [FakeElement]::new(); $f.Id = 1000 + $_; $f.Kind = 'ListItem'; $f.Name = "f$_"; $f })`;
const selects = (which: string) => (which ? `[World]::Selected = [FakeElement[]]@(${which === 'none' ? '' : which})` : '[World]::Selected = $null');
/** A file in Explorer: its row, and the cell with its name. */
const FILE_ROW = (name: string) => `[World]::Path = 'C:\\Windows\\explorer.exe'; $row = New-Fake 'row' @{ Kind = 'ListItem'; Name = '${name}'; Box = @(100, 400, 500, 420) }; $cell = New-Fake 'System.ItemNameDisplay' @{ Parent = $row; Name = 'Name'; HasValue = $true; Text = '${name}'; Box = @(100, 400, 200, 420) }; $target = $cell; [World]::Selected = [FakeElement[]]@($row)`;
/** F2 opens a field with the name, of which `picked` is selected. */
const OPENS_NAME = (name: string, picked: string, typed: string) => `$box = New-Fake 'box' @{ Name = '${name}'; HasValue = $true; Text = '${name}' }; ${on('!combo:113', 1, `[World]::Focus = $box; [World]::Picked = '${picked}'`)}; ${on('!combo:17,65', 1, `[World]::Picked = '${name}'`)}; ${on(`!text:${typed}`, 1, `$box.Text = '${typed}'`)}`;
const RENAMES = { mode: 'type', env: { TEXT: Buffer.from('Notes').toString('base64'), RENAME: '1', REPLACE: 'now' }, before: FILE_ROW('Hard.txt') };
/** One file in view, and three that are not. */
const FOLDER = "[World]::Path = 'C:\\Windows\\explorer.exe'; $list = New-Fake 'files' @{ Kind = 'List'; Name = 'Items View'; ClassName = 'UIItemsView' }; $shown = New-Fake 'a' @{ Kind = 'ListItem'; Name = 'a.txt'; Parent = $list }; $list.Files.Add($shown); foreach ($name in 'zebra.txt', 'Hard', 'Hard') { $file = [FakeElement]::new(); $file.Name = $name; $file.Box = @(0, 0, 0, 0); $file.Invokable = $true; $list.Files.Add($file) }";
const explorerBox = (name: string, around: string) => `[World]::Path = 'C:\\Windows\\explorer.exe'; $search.AutomationId = 'TextBox'; $search.Name = -join [char[]]@(${[...name].map((c) => c.charCodeAt(0)).join(', ')}); $search.Parent = New-Fake '${around}' @{ Kind = 'Group' }`;
const clicked = ['DOWN', 'UP', 'OK 150,320'];

const cases: Case[] = [
  // Click
  { name: 'clicks the judged button', ...click, said: clicked, sent: CLICK, tail: ['read:next', 'point', 'held', 'front', 'cursor'] },
  { name: 'swapped mouse buttons press the other one and say so', ...click, before: '$target = $next; [World]::Swapped = $true; $yapYapMouseDown = 8; $yapYapMouseUp = 16', said: ['DOWN right', 'UP', 'OK 150,320'], sent: ['button:8', 'button:16'] },
  { name: 'renamed before the glide', ...click, then: PAY, said: 'STALE', sent: [] },
  { name: 'renamed during the glide', ...click, then: on('move', 10, PAY), said: 'STALE 150,320', sent: [] },
  { name: 'renamed while its surroundings are read again', ...click, then: on('read:root', 2, PAY), said: 'STALE 150,320', sent: [] },
  { name: 'disabled while its surroundings are read again', ...click, then: on('read:root', 2, '$next.IsEnabled = $false'), said: 'STALE 150,320', sent: [] },
  { name: 'moved while its surroundings are read again', ...click, then: on('read:root', 2, '$next.Box = @(100, 340, 200, 380)'), said: 'STALE 150,320', sent: [] },
  { name: 'put into a dialog during the glide', ...click, then: on('move', 10, DIALOG), said: 'STALE 150,320', sent: [] },
  { name: 'gone during the glide', ...click, then: on('move', 10, '$next.Gone = $true'), said: 'STALE 150,320', sent: [] },
  { name: 'the mouse moved during the glide', ...click, then: on('sleep', 10, '[World]::Cursor = @(1, 1)'), said: 'MOVED', sent: [] },
  { name: 'the mouse moved at the last look', ...click, then: on('point', 2, '[World]::Cursor = @(1, 1)'), said: 'MOVED', sent: [] },
  { name: 'the mouse moved before the script started', ...click, then: '[World]::Cursor = @(1, 1)', said: 'MOVED', sent: [] },
  { name: 'another window came forward during the glide', ...click, then: on('move', 10, '[World]::FrontWindow = [IntPtr]::new(2)'), said: 'WINDOW 150,320', sent: [] },
  { name: 'another window was in front from the start', ...click, then: '[World]::FrontWindow = [IntPtr]::new(2)', said: 'WINDOW', sent: [] },
  { name: 'a modifier pressed during the glide', ...click, then: on('move', 10, '[World]::HeldDown = $true'), said: 'HELD 150,320', sent: [] },
  { name: 'stopped during the glide', ...click, then: on('move', 10, '[World]::Input.Close()'), said: 'CANCELLED 150,320', sent: [] },
  { name: 'a disabled button', ...click, before: '$target = $next; $next.IsEnabled = $false', said: 'DISABLED', sent: [] },
  { name: 'a button that is off screen', ...click, before: '$target = $next; $next.IsOffscreen = $true', said: 'HIDDEN', sent: [] },
  { name: 'a program with more rights', ...click, then: '[World]::Higher = $true', said: 'ADMIN', sent: [] },
  { name: 'positions that are not physical pixels', ...click, then: '[World]::Physical = $false', said: 'SCALED', sent: [] },

  // Pointing
  { name: 'a hover moves the mouse and presses nothing', mode: 'hover', before: '$target = $next', said: 'OK 150,320', sent: [] },
  { name: 'a hover over a point of the picture', mode: 'hover', env: { POINT: '150,320' }, said: 'OK 150,320', sent: [] },
  { name: 'a hover over a window that has moved', mode: 'hover', env: { POINT: '150,320' }, then: '[World]::FrameNow = "5,0,1000,800"', said: 'STALE', sent: [] },
  { name: 'a hover over a control below another window', mode: 'hover', before: '$target = $next', then: '[World]::TopAtPoint = [IntPtr]::new(2)', said: 'COVERED', sent: [] },
  { name: 'a hover and the user takes the mouse', mode: 'hover', before: '$target = $next', then: on('sleep', 5, '[World]::Cursor = @(1, 1)'), said: 'MOVED', sent: [] },
  // Out of a menu row: along the row first, and only then up or down.
  { name: 'the way into a submenu', ...click, env: { SIDEWAYS: '1' }, then: on('move', 20, 'if ([World]::Cursor[1] -ne 600 -or [World]::Cursor[0] -ne 150) { [World]::Cursor = @(1, 1) }'), said: ['DOWN', 'UP', 'OK 150,320'], sent: CLICK },
  { name: 'the straight way otherwise', ...click, then: on('move', 20, 'if ([World]::Cursor[1] -ne 320) { [World]::Cursor = @(1, 1) }'), said: ['DOWN', 'UP', 'OK 150,320'], sent: CLICK },
  // A submenu that the browser calls off screen
  { name: 'a choice in an open submenu', mode: 'click', before: SUBMENU, said: ['DOWN', 'UP', 'OK 450,320'], sent: CLICK },
  { name: 'a choice in a submenu that is not open', mode: 'click', before: all(SUBMENU, '$menu.IsOffscreen = $true'), said: 'HIDDEN', sent: [] },
  { name: 'something scrolled out of a submenu', mode: 'click', before: all(SUBMENU, '$high.Box = @(400, 500, 500, 540)'), said: 'HIDDEN', sent: [] },
  { name: 'an open submenu is seen', mode: 'observe', before: SUBMENU, said: /^(?!.*"offscreen":true).*"name":"High"/, sent: [] },
  { name: 'a row says that it has a submenu', mode: 'observe', before: SUBMENU, said: /"submenu":true/, sent: [] },
  { name: 'File, Edit and View do not', mode: 'observe', before: "$bar = New-Fake 'bar' @{ Kind = 'MenuBar'; Box = @(0, 0, 1000, 30) }; $file = New-Fake 'file' @{ Kind = 'MenuItem'; Name = 'File'; Expand = 'Collapsed'; Parent = $bar }", said: /^(?!.*"submenu").*"name":"File"/, sent: [] },
  // Many buttons, and a menu that is nothing but text
  { name: 'the texts by the mouse of a window full of buttons', mode: 'observe', before: "1..160 | ForEach-Object { [void](New-Fake ('b' + $_) @{ Kind = 'Button'; Name = ('Button ' + $_) }) }; 1..60 | ForEach-Object { [void](New-Fake ('t' + $_) @{ Kind = 'Text'; Name = ('Far ' + $_); IsKeyboardFocusable = $false }) }; [void](New-Fake 'row' @{ Kind = 'Text'; Name = 'Row by the mouse'; Box = @(480, 590, 560, 610); IsKeyboardFocusable = $false })", said: /"name":"Row by the mouse"/, sent: [] },
  // A search box with suggestions
  { name: 'a search box with suggestions is a field', mode: 'observe', before: "$find = New-Fake 'find' @{ Kind = 'ComboBox'; Name = 'Find'; HasValue = $true; HasText = $true; Text = 'old' }", said: /"editable":true[^}]*"name":"Find"|"name":"Find"[^}]*"editable":true/, sent: [] },
  { name: 'a list to choose from is none', mode: 'observe', before: "$pick = New-Fake 'pick' @{ Kind = 'ComboBox'; Name = 'Pick'; HasValue = $true; Text = 'old' }", said: /^(?!.*"editable":true[^}]*"name":"Pick")(?!.*"name":"Pick"[^}]*"editable":true).*"name":"Pick"/, sent: [] },
  // The fallback for a covered control
  { name: 'a covered button is activated without the mouse', ...click, then: COVER, said: ['PRESSED', 'OK 150,320'], sent: ['invoke:Next'], tail: ['read:next', 'held', 'front', 'cursor'] },
  { name: 'a covered file is selected and not opened', ...click, before: "[World]::Path = 'C:\\Windows\\explorer.exe'; $target = $next; $next.Kind = 'ListItem'", then: COVER, said: ['PRESSED', 'OK 150,320'], sent: ['select:Next'] },
  { name: 'a covered row of another app does what a click does', ...click, before: "$target = $next; $next.Kind = 'ListItem'", then: COVER, said: ['PRESSED', 'OK 150,320'], sent: ['invoke:Next'] },
  { name: 'a covered button that was renamed just before the fallback', ...click, then: all(COVER, on('point', 2, PAY)), said: 'STALE 150,320', sent: [] },
  { name: 'a covered button renamed during the last walk of the fallback', ...click, then: all(COVER, on('read:root', 3, PAY)), said: 'STALE 150,320', sent: [] },
  { name: 'a covered button in a dialog that appeared before the fallback', ...click, then: all(COVER, on('point', 2, DIALOG)), said: 'STALE 150,320', sent: [] },
  { name: 'a covered button and the mouse moved before the fallback', ...click, then: all(COVER, on('read:root', 3, '[World]::Cursor = @(1, 1)')), said: 'MOVED', sent: [] },
  { name: 'a covered button and another window before the fallback', ...click, then: all(COVER, on('read:root', 3, '[World]::FrontWindow = [IntPtr]::new(2)')), said: 'WINDOW 150,320', sent: [] },
  { name: 'a covered button and a stop before the fallback', ...click, then: all(COVER, on('read:root', 3, '[World]::Input.Close()')), said: 'CANCELLED 150,320', sent: [] },
  ...([['Collapsed', 'expand'], ['Expanded', 'collapse']] as const).map(([state, sent]) => ({ name: `a covered menu button, ${state}`, ...click, before: `$target = $next; $next.Invokable = $false; $next.Expand = '${state}'`, then: COVER, said: ['PRESSED', 'OK 150,320'], sent: [`${sent}:Next`] })),
  { name: 'a covered row that opens nothing', ...click, before: "$target = $next; $next.Invokable = $false; $next.Expand = 'LeafNode'", then: COVER, said: 'COVERED 150,320', sent: [] },
  { name: 'a layer without a name over a button, where Windows names what holds both', ...click, before: "$target = $next; $next.Parent = $around = New-Fake 'around' @{ Kind = 'Group' }", then: on('move', 10, '[World]::Under = $around'), said: ['PRESSED', 'OK 150,320'], sent: ['invoke:Next'] },
  { name: 'a covered control that cannot be activated', ...click, before: '$target = $next; $next.Invokable = $false', then: COVER, said: 'COVERED 150,320', sent: [] },

  // A click on a point
  { name: 'clicks a point once the picture was compared', ...clickAt, then: GO, said: ['READY', ...clicked], sent: CLICK, tail: ['frame', 'top', 'held', 'front', 'cursor'] },
  { name: 'a point without the go-ahead', ...clickAt, said: ['READY', 'LATE'], sent: [] },
  { name: 'a point when the answer is no', ...clickAt, then: on('sleep', 1, '[World]::Input.Close()'), said: ['READY', 'CANCELLED'], sent: [] },
  { name: 'another letter is not the go-ahead', ...clickAt, then: on('sleep', 1, "[World]::Input.Say('x')"), said: ['READY', 'CANCELLED'], sent: [] },
  { name: 'stopped after the go-ahead', ...clickAt, then: all(GO, on('move', 10, '[World]::Input.Close()')), said: ['READY', 'CANCELLED 150,320'], sent: [] },
  { name: 'the window moved before the click on a point', ...clickAt, then: all(GO, on('move', 10, "[World]::FrameNow = '5,0,1005,800'")), said: ['READY', 'STALE 150,320'], sent: [] },
  { name: 'another window covers the point', ...clickAt, then: all(GO, on('move', 10, '[World]::TopAtPoint = [IntPtr]::new(2)')), said: ['READY', 'STALE 150,320'], sent: [] },
  { name: 'the mouse moved on the way to the point', ...clickAt, then: all(GO, on('sleep', 10, '[World]::Cursor = @(1, 1)')), said: ['READY', 'MOVED'], sent: [] },

  // Keys
  { name: 'presses the key in the judged field', ...keys, said: ['PRESSED', 'OK'], sent: ['combo:13'], tail: ['focused', 'cursor', 'held', 'front'] },
  { name: 'the focus moved before the key', ...keys, then: '[World]::Focus = $message', said: 'STALE', sent: [] },
  { name: 'the focus moved during the last walk before the key', ...keys, then: on('read:root', 1, '[World]::Focus = $message'), said: 'STALE', sent: [] },
  { name: 'the focused button was put into a dialog before the key', ...keys, before: '[World]::Focus = $next', then: DIALOG, said: 'STALE', sent: [] },
  { name: 'the focused button was renamed during the last walk', ...keys, before: '[World]::Focus = $next', then: on('read:root', 1, PAY), said: 'STALE', sent: [] },
  { name: 'something got the focus where nothing had it', ...keys, before: '[World]::Focus = $null', then: '[World]::Focus = $message', said: 'STALE', sent: [] },
  { name: 'nothing focused, as observed', ...keys, before: '[World]::Focus = $null', said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: 'nothing focused, then something at the last moment', ...keys, before: '[World]::Focus = $null', then: on('focused', 1, '[World]::Focus = $message'), said: 'STALE', sent: [] },
  { name: 'an unreadable focus', ...keys, then: '[World]::FocusThrows = $true', said: 'ERROR', sent: [] },
  { name: 'an unreadable focus where nothing was focused', ...keys, before: '[World]::Focus = $null', then: '[World]::FocusThrows = $true', said: 'ERROR', sent: [] },
  { name: 'a held modifier', ...keys, then: '[World]::HeldDown = $true', said: ['PRESSED', 'HELD'], sent: [] },
  { name: 'stopped before the key', ...keys, then: on('read:root', 1, '[World]::Input.Close()'), said: ['PRESSED', 'CANCELLED'], sent: [] },
  { name: 'the mouse moved before the key', ...keys, then: on('read:root', 1, '[World]::Cursor = @(1, 1)'), said: ['PRESSED', 'MOVED'], sent: [] },
  { name: 'another window before the key', ...keys, then: on('read:root', 1, '[World]::FrontWindow = [IntPtr]::new(2)'), said: ['PRESSED', 'WINDOW'], sent: [] },
  { name: 'a key in a password field', ...keys, before: '$search.IsPassword = $true', said: 'SECRET', sent: [] },
  { name: 'Tab leaves a password field', mode: 'keys', env: { KEYS: '9' }, before: '$search.IsPassword = $true', said: ['PRESSED', 'OK'], sent: ['combo:9'] },
  { name: 'a key in a terminal, by id', ...keys, before: "$search.AutomationId = 'my-Console'", said: 'BLOCKED', sent: [] },
  { name: 'a key in a terminal, by the name of a parent', ...keys, before: "$search.Parent = New-Fake 'p' @{ Kind = 'Group'; Name = 'Terminal 1' }", said: 'BLOCKED', sent: [] },
  { name: 'nothing focused in a terminal window', ...keys, before: "[World]::Focus = $null; $window.ClassName = 'ConsoleWindowClass'", said: 'BLOCKED', sent: [] },
  { name: 'Esc waits until its shortcut is off', mode: 'keys', env: { KEYS: '27', WAIT: '1' }, then: GO, said: ['READY', 'PRESSED', 'OK'], sent: ['combo:27'], tail: ['focused', 'cursor', 'held', 'front'] },
  { name: 'Esc without the go-ahead', mode: 'keys', env: { KEYS: '27', WAIT: '1' }, said: ['READY', 'LATE'], sent: [] },
  { name: 'Esc when the focus moved while waiting', mode: 'keys', env: { KEYS: '27', WAIT: '1' }, then: on('sleep', 1, "[World]::Input.Say('G'); [World]::Focus = $message"), said: ['READY', 'STALE'], sent: [] },

  // What is in the field belongs to the Enter that was judged
  { name: 'Enter with the text that was judged', ...ENTER, before: FILLED, said: ['PRESSED', 'OK'], sent: ['combo:13'], tail: ['value:search', 'focused', 'cursor', 'held', 'front'] },
  { name: 'Enter after the text was edited', ...ENTER, before: FILLED, then: "$search.Text = 'hello all'", said: 'CHANGED', sent: [] },
  { name: 'Enter after the text was edited during the last walk', ...ENTER, before: FILLED, then: on('read:root', 1, "$search.Text = 'hello all'"), said: 'CHANGED', sent: [] },
  { name: 'Enter after only the case of the text changed', ...ENTER, before: FILLED, then: "$search.Text = 'Hello'", said: 'CHANGED', sent: [] },
  { name: 'Enter after a change far into a long text', ...ENTER, before: "$search.Text = 'a' * 9000", then: "$search.Text = ('a' * 8999) + 'b'", said: 'CHANGED', sent: [] },
  { name: 'Enter after the text became unreadable', ...ENTER, before: FILLED, then: '$search.Text = $null', said: 'CHANGED', sent: [] },
  { name: 'Enter where the text was never readable', ...ENTER, said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: 'Enter where the text can suddenly be read', ...ENTER, then: FILLED, said: 'CHANGED', sent: [] },
  { name: 'Enter in a document', ...ENTER, before: "$search.Kind = 'Document'; $search.Text = 'hello'", then: "$search.Text = 'hullo'", said: 'CHANGED', sent: [] },
  { name: 'Enter in a message box that only offers its text as text', ...ENTER, before: "$search.HasValue = $false; $search.HasText = $true; $search.Text = 'hello'", then: "$search.Text = 'hullo'", said: 'CHANGED', sent: [] },
  { name: 'Enter in a password field never reads it', mode: 'keys', env: { KEYS: '13', VALUE: 'none' }, before: "[World]::Focus = New-Fake 'secret' @{ IsPassword = $true; HasValue = $true; Text = 'hunter2' }", said: 'SECRET', sent: [] },

  // Where nobody can tell what has the focus
  { name: 'the window itself has the focus', ...keys, before: '[World]::Focus = $window', said: 'FRAME', sent: [] },
  { name: 'the window itself, even when it has text', ...keys, before: '[World]::Focus = $window; $window.HasText = $true', said: 'FRAME', sent: [] },
  { name: 'a titled window inside the frame', ...keys, before: `[World]::Path = 'C:\\apps\\eclipse.exe'; ${focus('Window')}`, said: 'FRAME', sent: [] },
  { name: 'a pane without text', ...keys, before: focus('Pane'), said: 'FRAME', sent: [] },
  { name: 'typing into a pane without text', mode: 'type', env: type('ls'), before: focus('Pane'), said: 'FRAME', sent: [] },
  { name: 'a pane with text', ...keys, before: focus('Pane', '; HasText = $true'), said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: 'a native edit control that says it is a pane', ...keys, before: focus('Pane', "; ClassName = 'Scintilla'; NativeWindowHandle = 9"), said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: 'only the page of a code editor', ...keys, before: all(CODE, PAGE), said: 'FRAME', sent: [] },
  { name: 'typing into only the page of a code editor', mode: 'type', env: type('ls'), before: all(CODE, PAGE), said: 'FRAME', sent: [] },
  { name: 'nothing focused in a code editor', ...keys, before: all(CODE, '[World]::Focus = $null'), said: 'FRAME', sent: [] },
  { name: 'the text area of a code editor', ...keys, before: CODE, said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: 'typing into the text area of a code editor', mode: 'type', env: type('let a'), before: CODE, said: ['TYPED', 'OK'], sent: ['text:let a'] },
  { name: 'a named editor pane of a code editor', ...keys, before: all("[World]::Path = 'C:\\apps\\devenv.exe'", focus('Document', '; HasText = $true', 'WpfTextView')), said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: "a browser's page", mode: 'keys', env: { KEYS: '17,87' }, before: all("[World]::Path = 'C:\\apps\\chrome.exe'", PAGE), said: ['PRESSED', 'OK'], sent: ['combo:17,87'] },

  // JetBrains IDEs never say whether the editor or the terminal has the focus, not even when they name a field.
  ...['idea64', 'Rider64', 'studio64', 'pycharm', 'fleet'].flatMap((name): Case[] => {
    const before = `[World]::Path = 'C:\\apps\\${name}.exe'`;
    return [
      { name: `a key in ${name}`, ...keys, before, said: 'IDE', sent: [] },
      { name: `typing in ${name}`, mode: 'type', env: type('ls'), before: all(before, '$target = $message'), said: 'IDE', sent: [] },
      { name: `a click in ${name}`, ...click, before: all(before, '$target = $next'), said: clicked, sent: CLICK },
    ];
  }),

  // A field that runs what is typed, should the rules ever let one through
  ...([['an address bar', "$search.AutomationId = '41477'"], ['the address bar of File Explorer', "[World]::Path = 'C:\\Windows\\explorer.exe'; $search.Name = 'Address Bar'"],
    ['the Run box', "[World]::Path = 'C:\\Windows\\explorer.exe'; $search.Parent = New-Fake '12298' @{ Kind = 'ComboBox'; Name = 'Open:' }"], ['Start', "[World]::Path = 'C:\\x\\SearchHost.exe'"]] as const)
    .map(([name, before]): Case => ({ name: `typing into ${name}`, mode: 'type', env: type('C:\\Users'), before, said: 'COMMAND', sent: [] })),
  { name: 'typing after the focus went on to an address bar', mode: 'type', env: type('hi'), before: "$target = $message; $search.AutomationId = '41477'", then: on('!focus:message', 1, '[World]::Focus = $search'), said: 'STALE', sent: ['focus:message'] },
  // The address bar and the search box have the same id. The group around them tells them apart, in every language.
  ...['Address Bar', 'Adressleiste', 'アドレス バー'].flatMap((name) => ['PART_AutoSuggestBox', 'SomeBox', ''].flatMap((around): Case[] => {
    const before = explorerBox(name, around);
    return [
      { name: `typing into ${name} in "${around}"`, mode: 'type', env: type('C:\\Users'), before, said: 'COMMAND', sent: [] },
      ...(name === 'アドレス バー' ? [] : ['13', '32', '65', '16,65', '48', '17,86', '17,16,86', '17,13', '18,13', '17,16,13', '17,18,69', '17,77']).map((codes): Case => ({ name: `${codes} in ${name} in "${around}"`, mode: 'keys', env: { KEYS: codes }, before, said: 'COMMAND', sent: [] })),
    ];
  })),
  ...['27', '9', '16,9', '40', '46', '17,65', '17,67', '115'].map((codes): Case => ({ name: `${codes} in the address bar`, mode: 'keys', env: { KEYS: codes }, before: explorerBox('Address Bar', 'PART_AutoSuggestBox'), said: ['PRESSED', 'OK'], sent: [`combo:${codes}`] })),
  ...[[' Search Documents', 'FileExplorerSearchBox'], [' Dokumente durchsuchen', 'FileExplorerSearchBox'], [' Search Documents', '']].flatMap(([name, around]): Case[] => [
    { name: `typing into ${name} in "${around}"`, mode: 'type', env: type('cats'), before: explorerBox(name, around), said: ['TYPED', 'OK'], sent: ['text:cats'] },
    { name: `Enter in ${name} in "${around}"`, mode: 'keys', env: { KEYS: '13' }, before: explorerBox(name, around), said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  ]),
  { name: 'Enter in the search of Start', ...keys, before: "[World]::Path = 'C:\\x\\SearchHost.exe'", said: 'COMMAND', sent: [] },
  { name: 'Enter on a result in Start, which the user said yes to', ...keys, before: "[World]::Path = 'C:\\x\\SearchHost.exe'; [World]::Focus = New-Fake 'r' @{ Kind = 'ListItem'; Name = 'Notepad' }", said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  { name: 'Enter in the Run box', ...keys, before: "[World]::Path = 'C:\\Windows\\explorer.exe'; $search.Parent = New-Fake '12298' @{ Kind = 'ComboBox'; Name = 'Open:' }", said: 'COMMAND', sent: [] },
  { name: 'the group around a box is told', mode: 'observe', before: explorerBox('Adressleiste', 'PART_AutoSuggestBox'), said: /"parentId":"PART_AutoSuggestBox"/, sent: [] },
  { name: 'typing into the search box of File Explorer', mode: 'type', env: type('cats'), before: "[World]::Path = 'C:\\Windows\\explorer.exe'; $search.Name = ' Search Documents'", said: ['TYPED', 'OK'], sent: ['text:cats'], tail: ['focused', 'cursor', 'held', 'front'] },

  // What is selected in a list of files, all of which Enter opens
  ...([['$a', '1 this'], ['$b', '1'], ['$a, $b', '2'], ['none', '0']] as const).flatMap(([selected, told]): Case[] => [
    { name: `tells that "${told}" is selected`, mode: 'observe', before: file(selected), said: new RegExp(`"selection":"${told}"`), sent: [] },
    { name: `stands for the selection, "${told}"`, mode: 'observe', before: file(selected), said: new RegExp(`"selectionMark":"${markOf(selected)}"`), sent: [] },
    ...['13', '46', '16,46', '17,88'].map((keys): Case => ({ name: `${keys} with "${told}" selected, as it was judged`, mode: 'keys', env: { KEYS: keys, SELECTION: markOf(selected) }, before: file(selected), said: ['PRESSED', 'OK'], sent: [`combo:${keys}`] })),
  ]),
  { name: 'a cell of the one selected file', mode: 'observe', before: file('$a', "; [World]::Focus = New-Fake 'System.Size' @{ Name = 'Size'; Parent = $a }"), said: /"selection":"1 this"/, sent: [] },
  ...(['On', 'Off'] as const).map((state) => ({ name: `a switch that is ${state}`, mode: 'observe', before: `$mute = New-Fake 'mute' @{ Kind = 'Button'; Name = 'Mute'; Switch = '${state}' }`, said: new RegExp(`"on":${state === 'On'}`), sent: [] })),
  { name: 'a button that is no switch', mode: 'observe', before: '', said: /^(?!.*"on":).*Next/, sent: [] },
  { name: 'a selection that cannot be read', mode: 'observe', before: file(''), said: /^(?!.*"selection").*a\.txt/, sent: [] },
  ...([['$a', ['a.txt']], ['$b', ['b.cmd']], ['$b, $a', ['b.cmd', 'a.txt']], ['none', []]] as const).map(([selected, names]): Case =>
    ({ name: `names what is selected, ${selected}`, mode: 'observe', before: file(selected), said: new RegExp(`"selectedNames":${JSON.stringify(names).replace(/[[\].]/g, '\\$&')}`), sent: [] })),
  { name: 'a selected file without a name', mode: 'observe', before: file('$a, $b', "; $b.Name = ' '"), said: /^(?!.*"select).*a\.txt/, sent: [] },
  { name: 'names 50 selected files', mode: 'observe', before: file('$a', many(50)), said: /"selectedNames":\["f1",.*"f50"\]/, sent: [] },
  { name: 'names none of 51 selected files', mode: 'observe', before: file('$a', many(51)), said: /^(?=.*"selection":"51")(?=.*"selectionMark":"\d+:)(?!.*"selectedNames")/, sent: [] },
  ...['13', '46', '16,46', '17,88'].map((keys): Case => ({ name: `${keys} after a selected file was replaced by another in its place`, mode: 'keys', env: { KEYS: keys, SELECTION: markOf('$a, $b') }, before: file('$a, $b'), then: "$b.Name = 'c.cmd'", said: 'SELECTION', sent: [] })),
  { name: 'a selection with an item that has no id', mode: 'observe', before: file('$a, $x', "; $x = [FakeElement]::new(); $x.Id = -1; [World]::Selected = [FakeElement[]]@($a, $x)"), said: /^(?!.*"selection).*a\.txt/, sent: [] },
  { name: 'a list in another app is not asked', mode: 'observe', before: file('$a', "; [World]::Path = 'C:\\apps\\chat.exe'"), said: /^(?!.*"selection").*a\.txt/, sent: [] },
  { name: 'Enter with a selection nobody can read, which the user said yes to', mode: 'keys', env: { KEYS: '13', SELECTION: 'none' }, before: file(''), said: ['PRESSED', 'OK'], sent: ['combo:13'] },
  ...([['more was selected', '$a', '$a, $b'], ['another one was selected', '$a', '$b'], ['as many others were selected', '$a, $b', '$a, $c'], ['nothing can be read any more', '$a', '']] as const)
    .flatMap(([name, before, after]) => ['13', '32', '46', '16,46', '17,88'].map((keys): Case => ({ name: `${keys} after ${name}`, mode: 'keys', env: { KEYS: keys, SELECTION: markOf(before) }, before: file(before), then: selects(after), said: 'SELECTION', sent: [] }))),
  { name: 'the same items in another order', mode: 'keys', env: { KEYS: '46', SELECTION: markOf('$a, $b') }, before: file('$a, $b'), then: selects('$b, $a'), said: ['PRESSED', 'OK'], sent: ['combo:46'] },

  // Typing
  { name: 'types in pieces, breaks as Shift+Enter', mode: 'type', env: type('12345678901234567890ab\r\nc\td'), said: ['TYPED', 'OK'], sent: ['text:12345678901234567890', 'text:ab', 'combo:16,13', 'text:c', 'combo:9', 'text:d'], tail: ['focused', 'cursor', 'held', 'front'] },
  // The name of a file in Explorer
  { name: 'renames a file: opens its name first, and keeps the ending', ...RENAMES, then: OPENS_NAME('Hard.txt', 'Hard', 'Notes.txt'), said: ['TYPED', 'OK'], sent: ['focus:row', 'combo:113', 'combo:17,65', 'text:Notes.txt'] },
  { name: 'renames a folder, whose dot is no ending', ...RENAMES, before: FILE_ROW('v1.2'), then: OPENS_NAME('v1.2', 'v1.2', 'Notes'), said: ['TYPED', 'OK'], sent: ['focus:row', 'combo:113', 'combo:17,65', 'text:Notes'] },
  { name: 'takes another ending when one is asked for', ...RENAMES, env: { ...type('Notes.md'), RENAME: '1', REPLACE: 'now' }, then: OPENS_NAME('Hard.txt', 'Hard', 'Notes.md'), said: ['TYPED', 'OK'], sent: ['focus:row', 'combo:113', 'combo:17,65', 'text:Notes.md'] },
  { name: 'types nothing when the name does not open', ...RENAMES, said: 'NORENAME', sent: ['focus:row', 'combo:113'] },
  { name: 'types nothing when several files are selected', ...RENAMES, before: all(FILE_ROW('Hard.txt'), "$other = New-Fake 'other' @{ Kind = 'ListItem'; Name = 'List.txt' }; [World]::Selected = [FakeElement[]]@($row, $other)"), said: 'SELECTION', sent: ['focus:row'] },
  { name: 'keeps the ending in a name that is open already', mode: 'type', env: { ...type('Notes'), REPLACE: 'now' }, before: all(FILE_ROW('Hard.txt'), "$box = New-Fake 'box' @{ Name = 'Hard.txt'; HasValue = $true; Text = 'Hard.txt' }; $target = $null; [World]::Focus = $box; [World]::Picked = 'Hard'"), then: all(on('!combo:17,65', 1, "[World]::Picked = 'Hard.txt'"), on('!text:Notes.txt', 1, "$box.Text = 'Notes.txt'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:Notes.txt'] },
  { name: 'keeps the ending after a click into the name', mode: 'type', env: { ...type('Notes'), REPLACE: 'now' }, before: all(FILE_ROW('Hard.txt'), "$box = New-Fake 'box' @{ Name = 'Hard.txt'; HasValue = $true; Text = 'Hard.txt' }; $target = $null; [World]::Focus = $box; [World]::Picked = ''; function Test-File { $true }"), then: all(on('!combo:17,65', 1, "[World]::Picked = 'Hard.txt'"), on('!text:Notes.txt', 1, "$box.Text = 'Notes.txt'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:Notes.txt'] },
  { name: 'keeps the ending when all of the name is selected', mode: 'type', env: { ...type('Notes'), REPLACE: 'now' }, before: all(FILE_ROW('Hard.txt'), "$box = New-Fake 'box' @{ Name = 'Hard.txt'; HasValue = $true; Text = 'Hard.txt' }; $target = $null; [World]::Focus = $box; [World]::Picked = 'Hard.txt'; function Test-File { $true }"), then: all(on('!combo:17,65', 1, "[World]::Picked = 'Hard.txt'"), on('!text:Notes.txt', 1, "$box.Text = 'Notes.txt'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:Notes.txt'] },
  { name: 'adds no ending to a folder', mode: 'type', env: { ...type('Notes'), REPLACE: 'now' }, before: all(FILE_ROW('Hard.txt'), "$box = New-Fake 'box' @{ Name = 'Hard.txt'; HasValue = $true; Text = 'Hard.txt' }; $target = $null; [World]::Focus = $box; [World]::Picked = 'Hard.txt'; function Test-File { $false }"), then: all(on('!combo:17,65', 1, "[World]::Picked = 'Hard.txt'"), on('!text:Notes', 1, "$box.Text = 'Notes'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:Notes'] },
  { name: 'replaces the text: selects it all first', mode: 'type', env: { ...type('Unemployed'), REPLACE: 'now' }, before: FILLED, then: on('!text:Unemployed', 1, "$search.Text = 'Unemployed'"), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:Unemployed'] },
  { name: 'replaces the text of a field without the focus', mode: 'type', env: { ...type('hi'), REPLACE: 'now' }, before: "$target = $message; $message.Text = 'old'", then: on('!text:hi', 1, "$message.Text = 'hi'"), said: ['TYPED', 'OK'], sent: ['focus:message', 'combo:17,65', 'text:hi'] },
  ...([['after', 'hellonew'], ['before', 'newhello'], ['within', 'helnewlo']] as const).map(([where, text]): Case =>
    ({ name: `says when the old text stayed ${where} the new one`, mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: on('!text:new', 1, `$search.Text = '${text}'`), said: ['TYPED', 'KEPT'], sent: ['combo:17,65', 'text:new'] })),
  { name: 'takes a completion or a line end after the new text for no old text', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: on('!text:new', 1, "$search.Text = 'news today'"), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:new'] },
  { name: 'new text that holds the old one', mode: 'type', env: { ...type('hello all'), REPLACE: 'now' }, before: FILLED, then: on('!text:hello all', 1, "$search.Text = 'hello all'"), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:hello all'] },
  { name: 'replaces nothing when the text is another one by now', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: "$search.Text = 'hello, one more thing'", said: 'CHANGED', sent: [] },
  { name: 'the focus moved after all was selected', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: on('!combo:17,65', 1, '[World]::Focus = $message'), said: 'STALE', sent: ['combo:17,65'] },
  { name: 'replaces what the app shows as selected', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: all("[World]::Picked = ''", on('!combo:17,65', 1, "[World]::Picked = 'hello'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:new'] },
  { name: 'replaces in a search box while a suggestion is marked', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: SUGGESTS, then: all("[World]::Picked = ''", MARKED, on('!combo:17,65', 1, "[World]::Picked = 'hello'")), said: ['TYPED', 'OK'], sent: ['focus:find', 'combo:17,65', 'text:new'] },
  { name: 'types nothing when the marked item has the keys itself', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: SUGGESTS, then: all("[World]::Picked = ''", MARKED), said: 'UNSELECTED', sent: ['focus:find', 'combo:17,65', 'combo:17,36', 'combo:17,16,35', 'combo:35', 'combo:16,36'] },
  { name: 'types nothing when the box does not tell what is selected', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: SUGGESTS, then: MARKED, said: 'UNSELECTED', sent: ['focus:find', 'combo:17,65'] },
  { name: 'selects in an older field without Ctrl+A', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: all("[World]::Picked = ''", on('!combo:17,16,35', 1, "[World]::Picked = 'hello'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'combo:17,36', 'combo:17,16,35', 'text:new'] },
  { name: 'types nothing when only a part can be selected', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: FILLED, then: all("[World]::Picked = ''", on('!combo:16,36', 1, "[World]::Picked = 'llo'")), said: 'UNSELECTED', sent: ['combo:17,65', 'combo:17,36', 'combo:17,16,35', 'combo:35', 'combo:16,36'] },
  { name: 'types into an empty field that shows a hint', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: "$search.Text = 'Message Ana'", then: all("[World]::Picked = ''", on('!text:new', 1, "$search.Text = 'new'")), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'combo:17,36', 'combo:17,16,35', 'combo:35', 'combo:16,36', 'text:new'] },
  { name: 'replaces in an empty field', mode: 'type', env: { ...type('new'), REPLACE: 'now' }, before: "$search.Text = ''", said: ['TYPED', 'OK'], sent: ['text:new'] },
  { name: 'adds at the end of a field that it gives the focus', mode: 'type', env: type(' more'), before: "$target = $message; $message.Text = 'old'", said: ['TYPED', 'OK'], sent: ['focus:message', 'combo:17,35', 'text: more'] },
  { name: 'adds at the cursor of a field that has the focus', mode: 'type', env: type(' more'), before: FILLED, said: ['TYPED', 'OK'], sent: ['text: more'] },
  { name: 'focuses the field first', mode: 'type', env: type('hi'), before: '$target = $message', said: ['TYPED', 'OK'], sent: ['focus:message', 'text:hi'] },
  { name: 'the field was renamed just before it got the focus', mode: 'type', env: type('hi'), before: '$target = $message', then: on('read:root', 1, "$message.Name = 'Password'"), said: 'STALE', sent: [] },
  { name: 'the focus did not stay in the field', mode: 'type', env: type('hi'), before: '$target = $message', then: on('!focus:message', 1, '[World]::Focus = $search'), said: 'STALE', sent: ['focus:message'] },
  { name: 'the focus moved before the first piece', mode: 'type', env: type('hi'), then: on('read:root', 1, '[World]::Focus = $message'), said: 'STALE', sent: [] },
  { name: 'the focused field was renamed during the last walk before typing', mode: 'type', env: type('hi'), then: on('read:root', 1, "$search.Name = 'Run command'"), said: 'STALE', sent: [] },
  { name: 'the focus moved between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '[World]::Focus = $message'), said: ['TYPED', 'STALE'], sent: ['text:a'] },
  { name: 'the focus moved during the walk between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, "[World]::On('walk', 2, { [World]::Focus = $message })"), said: ['TYPED', 'STALE'], sent: ['text:a'] },
  { name: 'the field became a password field between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '$search.IsPassword = $true'), said: ['TYPED', 'SECRET'], sent: ['text:a'] },
  { name: 'the field became a terminal between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, "$search.Name = 'Terminal'"), said: ['TYPED', 'BLOCKED'], sent: ['text:a'] },
  { name: 'a growing, renamed field keeps its text coming', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, "$search.Name = 'Draft'; $search.Box = @(100, 100, 300, 200)"), said: ['TYPED', 'OK'], sent: ['text:a', 'combo:16,13', 'text:b'] },
  { name: 'a modifier pressed between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '[World]::HeldDown = $true'), said: ['TYPED', 'HELD'], sent: ['text:a'] },
  { name: 'another window between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '[World]::FrontWindow = [IntPtr]::new(2)'), said: ['TYPED', 'WINDOW'], sent: ['text:a'] },
  { name: 'the mouse moved between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '[World]::Cursor = @(1, 1)'), said: ['TYPED', 'MOVED'], sent: ['text:a'] },
  { name: 'an unreadable focus between pieces', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '[World]::FocusThrows = $true'), said: ['TYPED', 'ERROR'], sent: ['text:a'] },
  { name: 'stopped while typing', mode: 'type', env: type('a\nb'), then: on('!text:a', 1, '[World]::Input.Close()'), said: ['TYPED', 'CANCELLED'], sent: ['text:a'] },
  { name: 'says that it typed before it does', mode: 'type', env: type('a'), then: on('!text:a', 1, "[Console]::Out.WriteLine('SENT')"), said: ['TYPED', 'SENT', 'OK'], sent: ['text:a'] },
  { name: 'typing into a password field', mode: 'type', env: type('a'), before: '$target = $message; $message.IsPassword = $true', said: 'SECRET', sent: [] },
  { name: 'typing into a focused password field', mode: 'type', env: type('a'), before: '$search.IsPassword = $true', said: 'SECRET', sent: [] },
  { name: 'typing into the search box of the Xbox app', mode: 'type', env: type('a'), before: "$target = $search; $search.ClassName = 'min-w-0 caret-selection-color-xbox-console-highlight flex'", said: ['TYPED', 'OK'], sent: ['text:a'] },
  { name: 'typing into a real console next to such a class', mode: 'type', env: type('a'), before: "$target = $search; $search.ClassName = 'color-xbox-console-highlight my-console'", said: 'BLOCKED', sent: [] },
  { name: 'types again, letter by letter, when the app lost some', mode: 'type', env: type('cats'), before: "$target = $search; $search.Text = ''", then: on('!text:cats', 1, "$search.Text = 'cts'; [World]::Picked = 'cts'"), said: ['TYPED', 'OK'], sent: ['text:cats', 'combo:17,65', 'text:c', 'text:a', 'text:t', 'text:s'] },
  { name: 'leaves a text alone that the app wrote in its own way', mode: 'type', env: type('0123'), before: "$target = $search; $search.Text = ''", then: on('!text:0123', 1, "$search.Text = '+20'"), said: ['TYPED', 'OK'], sent: ['text:0123'] },
  { name: 'leaves a text alone that only came late', mode: 'type', env: type('cats'), before: "$target = $search; $search.Text = ''", then: all(on('!text:cats', 1, "$search.Text = 'ca'"), on('sleep', 3, "$search.Text = 'cats'")), said: ['TYPED', 'OK'], sent: ['text:cats'] },
  { name: 'types nothing twice next to a text of the user', mode: 'type', env: type('cats'), before: "$target = $search; $search.Text = 'my '", then: on('!text:cats', 1, "$search.Text = 'ct'"), said: ['TYPED', 'OK'], sent: ['text:cats'] },
  { name: 'typing into a terminal', mode: 'type', env: type('a'), before: "$target = $search; $search.ClassName = 'xterm-helper'", said: 'BLOCKED', sent: [] },
  { name: 'typing with nothing focused', mode: 'type', env: type('a'), before: '[World]::Focus = $null', said: 'NOFOCUS', sent: [] },

  // Scrolling
  { name: 'scrolls over the judged control', mode: 'scroll', env: { DIRECTION: 'down' }, before: '$target = $next', said: 'OK 150,320', sent: ['wheel:-600'], tail: ['read:next', 'top', 'held', 'front', 'cursor'] },
  { name: 'zooms with the wheel where it is', mode: 'scroll', env: { DIRECTION: 'up', ZOOM: '3' }, before: '$target = $next', said: ['CTRL', 'UP', 'OK 150,320'], sent: ['zoom:120x3'], tail: ['read:next', 'top', 'held', 'front', 'cursor'] },
  { name: 'renamed while its surroundings are read before scrolling', ...scroll, before: '$target = $next', then: on('read:root', 2, PAY), said: 'STALE 150,320', sent: [] },
  { name: 'scrolling with another window over the point', ...scroll, then: '[World]::TopAtPoint = [IntPtr]::new(2)', said: 'COVERED 500,400', sent: [] },
  { name: 'the mouse moved before the wheel turns', ...scroll, then: on('focused', 1, '[World]::Cursor = @(1, 1)'), said: 'MOVED', sent: [] },
  { name: 'scrolling over a box inside a spinner', ...scroll, before: "$spin = New-Fake 'spin' @{ Kind = 'Spinner' }; [World]::Under = New-Fake 'inner' @{ Parent = $spin }", said: 'VALUE 500,400', sent: [] },
  { name: 'scrolling with the focus in a box inside a list', ...scroll, before: "$combo = New-Fake 'combo' @{ Kind = 'ComboBox' }; [World]::Focus = New-Fake 'inner' @{ Parent = $combo }", said: 'VALUE 500,400', sent: [] },

  { name: 'lets the app scroll a control into view, and presses nothing', mode: 'reveal', before: '$target = $next; $next.IsOffscreen = $true', said: 'OK', sent: ['reveal:Next'], tail: ['held', 'front'] },
  { name: 'reveals no control that has changed', mode: 'reveal', before: '$target = $next', then: PAY, said: 'STALE', sent: [] },
  { name: 'tells the files of a folder that are out of view', mode: 'observe', before: FOLDER, said: /"unseen":\["zebra\.txt","Hard","Hard"\]/, sent: [] },
  { name: 'tells them of File Explorer only', mode: 'observe', before: FOLDER.replace(/\[World\]::Path = [^;]*;/, ''), said: /"unseen":\[\]/, sent: [] },
  { name: 'brings such a file into view by its name', mode: 'reveal', env: { UNSEEN: 'unseen|zebra.txt' }, before: FOLDER, said: 'OK', sent: ['realize:zebra.txt', 'reveal:zebra.txt'], tail: ['held', 'front'] },
  { name: 'does not choose between two of one name', mode: 'reveal', env: { UNSEEN: 'unseen|Hard' }, before: FOLDER, said: 'STALE', sent: [] },
  { name: 'does not press a file that is out of view', mode: 'click', env: { UNSEEN: 'unseen|zebra.txt' }, before: FOLDER, said: 'HIDDEN', sent: [] },
  { name: 'says when the app cannot scroll to it', mode: 'reveal', before: '$target = $search', said: 'HIDDEN', sent: [] },

  { name: 'glides faster when the user wants that, with the same checks', mode: 'hover', env: { GLIDE: '2' }, before: '$target = $next', then: on('sleep', 1, '[World]::Cursor = @(1, 1)'), said: 'MOVED', sent: [] },

  // What needs no AI
  { name: 'scrolls where the mouse is, and does not move it', mode: 'instant', env: { DIRECTION: 'down', NOTCHES: '5' }, said: 'OK', sent: ['wheel:-600'], tail: ['top', 'held', 'front'] },
  { name: 'does not mind that the mouse has moved', mode: 'instant', env: { DIRECTION: 'up', NOTCHES: '2', CURSOR: '1,1' }, said: 'OK', sent: ['wheel:240'] },
  { name: 'goes to the middle when the mouse is on the toolbar', mode: 'instant', env: { DIRECTION: 'up', NOTCHES: '5' }, before: '[World]::Cursor = @(300, 40)', said: 'OK 500,400', sent: ['wheel:600'] },
  { name: 'scrolls about a page', mode: 'instant', env: { DIRECTION: 'down', NOTCHES: 'page' }, said: 'OK', sent: ['wheel:-600'] },
  { name: 'goes all the way in several turns', mode: 'instant', env: { DIRECTION: 'down', NOTCHES: '600' }, said: 'OK', sent: ['wheel:-24000', 'wheel:-24000', 'wheel:-24000'] },
  { name: 'changes no value by scrolling', mode: 'instant', env: { DIRECTION: 'down', NOTCHES: '5' }, before: "[World]::Under = New-Fake 'volume' @{ Kind = 'Slider' }", said: 'VALUE', sent: [] },
  { name: 'does nothing in another window', mode: 'instant', env: { DIRECTION: 'down', NOTCHES: '5' }, then: '[World]::TopAtPoint = [IntPtr]::new(2)', said: 'COVERED 500,400', sent: [] },
  { name: 'changes the tab of a browser', mode: 'instant', env: { KEYS: '17,9', TABS: '1' }, before: "[World]::Path = 'C:\\chrome.exe'", said: 'OK', sent: ['combo:17,9'], tail: ['held', 'front'] },
  { name: 'presses these keys in no other app', mode: 'instant', env: { KEYS: '17,9', TABS: '1' }, before: "[World]::Path = 'C:\\winword.exe'", said: 'ELSEWHERE', sent: [] },
  { name: 'does not reload File Explorer as if it were a page', mode: 'instant', env: { KEYS: '116' }, before: "[World]::Path = 'C:\\explorer.exe'", said: 'ELSEWHERE', sent: [] },

  // Opening an app: its button on the taskbar, or else Windows Search.
  { name: 'clicks the button on the taskbar', ...opens('Discord'), said: ['DOWN', 'UP', 'OK 150,790'], sent: CLICK },
  { name: 'knows Edge by its short name', ...opens('edge'), said: ['DOWN', 'UP', 'OK 50,790'], sent: CLICK },
  { name: 'searches for an app that is not on the taskbar', ...opens('Paint'), before: "$hits = @('Paint, App, Press right to switch preview', 'paint, See web results')", then: SEARCHING, said: ['DOWN', 'UP', 'OK 400,150'], sent: ['combo:91,83', 'text:Paint', ...CLICK] },
  { name: 'does not take a longer name for the app', ...opens('Visual Studio'), before: "$hits = @('Visual Studio Code, App', 'Visual Studio, App')", then: SEARCHING, said: ['DOWN', 'UP', 'OK 400,200'], sent: ['combo:91,83', 'text:Visual Studio', ...CLICK] },
  { name: 'searches when something lies over the taskbar', ...opens('Discord'), before: "$hits = @('Discord, App')", then: `[World]::TopAtPoint = [IntPtr]::new(2); ${SEARCHING}`, said: ['DOWN', 'UP', 'OK 400,150'], sent: ['combo:91,83', 'text:Discord', ...CLICK] },
  { name: 'opens no file and no page, and closes the search', ...opens('Paint'), before: "$hits = @('Paint, Text Document', 'Paint, See web results', 'Paint Shop, App')", then: SEARCHING, said: 'NOTFOUND 500,600', sent: ['combo:91,83', 'text:Paint', 'combo:91'] },
  { name: 'takes the best match when the search does not tell what it shows, for an installed app', ...opens('paint'), before: "$apps = @('Paint Shop', 'Paint')", then: SEARCHING, said: 'OK 500,600', sent: ['combo:91,83', 'text:Paint', 'combo:13'] },
  { name: 'types the full name of an app that is called by a short one', ...opens('word pad'), before: "$apps = @('Windows WordPad')", then: SEARCHING, said: 'OK 500,600', sent: ['combo:91,83', 'text:Windows WordPad', 'combo:13'] },
  { name: 'does not search for an app that is not installed', ...opens('Paint'), before: "$apps = @('Paint Shop')", then: SEARCHING, said: 'NOTFOUND 500,600', sent: [] },
  { name: 'opens no other result that it can read, although the app is installed', ...opens('Paint'), before: "$apps = @('Paint'); $hits = @('Paint, See web results')", then: SEARCHING, said: 'NOTFOUND 500,600', sent: ['combo:91,83', 'text:Paint', 'combo:91'] },
  { name: 'does not press Enter in another window that came up over the search', ...opens('Paint'), before: "$apps = @('Paint')", then: `${SEARCHING}; ${on('!text:Paint', 1, '[World]::FrontWindow = [IntPtr]::new(3)')}`, said: 'WINDOW 500,600', sent: ['combo:91,83', 'text:Paint'] },
  { name: 'types nothing when the search does not come up', ...opens('Paint'), said: 'NOSEARCH 500,600', sent: ['combo:91,83'] },
  { name: 'types nothing when another window came up over the search', ...opens('Paint'), then: `${SEARCHING}; [World]::On('!combo:91,83', 1, { [World]::On('held', 1, { [World]::FrontWindow = [IntPtr]::new(3) }) })`, said: 'WINDOW 500,600', sent: ['combo:91,83'] },
  { name: 'stops while it searches, and closes the search', ...opens('Paint'), then: `${SEARCHING}; ${on('!text:Paint', 1, '[World]::Input.Close()')}`, said: 'CANCELLED 500,600', sent: ['combo:91,83', 'text:Paint', 'combo:91'] },
  { name: 'leaves the mouse to the user on the way to the taskbar', ...opens('Discord'), then: on('sleep', 5, '[World]::Cursor = @(1, 1)'), said: 'MOVED', sent: [] },

  { name: 'takes back its own drawing although the canvas does not tell what it is', mode: 'keys', env: { KEYS: '17,90', DREW: '1' }, before: focus('Pane'), said: ['PRESSED', 'OK'], sent: ['combo:17,90'] },
  { name: 'does not undo in such a part when it drew nothing there', mode: 'keys', env: { KEYS: '17,90' }, before: focus('Pane'), said: 'FRAME', sent: [] },
  { name: 'presses nothing but undo there', mode: 'keys', env: { KEYS: '13', DREW: '1' }, before: focus('Pane'), said: 'FRAME', sent: [] },
  { name: 'types nothing there', mode: 'type', env: { ...type('ls'), KEYS: '17,90', DREW: '1' }, before: focus('Pane'), said: 'FRAME', sent: [] },
  { name: 'presses undo several times', mode: 'keys', env: { KEYS: '17,90', TIMES: '3' }, said: ['PRESSED', 'OK'], sent: ['combo:17,90', 'combo:17,90', 'combo:17,90'] },
  { name: 'stops pressing undo when another window comes up', mode: 'keys', env: { KEYS: '17,90', TIMES: '3' }, then: on('!combo:17,90', 1, '[World]::FrontWindow = [IntPtr]::new(2)'), said: ['PRESSED', 'WINDOW'], sent: ['combo:17,90'] },

  // A move in a word game.
  { name: 'enters a word in place of the one before', mode: 'submit', env: type('train'), said: ['TYPED', 'OK'], sent: ['combo:17,65', 'text:train', 'combo:13'] },
  { name: 'presses the keys of a word when the game has no field', mode: 'submit', env: type('ab1'), before: '[World]::Focus = $null', said: ['TYPED', 'OK'], sent: ['combo:65', 'combo:66', 'combo:49', 'combo:13'] },
  { name: 'types a word as text when the keyboard has other letters', mode: 'submit', env: type('ab'), before: '[World]::Focus = $null; [World]::ArabicKeys = $true', said: ['TYPED', 'OK'], sent: ['text:ab', 'combo:13'] },
  { name: 'does not press Enter once the focus is elsewhere', mode: 'submit', env: type('train'), then: on('!text:train', 1, '[World]::Focus = $message'), said: ['TYPED', 'STALE'], sent: ['combo:17,65', 'text:train'] },
  { name: 'does not press Enter in another window', mode: 'submit', env: type('train'), then: on('!text:train', 1, '[World]::FrontWindow = [IntPtr]::new(2)'), said: ['TYPED', 'WINDOW'], sent: ['combo:17,65', 'text:train'] },
  { name: 'enters no word into a password field', mode: 'submit', env: type('train'), before: '$search.IsPassword = $true', said: 'SECRET', sent: [] },
  { name: 'enters no word into a terminal', mode: 'submit', env: type('train'), before: "$search.ClassName = 'xterm-helper'", said: 'BLOCKED', sent: [] },
  { name: 'enters no word into an address bar', mode: 'submit', env: type('cmd'), before: "[World]::Path = 'C:\\Windows\\explorer.exe'; $search.Name = 'Address Bar'", said: 'COMMAND', sent: [] },

  // Drawing: several strokes, each looked at before it is made.
  { name: 'draws one stroke after the other', ...draws, then: GO, said: ['READY', 'DOWN', 'UP', 'DOWN', 'UP', 'OK 200,300'], sent: ['stroke:100,200,300,200', 'stroke:200,300'] },
  { name: 'draws nothing over another window', ...draws, then: '[World]::TopAtPoint = [IntPtr]::new(2)', said: 'STALE', sent: [] },
  { name: 'draws nothing in a window that moved', ...draws, then: "[World]::FrameNow = '5,0,1005,800'", said: 'STALE', sent: [] },
  { name: 'does not go on when a window came over the canvas', ...draws, then: `${GO}; ${on('!stroke:100,200,300,200', 1, '[World]::TopAtPoint = [IntPtr]::new(2)')}`, said: ['READY', 'DOWN', 'UP', 'STALE 300,200'], sent: ['stroke:100,200,300,200'] },
  { name: 'stops between two strokes', ...draws, then: `${GO}; ${on('!stroke:100,200,300,200', 1, '[World]::Input.Close()')}`, said: ['READY', 'DOWN', 'UP', 'CANCELLED 300,200'], sent: ['stroke:100,200,300,200'] },
  { name: 'leaves the mouse to the user while it draws', ...draws, then: `${GO}; ${on('!stroke:100,200,300,200', 1, '[World]::Cursor = @(1, 1)')}`, said: ['READY', 'DOWN', 'UP', 'MOVED'], sent: ['stroke:100,200,300,200'] },

  // Warming up only starts the script, so that Windows has scanned it before the first task.
  { name: 'warms up without looking at a window', mode: 'warm', said: [], sent: [], untouched: true },
  { name: 'warms up whatever is in front', mode: 'warm', then: '[World]::FrontWindow = [IntPtr]::new(2); [World]::Physical = $false', said: [], sent: [], untouched: true },

  // Yap Yap's own window is in front: only the other windows are listed.
  { name: 'lists the windows and reads nothing', mode: 'windows', said: /^\{"windows":\[\]\}$/, sent: [], only: ['front'] },
  { name: 'lists nothing once another window is in front', mode: 'windows', then: '[World]::FrontWindow = [IntPtr]::new(2)', said: [], sent: [], only: ['front'] },

  // Looking: `complete` decides whether the window may be captured.
  { name: 'reads the whole window', mode: 'observe', said: /"complete":true/, sent: [] },
  { name: 'a part that cannot be read', mode: 'observe', before: "$broken = New-Fake 'g' @{ Kind = 'Group' }", then: '$broken.Gone = $true', said: /"complete":false/, sent: [] },
  { name: 'a focus that cannot be read', mode: 'observe', then: '[World]::FocusThrows = $true', said: /"complete":false/, sent: [] },
  { name: 'the text of the focused field, with its mark', mode: 'observe', before: FILLED, said: /"value":"hello"/, sent: [] },
  { name: 'the text of a message box without a value', mode: 'observe', before: "$search.HasValue = $false; $search.HasText = $true; $search.Text = 'hello'", said: /"value":"hello"/, sent: [] },
  { name: 'the focused field is marked', mode: 'observe', before: FILLED, said: /"mark":"5:[0-9a-f]{64}"/, sent: [] },
  { name: 'a long text says that it is cut', mode: 'observe', before: "$search.Text = 'a' * 6000", said: /"valueCut":true/, sent: [] },
  { name: 'a field that is part of the app itself', mode: 'observe', before: "$search.Name = 'Address and search bar'", said: /^(?!.*"ownUi":false).*"ownUi":true/, sent: [] },
  { name: 'a field in a page, also inside a dialog there', mode: 'observe', before: "$page = New-Fake 'RootWebArea' @{ Kind = 'Document'; Name = 'News' }; $box = New-Fake 'box' @{ Kind = 'Pane'; Name = 'Sign up'; Dialog = $true; Parent = $page }; [World]::Focus = New-Fake 'urlbar-input' @{ Name = 'Address bar'; Parent = $box }; $window.Children.Clear(); [void]$window.Children.Add($page)", said: /^(?!.*urlbar-input[^}]*"ownUi":true)(?!.*"ownUi":true[^}]*urlbar-input)/, sent: [] },
  { name: 'a field behind more controls than fit', mode: 'observe', before: "1..40 | ForEach-Object { $cell = New-Fake ('cell' + $_) @{ Name = 'Name'; HasValue = $true; Text = 'a.txt' }; $cell.AutomationId = 'System.ItemNameDisplay' }; 1..160 | ForEach-Object { $null = New-Fake ('many' + $_) @{ Kind = 'Button'; Name = 'Many' } }; $bar = New-Fake 'bar' @{ Name = 'Address Bar'; HasValue = $true; Text = 'cmd' }", said: /"name":"Address Bar"/, sent: [] },
  { name: 'a password field, whose text is never asked for', mode: 'observe', before: "$secret = New-Fake 'secret' @{ IsPassword = $true; HasValue = $true }", said: /"password":true/, sent: [] },
  { name: 'a native password box that offers its text as its name', mode: 'observe', before: "$secret = New-Fake 'secret' @{ IsPassword = $true; Name = 'swordfish7'; NativeWindowHandle = 9; ClassName = 'Edit' }; [World]::Focus = $secret", said: /^(?!.*swordfish7).*"password":true/, sent: [] },
  { name: 'a password box in a page keeps its label', mode: 'observe', before: "$secret = New-Fake 'secret' @{ IsPassword = $true; Name = 'Your password' }", said: /Your password/, sent: [] },
];

type Result = { said: string[]; sent: string[]; trace: string[]; problem: string };

describe.skipIf(process.platform !== 'win32')('the agent script over a pretend window', () => {
  const results = new Map<string, Result>();
  beforeAll(async () => {
    const literal = (text: string) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(text)}'))`;
    const given = cases.map(({ mode, env = {}, before = '', then = '' }) => ({ mode, env, before, then }));
    const source = `${PRETEND}$rules = ${literal(AGENT_RULES)}\n$main = ${literal(AGENT_MAIN)}\n$cases = ConvertFrom-Json (${literal(JSON.stringify(given))})\n${EACH}`;
    const child = spawn(desktopAssistantPowerShell()!, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(AGENT_BOOTSTRAP, 'utf16le').toString('base64')], { windowsHide: true });
    let out = '';
    let problem = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { problem += chunk; });
    const closed = new Promise((resolve) => child.once('close', resolve));
    child.stdin.end(String(source.length).padStart(10, '0') + source);
    await closed;
    if (!out) throw new Error(`The pretend window did not run: ${problem.slice(0, 2_000)}`);
    (JSON.parse(out.replace(/^\uFEFF/, '')) as Result[]).forEach((result, i) => results.set(cases[i].name, result));
  }, 180_000);

  it('runs the same rules as the real script', () => {
    expect(AGENT_SCRIPT.endsWith(AGENT_RULES + AGENT_MAIN)).toBe(true);
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  it.each(cases)('$mode: $name', ({ name, said, sent, tail, untouched, only }) => {
    const result = results.get(name)!;
    expect(result.problem).toBe('');
    if (said instanceof RegExp) expect(result.said.join('\n')).toMatch(said);
    else expect(result.said).toEqual([said].flat());
    expect(result.sent).toEqual(sent);
    expect(result.trace).not.toContain('value:secret');
    if (only) expect([...new Set(result.trace)]).toEqual(only);
    if (untouched) expect(result.trace).toEqual([]);
    if (tail) {
      // Nothing slow may come between the last look at the control and the input.
      const last = result.trace.lastIndexOf(`!${sent[0].startsWith('button') ? sent[0] : sent.at(-1)}`);
      expect(result.trace.slice(last - tail.length, last)).toEqual(tail);
    }
  });
});
