// Agent mode against a real window, with the real mouse and keyboard. It moves the mouse and takes the focus, so it only
// runs on request, with nobody using the computer for half a minute:
//   YAPYAP_DESKTOP_TESTS=1 npx vitest run src/__tests__/desktopAssistantAgentDriver.desktop.test.ts
// Everything is aimed at one small window this file opens. Before each action that window must be in front, otherwise the
// test fails and nothing is sent.
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeAgentAction, type AgentAction, type AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { createWindowsAgentDriver, runAgentScript } from '../../electron/desktopAssistantAgentDriver';
import { desktopAssistantPowerShell } from '../../electron/desktopAssistantWindowsInventory';
import { cursorPosition, foregroundWindow, windowFrame } from '../../electron/win32';

// Runs each line it is sent on its own window thread and answers with one line of JSON. Closes when its input closes.
const FORM = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Name Native -Namespace Test -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
public struct POINT { public int X; public int Y; }
[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
'@
[void][Test.Native]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))
$form = [Windows.Forms.Form]::new()
$form.Text = 'Agent window check'; $form.TopMost = $true; $form.StartPosition = 'Manual'; $form.SetBounds(200, 150, 700, 600)
function Add-Control($control, $name, $top, $height, $text) {
  $control.Name = $name; $control.AccessibleName = $name; $control.Text = $text; $control.SetBounds(20, $top, 400, $height)
  $form.Controls.Add($control); return $control
}
$search = Add-Control ([Windows.Forms.TextBox]::new()) 'Search' 20 30 ''
$message = [Windows.Forms.TextBox]::new(); $message.Multiline = $true; $message.ScrollBars = 'Vertical'
$message = Add-Control $message 'Message' 70 120 ''
$send = Add-Control ([Windows.Forms.Button]::new()) 'Send' 210 40 'Send'
$next = Add-Control ([Windows.Forms.Button]::new()) 'Next' 260 40 'Next'
$notes = Add-Control ([Windows.Forms.TextBox]::new()) 'myTerminalBox' 310 30 ''; $notes.AccessibleName = 'Notes'
$password = [Windows.Forms.TextBox]::new(); $password.UseSystemPasswordChar = $true
$password = Add-Control $password 'Sign' 350 30 'hunter2'
# Nobody named this one, so Windows may offer its text as its name.
$unnamed = [Windows.Forms.TextBox]::new(); $unnamed.UseSystemPasswordChar = $true; $unnamed.Text = 'swordfish7'; $unnamed.SetBounds(20, 450, 400, 30)
$form.Controls.Add($unnamed)
$result = Add-Control ([Windows.Forms.Label]::new()) 'Result' 400 30 ''
# Said at once and without being asked, because the button is only down for about 40 ms.
$send.Add_MouseDown({ [Console]::Out.WriteLine('{"event":"down"}'); [Console]::Out.Flush() })
$send.Add_Click({ $script:log += 'send;' }); $next.Add_Click({ $script:log += 'next;' })
foreach ($box in $search, $message, $notes, $password) { $box.Add_KeyDown({ $script:log += 'key;' }) }
$script:log = ''
function Reset-Form {
  $script:log = ''; $script:onMove = $null; $next.Text = 'Next'; $next.AccessibleName = 'Next'
  foreach ($box in $search, $message, $notes) { $box.Text = '' }
  [void]$search.Focus()
}
# A second window that takes its time, like a program that starts slowly.
function Open-Late([int]$after) {
  $script:late = [Windows.Forms.Form]::new(); $late.Text = 'Agent late window'; $late.TopMost = $true; $late.StartPosition = 'Manual'; $late.SetBounds(260, 220, 400, 200)
  $script:opener = [Windows.Forms.Timer]::new(); $opener.Interval = $after
  $opener.Add_Tick({ $opener.Stop(); $late.Show(); $late.Activate(); [void][Test.Native]::SetForegroundWindow($late.Handle) })
  $opener.Start()
  return $late.Handle.ToInt64()
}
# Windows often refuses the front to a program that was started in the background, but never to a click. This one is on an
# empty spot, and only when nothing lies over it.
function Show-Front {
  $at = [Test.Native+POINT]::new(); $at.X = 800; $at.Y = 500
  [void][Test.Native]::SetCursorPos($at.X, $at.Y)
  if ([Test.Native]::WindowFromPoint($at) -ne $form.Handle) { throw 'Something lies over the test window' }
  [Test.Native]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [Test.Native]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
}
# Does something as soon as the mouse starts to move, which is in the middle of a glide.
function Set-OnMove([scriptblock]$do) { $script:restAt = [Windows.Forms.Cursor]::Position; $script:onMove = $do }
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$script:line = $reader.ReadLineAsync()
$timer = [Windows.Forms.Timer]::new(); $timer.Interval = 10
$timer.Add_Tick({
  if ($script:onMove -and [Windows.Forms.Cursor]::Position -ne $script:restAt) { $do = $script:onMove; $script:onMove = $null; & $do }
  if (!$script:line.IsCompleted) { return }
  $text = $script:line.Result
  if ($null -eq $text) { $form.Close(); return }
  $script:line = $reader.ReadLineAsync()
  try { $answer = @{ ok = [string](& ([ScriptBlock]::Create($text))) } } catch { $answer = @{ error = [string]$_ } }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress $answer)); [Console]::Out.Flush()
})
$form.Add_Shown({
  # The process starts hidden, and that would hide its first window too.
  [void][Test.Native]::ShowWindow($form.Handle, 0); [void][Test.Native]::ShowWindow($form.Handle, 5)
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ ok = $form.Handle.ToInt64().ToString() })); [Console]::Out.Flush()
})
$timer.Start()
[Windows.Forms.Application]::Run($form)
`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(process.platform !== 'win32' || process.env.YAPYAP_DESKTOP_TESTS !== '1')('the agent driver on a real window', () => {
  let child: ChildProcess;
  let hwnd = '';
  let startedAt: { x: number; y: number } | undefined;
  const waiting: ((line: string) => void)[] = [];
  const answer = () => new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The test window did not answer')), 10_000);
    waiting.push((line) => {
      clearTimeout(timer);
      const reply = JSON.parse(line.replace(/^\uFEFF/, '')) as { ok?: string; error?: string };
      if (reply.error !== undefined) reject(new Error(reply.error));
      else resolve(reply.ok ?? '');
    });
  });
  let onDown: (() => void) | undefined;
  const form = (command: string) => {
    const reply = answer();
    child.stdin!.write(`${command}\n`);
    return reply;
  };
  const log = () => form('$script:log');

  const signal = new AbortController().signal;
  const driver = createWindowsAgentDriver({
    // Only the test's own window is ever looked at or acted on.
    ownWindow: (window) => window !== hwnd,
    captureWindow: async () => undefined,
    patchDifference: () => 0, changeWatch: () => () => [], coverAreas: (shot) => shot,
    supportsImages: () => false,
    pauseEscape: () => {},
    cursor: cursorPosition,
  });

  const look = async (): Promise<AgentObservation> => {
    const observation = await driver.observe(signal);
    if (!observation) throw new Error('The test window is not in front, so nothing was sent');
    // It runs in PowerShell, where the agent rightly never types. The driver is what is tested here.
    observation.window.process = 'agenttest';
    return observation;
  };
  const act = (action: AgentAction, observation: AgentObservation, stop = signal) => {
    if (foregroundWindow() !== hwnd || observation.window.hwnd !== hwnd) throw new Error('The test window is not in front, so nothing was sent');
    driver.resetMouse();
    return driver.act(action, observation, stop);
  };
  const id = (observation: AgentObservation, name: string) => observation.elements.find((e) => e.name === name)!.id;

  beforeAll(async () => {
    // Electron's main process sees physical pixels; Node does not unless it asks, and every position here is physical.
    const koffi = createRequire(import.meta.url)('koffi') as { load(name: string): { func(signature: string): (value: bigint) => unknown } };
    koffi.load('user32.dll').func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t context)')(-4n);
    startedAt = cursorPosition();
    const ready = answer();
    child = spawn(desktopAssistantPowerShell()!, ['-NoLogo', '-NoProfile', '-Sta', '-EncodedCommand', Buffer.from(FORM, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (line.includes('"event":"down"')) onDown?.();
      else waiting.shift()?.(line);
    });
    hwnd = await ready;
  }, 20_000);

  afterAll(async () => {
    const closed = new Promise((resolve) => child.once('close', resolve));
    try {
      if (startedAt) await form(`[Test.Native]::SetCursorPos(${startedAt.x}, ${startedAt.y})`);
    } finally {
      child.stdin!.end();
      await Promise.race([closed, sleep(2_000)]);
      child.kill();
    }
  }, 20_000);

  beforeEach(async () => {
    for (let i = 0; i < 5 && foregroundWindow() !== hwnd; i++) {
      await form('Show-Front');
      await sleep(200);
    }
    if (foregroundWindow() !== hwnd) throw new Error('The test window did not come to the front, so nothing was sent');
    await form('Reset-Form');
    // Away from the buttons, so every glide has some way to go.
    await form('[Test.Native]::SetCursorPos(850, 700)');
  }, 20_000);

  it('lists the controls and never the password', async () => {
    const started = performance.now();
    const observation = await look();
    console.log(`observed ${observation.elements.length} elements in ${Math.round(performance.now() - started)} ms`);
    const names = observation.elements.map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(['Search', 'Message', 'Send', 'Next', 'Notes']));
    const of = (name: string) => observation.elements.find((e) => e.name === name);
    expect(of('Search')).toMatchObject({ kind: 'Edit', focused: true, editable: true });
    expect(of('Message')).toMatchObject({ editable: true, multiline: true });
    expect(of('Notes')).toMatchObject({ terminal: true });
    expect(of('Send')!.terminal).toBeUndefined();
    expect(JSON.stringify(observation)).not.toContain('hunter2');
    expect(JSON.stringify(observation)).not.toContain('swordfish7');
    const { left, top, bottom } = windowFrame(hwnd)!;
    const unnamed = observation.elements.filter((e) => e.kind === 'Edit' && e.secret && e.bounds.top > top && e.bounds.bottom < bottom && e.bounds.left > left);
    expect(unnamed).toHaveLength(2);
    // Also when it has the focus, where it is read in another way.
    await form('$unnamed.Focus()');
    const again = await look();
    expect(again.elements.find((e) => e.focused)).toMatchObject({ secret: true });
    expect(JSON.stringify(again)).not.toContain('swordfish7');
  }, 45_000); // the first look may wait for Windows to scan the script

  it('types Arabic, emoji, quotes and a line break exactly', async () => {
    const text = 'مرحبا 👋👨‍👩‍👧 "x" $env:PATH `n\nsecond line, which is longer than one piece';
    const observation = await look();
    expect(await act({ action: 'type', element: id(observation, 'Message'), text }, observation)).toEqual({ ok: true });
    await sleep(200);
    const typed = Buffer.from(await form('[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($message.Text))'), 'base64').toString('utf8');
    expect(typed).toBe(text.replace('\n', '\r\n'));
    expect(await form('$search.Text')).toBe('');
  }, 20_000);

  it('replaces the text of a field, and adds at its end', async () => {
    await form("$search.Text = 'Lazy Gamers'; $search.Select(0, 0); $message.Text = \"first line`r`nsecond\"; $message.Select(3, 0)");
    let observation = await look();
    expect(await act({ action: 'type', element: id(observation, 'Search'), text: 'Gamers', replace: true }, observation)).toEqual({ ok: true });
    expect(await form('$search.Text')).toBe('Gamers');
    // Older boxes with several lines do not know Ctrl+A.
    observation = await look();
    expect(await act({ action: 'type', element: id(observation, 'Message'), text: 'new text\nin two lines', replace: true }, observation)).toEqual({ ok: true });
    expect(await form("$message.Text -replace '\\r\\n', '|'")).toBe('new text|in two lines');
    // The cursor of a field that only gets the focus now can be anywhere in it.
    await form("$message.Select(3, 0); [void]$search.Focus()");
    observation = await look();
    expect(await act({ action: 'type', element: id(observation, 'Message'), text: ', done' }, observation)).toEqual({ ok: true });
    expect(await form("$message.Text -replace '\\r\\n', '|'")).toBe('new text|in two lines, done');
    expect(await log()).not.toContain('send;');
  }, 30_000);

  it('clicks a button, and clicks a point', async () => {
    let observation = await look();
    expect(await act({ action: 'click', element: id(observation, 'Send') }, observation)).toEqual({ ok: true });
    expect(driver.userMovedMouse()).toBe(false);
    await sleep(100);
    expect(await log()).toBe('send;');
    observation = await look();
    const window = windowFrame(hwnd)!;
    const { left, top, right, bottom } = observation.elements.find((e) => e.name === 'Next')!.bounds;
    const shot = { pngDataUrl: '', width: (window.right - window.left) / 2, height: (window.bottom - window.top) / 2, window };
    const point = { x: ((left + right) / 2 - window.left) / 2, y: ((top + bottom) / 2 - window.top) / 2 };
    const pointed = createWindowsAgentDriver({
      ownWindow: (other) => other !== hwnd, captureWindow: async () => shot, patchDifference: () => 0, changeWatch: () => () => [], coverAreas: (shot) => shot,
      supportsImages: () => true, pauseEscape: () => {}, cursor: cursorPosition,
    });
    if (foregroundWindow() !== hwnd) throw new Error('The test window is not in front, so nothing was sent');
    expect(await pointed.act({ action: 'click_at', ...point }, { ...observation, screenshot: shot }, signal)).toEqual({ ok: true });
    await sleep(100);
    expect(await log()).toBe('send;next;');
  }, 30_000);

  it('sends no key after the focus moved inside the window', async () => {
    const observation = await look();
    await form('$message.Focus()');
    expect(await act({ action: 'keys', combo: 'enter' }, observation)).toMatchObject({ ok: false, kind: 'stale' });
    expect(await act({ action: 'type', text: 'hello' }, observation)).toMatchObject({ ok: false, kind: 'stale' });
    await sleep(100);
    expect(await log()).toBe('');
    expect(await form('$search.Text + $message.Text')).toBe('');
    // And the same key does arrive when the focus is where it was.
    const again = await look();
    expect(await act({ action: 'keys', combo: 'ctrl+a' }, again)).toEqual({ ok: true });
    await sleep(100);
    expect(await log()).not.toBe('');
  }, 30_000);

  it('does not click when the mouse is moved during the glide', async () => {
    const observation = await look();
    await form('Set-OnMove { $at = [Windows.Forms.Cursor]::Position; [void][Test.Native]::SetCursorPos($at.X + 40, $at.Y + 40) }');
    expect(await act({ action: 'click', element: id(observation, 'Send') }, observation)).toMatchObject({ ok: false, kind: 'moved' });
    await sleep(100);
    expect(await log()).toBe('');
  }, 20_000);

  it('does not click a button that became another one, before or during the glide', async () => {
    const rename = "$next.Text = 'Pay'; $next.AccessibleName = 'Pay'";
    let observation = await look();
    await form(rename);
    expect(await act({ action: 'click', element: id(observation, 'Next') }, observation)).toMatchObject({ ok: false, kind: 'stale' });
    await form('Reset-Form');
    observation = await look();
    await form(`Set-OnMove { ${rename} }`);
    expect(await act({ action: 'click', element: id(observation, 'Next') }, observation)).toMatchObject({ ok: false, kind: 'stale' });
    expect(await form('$next.Text')).toBe('Pay'); // it did change on the way
    expect(await log()).toBe('');
  }, 30_000);

  it('refuses a terminal in the script itself', async () => {
    await form('$notes.Focus()');
    const observation = await look();
    // As if the observation had missed it.
    for (const element of observation.elements) delete element.terminal;
    const refusal = { ok: false, kind: 'failed', reason: expect.stringContaining('terminal') };
    expect(await act({ action: 'type', element: id(observation, 'Notes'), text: 'dir' }, observation)).toMatchObject(refusal);
    expect(await act({ action: 'keys', combo: 'enter' }, observation)).toMatchObject(refusal);
    expect(await form('$notes.Text')).toBe('');
    expect(await log()).toBe('');
  }, 30_000);

  it('stops typing when the task is stopped', async () => {
    const observation = await look();
    const stop = new AbortController();
    const typing = act({ action: 'type', element: id(observation, 'Message'), text: 'abcdefghij'.repeat(200) }, observation, stop.signal);
    let length = 0;
    for (let i = 0; i < 200 && !length; i++) {
      await sleep(25);
      length = Number(await form('$message.Text.Length'));
    }
    stop.abort();
    expect(await typing).toMatchObject({ ok: false, reason: expect.stringContaining('already typed') });
    await sleep(200);
    const after = Number(await form('$message.Text.Length'));
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(1_000);
    await sleep(500);
    expect(Number(await form('$message.Text.Length'))).toBe(after);
    expect(await form('[Windows.Forms.Control]::ModifierKeys')).toBe('None');
  }, 30_000);

  it('presses Esc only after its shortcut was switched off', async () => {
    const order: string[] = [];
    const escaping = createWindowsAgentDriver({
      ownWindow: (other) => other !== hwnd, captureWindow: async () => undefined, patchDifference: () => 0, changeWatch: () => () => [], coverAreas: (shot) => shot,
      supportsImages: () => false, pauseEscape: (paused) => { order.push(`paused: ${paused}`); }, cursor: cursorPosition,
    });
    const observation = await look();
    if (foregroundWindow() !== hwnd) throw new Error('The test window is not in front, so nothing was sent');
    expect(await escaping.act({ action: 'keys', combo: 'esc' }, observation, signal)).toEqual({ ok: true });
    expect(order).toEqual(['paused: true', 'paused: false']);
    await sleep(100);
    expect(await log()).toBe('key;');
  }, 20_000);

  it('says whether a click happened when it is stopped while the button is down, and lets go of it', async () => {
    const observation = await look();
    const stop = new AbortController();
    let wasDown = false;
    onDown = () => { wasDown = true; stop.abort(); };
    try {
      const result = await act({ action: 'click', element: id(observation, 'Send') }, observation, stop.signal);
      await sleep(200);
      expect(wasDown).toBe(true);
      expect(await log()).toBe('send;');
      expect(await form('[Windows.Forms.Control]::MouseButtons')).toBe('None');
      // It had gone through, and the answer has to say so one way or the other.
      expect(result.ok || result.already).toBe(result.ok ? true : 'clicked');
    } finally { onDown = undefined; }
  }, 20_000);

  it('names what Enter presses, and sends nothing when the text changed while the card was open', async () => {
    await form("$search.Text = 'hello all'");
    const observation = await look();
    const enter: AgentAction = { action: 'keys', combo: 'enter' };
    expect(describeAgentAction(enter, observation, 'approval')).toBe('Press Enter in Search in Agenttest');
    expect(observation.elements.find((e) => e.focused)).toMatchObject({ value: 'hello all', valueMark: expect.stringMatching(/^9:/), ownUi: true });
    await form("$search.Text = 'hello everyone'; $script:log = ''");
    expect(await act(enter, observation)).toMatchObject({ ok: false, kind: 'stale', reason: expect.stringContaining('text in the field changed') });
    await sleep(100);
    expect(await log()).toBe('');
    expect(await act(enter, await look())).toEqual({ ok: true });
    await sleep(100);
    expect(await log()).toBe('key;');
    await form('$next.Focus()');
    expect(describeAgentAction({ action: 'keys', combo: 'space' }, await look(), 'approval')).toBe('Press Space on Next in Agenttest');
  }, 40_000);

  it('waits for the window of an app that opens slowly', async () => {
    let late = '';
    const opening = createWindowsAgentDriver({
      runScript: async (mode, ...rest) => { if (mode !== 'open') return runAgentScript(mode, ...rest); late = await form('Open-Late 4000'); return 'OK'; },
      ownWindow: () => false, captureWindow: async () => undefined, patchDifference: () => 0, changeWatch: () => () => [], coverAreas: (shot) => shot, supportsImages: () => false, pauseEscape: () => {}, cursor: cursorPosition,
    });
    try {
      const observation = await look();
      const started = performance.now();
      expect(await opening.act({ action: 'open_app', name: 'Agent late window' }, observation, signal)).toEqual({ ok: true });
      expect(performance.now() - started).toBeGreaterThan(3_500);
      expect(performance.now() - started).toBeLessThan(7_000);
      expect(foregroundWindow()).toBe(late);
    } finally { await form('if ($late) { $late.Close() }'); }
  }, 30_000);

  it('scrolls the control under the mouse', async () => {
    await form('$message.Text = (1..80) -join [Environment]::NewLine; $message.Select(0, 0)');
    const observation = await look();
    expect(await act({ action: 'scroll', element: id(observation, 'Message'), direction: 'down' }, observation)).toEqual({ ok: true });
    await sleep(200);
    expect(Number(await form('$message.GetCharIndexFromPosition([Drawing.Point]::new(2, 2))'))).toBeGreaterThan(0);
  }, 20_000);

  it('does nothing for a window that is not in front', async () => {
    const observation = await look();
    const elsewhere = { YAPYAP_AGENT_WINDOW: '1', YAPYAP_AGENT_FOCUS: 'none', YAPYAP_AGENT_KEYS: '13', YAPYAP_AGENT_CURSOR: '0,0' };
    expect(await runAgentScript('keys', elsewhere, signal)).toBe('WINDOW');
    expect(observation.window.hwnd).toBe(hwnd);
    expect(await log()).toBe('');
  }, 20_000);
});
