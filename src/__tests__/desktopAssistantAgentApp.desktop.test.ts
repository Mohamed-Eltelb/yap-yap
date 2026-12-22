// @vitest-environment node
// Agent mode in the real Electron app, from the spoken request to the mouse and keyboard, on one small window of its own.
// It opens windows, moves the mouse and presses keys, so it only runs on request, with nobody using the computer for about
// two minutes, and not while `npm run dev` runs (both need port 5173):
//   YAPYAP_DESKTOP_TESTS=1 npx vitest run src/__tests__/desktopAssistantAgentApp.desktop.test.ts
// Pretended are only the microphone, the speech-to-text and the AI, which answers from a script on 127.0.0.1. The app gets
// a data folder of its own in the temp folder, no provider keys, and none of the global shortcuts except Esc.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { createServer, type Plugin, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { desktopAssistantPowerShell } from '../../electron/desktopAssistantWindowsInventory';
import { cursorPosition } from '../../electron/win32';

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const debugPort = 9377;

// The agent never types in PowerShell, so the window is a program of its own. Each line it reads is one command.
const FORM = String.raw`
using System; using System.Text; using System.Threading; using System.Windows.Forms; using System.Runtime.InteropServices;
static class AgentAppCheck {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  static string log = "";
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  /** The program in front, by its name and the kind of window, with a title only for Windows' own, to say what took the front from the test. */
  static string Front() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); var kind = new StringBuilder(80); GetClassName(GetForegroundWindow(), kind, 80); try { var name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; var title = new StringBuilder(80); if (name == "explorer") GetWindowText(GetForegroundWindow(), title, 80); return name + " (" + kind + (title.Length > 0 ? ", " + title.ToString().Replace("|", " ") : "") + ")"; } catch { return "nothing"; } }
  [STAThread] static void Main() {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    var form = new Form { Text = "Agent app check", StartPosition = FormStartPosition.Manual, KeyPreview = true };
    form.SetBounds(60, 60, 700, 320);
    Func<Control, string, int, Control> add = (control, name, top) => {
      control.Name = control.AccessibleName = name; control.SetBounds(20, top, 400, 36); form.Controls.Add(control); return control;
    };
    var field = add(new TextBox(), "Message Ana", 20); var next = add(new Button { Text = "Next" }, "Next", 80);
    var later = add(new Button { Text = "Later" }, "Later", 130);
    later.Click += (s, e) => log += "later;";
    // Like Discord's: a switch that is called "Mute" whether it is on or off.
    var mute = (CheckBox)add(new CheckBox { Text = "Mute", Appearance = Appearance.Button }, "Mute", 180);
    mute.CheckedChanged += (s, e) => log += mute.Checked ? "muted;" : "unmuted;";
    next.Click += (s, e) => log += "next;";
    form.MouseDown += (s, e) => log += "form;";
    form.KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) log += "esc;"; if (e.KeyCode == Keys.Return) log += "enter;"; };
    var reader = new Thread(() => {
      string line;
      while ((line = Console.ReadLine()) != null) {
        var words = line.Split(' ');
        form.Invoke((Action)(() => {
          if (words[0] == "raise") { form.TopMost = true; form.TopMost = false; field.Focus(); }
          if (words[0] == "text") field.Text = Encoding.UTF8.GetString(Convert.FromBase64String(words.Length > 1 ? words[1] : ""));
          if (words[0] == "reset") { log = ""; field.Text = ""; field.Focus(); }
          var shown = field.Text;
          if (words[0] == "box") { var c = words[1] == "Next" ? next : later; var r = c.RectangleToScreen(c.ClientRectangle); shown = "[" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom + "]"; }
          Console.WriteLine((GetForegroundWindow() == form.Handle) + "|" + log + "|" + Convert.ToBase64String(Encoding.UTF8.GetBytes(shown)) + "|" + Front());
        }));
      }
      form.Invoke((Action)form.Close);
    }) { IsBackground = true };
    form.Shown += (s, e) => { field.Focus(); reader.Start(); };
    Application.Run(form);
  }
}
`;

/** Says what the test puts in `window.__say`, and holds the microphone like the real recorder, so that a dictation has to wait for it. */
const RECORDER = `
import { takeMicrophoneLease } from '/src/utils/microphoneLease.ts';
export async function startAudioRecording(_microphone, _levels, options) {
  const release = takeMicrophoneLease();
  let over = false;
  window.__listening = true;
  const end = () => { over = true; window.__listening = false; release(); };
  options.signal?.addEventListener('abort', end);
  const result = { blob: new Blob(['x']), durationMs: 400, dataUrl: '', mimeType: 'audio/webm', heardSpeech: true };
  void (async () => {
    while (!over && !window.__say) await new Promise(resolve => setTimeout(resolve, 50));
    // Like a real voice, it lasts a moment: the app may only just be starting to listen.
    for (let i = 0; i < 8 && !over; i++) { options.onSpeechFrame?.(true); await new Promise(resolve => setTimeout(resolve, 50)); }
  })();
  return { cancel: end, pause() {}, resume() {}, async stop() { end(); return result; } };
}`;
const SPEECH = 'export async function transcribeRecording() { const text = window.__say; window.__say = ""; return { text }; }';
/** A dictation never ends by itself here, and shows the test what became of it. */
const DICTATION = `
export * from '/src/utils/audioRecorder.ts';
import { takeMicrophoneLease } from '/src/utils/microphoneLease.ts';
export async function startAudioRecording() {
  const release = takeMicrophoneLease();
  window.__dictation = 'recording';
  const end = () => { window.__dictation = 'over'; release(); };
  return { cancel: end, pause() {}, resume() {}, async stop() { end(); return { blob: new Blob(['x']), durationMs: 400, dataUrl: '', mimeType: 'audio/webm' }; } };
}`;
/** The ears that listen while a task runs hear nothing here. They too hold the microphone, and never the real one. */
const EARS = `
import { takeMicrophoneLease } from '/src/utils/microphoneLease.ts';
export async function startAudioRecording(_microphone, _levels, options) {
  const release = takeMicrophoneLease();
  options.signal?.addEventListener('abort', release);
  return { cancel: release, pause() {}, resume() {}, async stop() { release(); return { blob: new Blob([]), durationMs: 0, dataUrl: '', mimeType: 'audio/webm', heardSpeech: false }; } };
}`;
const SHORTCUTS = 'updateShortcuts?.(shortcuts, transformShortcuts(transformPickerShortcut, transforms))';

const pretend: Plugin = {
  name: 'agent-app-check',
  enforce: 'pre',
  resolveId(id, from) {
    if (from?.endsWith('/useDesktopAssistant.ts') && id === './audioRecorder') return '\0check:recorder';
    if (from?.endsWith('/useDesktopAssistant.ts') && id === '../services/live/transcribe') return '\0check:speech';
    if (from?.endsWith('/desktopAssistantEars.ts') && id === './audioRecorder') return '\0check:ears';
    if (from?.endsWith('/src/App.tsx') && id === './utils/audioRecorder') return '\0check:dictation';
    return undefined;
  },
  load(id) { return { '\0check:recorder': RECORDER, '\0check:speech': SPEECH, '\0check:ears': EARS, '\0check:dictation': DICTATION }[id]; },
  transform(code, id) {
    if (!id.endsWith('/src/App.tsx')) return undefined;
    if (code.split(SHORTCUTS).length !== 2) throw new Error('App.tsx registers its shortcuts in another way now, so this test would take the user’s');
    return code.replace(SHORTCUTS, 'updateShortcuts?.({ dictate: [], translate: [], ask: [] }, [])');
  },
};

type Step = (observation: AgentObservation) => object;
/** What the check is asked, and what it answers. Without an answer in the script it says no. */
type Check = (question: { said: string[]; step: { does: string; fields?: { text: string }[] }; answer?: { reply: string } }) => string;
type Asked = { task: string; steps: { action: string; outcome: string }[]; observation: AgentObservation };
type Page = <T = unknown>(code: string) => Promise<T>;

async function until<T>(what: string, check: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(60);
  }
}

/** The app with its pretended parts, hidden until the assistant is asked for. Nothing here uses the mouse or keyboard. */
async function openApp(folder: string) {
  const closers: (() => unknown)[] = [];
  const close = async () => { for (const end of closers.reverse()) await Promise.resolve().then(end).catch(() => {}); };
  try {
    const asked: Asked[] = [];
    const script: (Step | 'never')[] = [];
    const checks: Check[] = [];
    let twin: { body: string; words?: string } | undefined;
    const checked: Parameters<Check>[0][] = [];
    const ai: Server = createHttpServer((request, response) => {
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Access-Control-Allow-Headers', '*');
      if (request.method === 'OPTIONS') { response.end(); return; }
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        if (!body.startsWith('{')) body = ''; // the sound of a cancelled dictation
        const { messages = [], stream } = JSON.parse(body || '{}') as { messages?: { content: string }[]; stream?: boolean };
        const system = messages[0]?.content ?? '';
        let step: Asked & Partial<Parameters<Check>[0]> | undefined;
        try { step = JSON.parse(messages.at(-1)?.content ?? '') as Asked & Partial<Parameters<Check>[0]>; } catch { /* a question, not a step */ }
        let reply: string;
        if (step?.observation) {
          asked.push(step);
          const next = script.shift();
          if (next === 'never') return; // until the app gives up on it
          reply = JSON.stringify(next ? next(step.observation) : { action: 'done', message: 'The script is over.' });
        } else if (step?.said) {
          const question = step as unknown as Parameters<Check>[0];
          // Two checks have to agree, so the same question comes twice at once and gets the same answer.
          const same = twin?.body === messages.at(-1)!.content;
          const words = same ? twin!.words : checks.shift()?.(question);
          if (!same) checked.push(question);
          twin = same ? undefined : { body: messages.at(-1)!.content, words };
          // A yes is a number that only the prompt holds.
          reply = JSON.stringify({ wanted: '', shown: '', verdict: words ? /\b\d{6}\b/.exec(system)![0] : 'not_asked', words: words ?? '' });
        } else reply = system.includes('[[YAP_TASK_OFFER]]') ? '[[YAP_TASK_OFFER]]' : system.includes('[[YAP_TASK]]') ? '[[YAP_TASK]]' : 'No task is possible.';
        if (stream) {
          response.setHeader('Content-Type', 'text/event-stream');
          response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
        } else {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ choices: [{ message: { content: reply }, finish_reason: 'stop' }] }));
        }
      });
    });
    await new Promise<void>((resolve) => ai.listen(0, '127.0.0.1', resolve));
    closers.push(() => { ai.closeAllConnections(); ai.close(); });

    const vite: ViteDevServer = await createServer({ configFile: path.resolve('vite.config.mts'), cacheDir: path.join(folder, 'vite'), logLevel: 'error', plugins: [pretend] });
    await vite.listen();
    closers.push(() => vite.close());

    await run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.electron.json']);
    const data = path.join(folder, 'data');
    mkdirSync(data);
    writeFileSync(path.join(data, 'yapyap-store.json'), JSON.stringify({
      history: [],
      settings: { onboardingDone: true, dismissedImportCard: true, floatingHud: false, interactionSounds: false, muteWhenDictating: false, launchAtLogin: false, activeSttProvider: 'custom', activeLlmProvider: 'custom',
        lastSeenVersion: (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version },
      providers: { custom: { id: 'custom', name: 'Scripted', baseUrl: `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`, apiKey: 'x', llmModel: 'fake-model', sttModel: 'fake-stt' } },
    }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const electron = createRequire(import.meta.url)('electron') as unknown as string;
    const app = spawn(electron, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${data}`, '.', '--hidden'], { env, stdio: 'ignore' });
    closers.push(() => run('taskkill', ['/PID', String(app.pid), '/T', '/F']));

    const open = async (isPage: (url: string) => boolean): Promise<Page> => {
      type Target = { type: string; url: string; webSocketDebuggerUrl: string };
      const target = await until('a page of the app', async () => {
        const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then((r) => r.json() as Promise<Target[]>).catch((): Target[] => []);
        return targets.find((t) => t.type === 'page' && isPage(t.url));
      }, 60_000);
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { socket.on('open', resolve); socket.on('error', reject); });
      closers.push(() => socket.close());
      type Answer = { id: number; result?: { result?: { value?: unknown }; exceptionDetails?: object } };
      const waiting = new Map<number, (answer: Answer) => void>();
      socket.on('message', (message) => { const answer = JSON.parse(String(message)) as Answer; waiting.get(answer.id)?.(answer); waiting.delete(answer.id); });
      let id = 0;
      return async <T>(code: string) => {
        const answer = await new Promise<Answer>((resolve) => {
          waiting.set(++id, resolve);
          socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } }));
        });
        if (answer.result?.exceptionDetails) throw new Error(JSON.stringify(answer.result.exceptionDetails).slice(0, 400));
        return answer.result?.result?.value as T;
      };
    };
    const owner = await open((url) => /:5173\/(?:#\/)?$/.test(url));
    await until('the app to be ready', () => owner('Boolean(document.querySelector(\'[aria-label="Click to start Dictate mode"]\'))'), 60_000);
    // Whatever else would open the real microphone fails instead, so that nobody in the room is ever recorded.
    await owner('window.__realMicrophone = 0; navigator.mediaDevices.getUserMedia = async () => { window.__realMicrophone++; throw new Error("No real microphone in a test"); }; 1');
    return { app, owner, open, asked, script, checks, checked, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Builds the test window's program. */
async function buildForm(folder: string): Promise<string> {
  const source = path.join(folder, 'form.cs');
  const exe = path.join(folder, 'AgentAppCheck.exe');
  writeFileSync(source, FORM);
  await run(desktopAssistantPowerShell()!, ['-NoProfile', '-NonInteractive', '-Command',
    `Add-Type -Path '${source.replaceAll("'", "''")}' -ReferencedAssemblies System.Windows.Forms, System.Drawing -OutputAssembly '${exe.replaceAll("'", "''")}' -OutputType WindowsApplication`]);
  return exe;
}

describe.skipIf(process.platform !== 'win32' || process.env.YAPYAP_DESKTOP_TESTS !== '1')('agent mode in the real app', () => {
  type User32 = {
    setCursor(x: number, y: number): boolean; mouse(flags: number, x: number, y: number, data: number, extra: number): void;
    key(code: number, scan: number, flags: number, extra: number): void; at(point: { x: number; y: number }): number | bigint; owner(window: number | bigint, id: number[]): number;
  };
  let folder = '';
  let t: Awaited<ReturnType<typeof openApp>>;
  let user32: User32;
  let form: ChildProcess;
  let panel: Page;
  let screen: Page;
  let mouseAt: ReturnType<typeof cursorPosition>;
  const lines: ((line: string) => void)[] = [];

  const tell = async (command: string) => {
    const answer = new Promise<string>((resolve) => { lines.push(resolve); });
    form.stdin!.write(`${command}\n`);
    const [front, log, text, program] = (await Promise.race([answer, sleep(5_000).then(() => { throw new Error('The test window did not answer'); })])).split('|');
    return { front: front === 'True', log, text: Buffer.from(text, 'base64').toString('utf8'), program };
  };
  /** Before any input from this test. The app checks the window in front for itself. */
  const safe = async () => { const { front, program } = await tell('state'); if (!front) throw new Error(`${program} is in front instead of the test window, so nothing was sent`); };
  const text = () => panel<string>('document.body?.innerText ?? ""');
  const shows = (words: string) => until(`the panel to show “${words}”`, async () => (await text()).includes(words));
  const say = (words: string) => t.owner(`window.__say = ${JSON.stringify(words)}; 1`);
  const startAssistant = async () => {
    expect(await t.owner('window.yapyap.desktopAssistant.start()')).toBe(true);
    panel = await t.open((url) => url.includes('/desktop-assistant'));
    await shows('Listening');
  };
  /** A real click, after making sure that the program meant is what lies under the mouse. */
  const clickOn = async (what: string, point: { x: number; y: number }, pid: number | undefined) => {
    user32.setCursor(point.x, point.y);
    await until(`${what} under the mouse`, () => { const id = [0]; user32.owner(user32.at(point), id); return id[0] === pid; }, 3_000);
    // The blocks look for the mouse every 30 ms. A hand is never faster than that.
    await sleep(120);
    user32.mouse(2, 0, 0, 0, 0);
    await sleep(40);
    user32.mouse(4, 0, 0, 0, 0);
  };
  /** Windows mostly refuses the front to a program that was started in the background, but never to a click. This one is on an empty spot. */
  const bringToFront = async () => {
    await tell('raise');
    await clickOn('the test window', { x: 660, y: 300 }, form.pid);
    await until('the test window in front', async () => (await tell('state')).front, 3_000);
  };
  const press = async (name: string) => {
    const spot = JSON.parse(await panel<string>(`(() => {
      const r = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(name)}).getBoundingClientRect();
      return JSON.stringify({ x: (screenX + r.left + r.width / 2) * devicePixelRatio, y: (screenY + r.top + r.height / 2) * devicePixelRatio });
    })()`)) as { x: number; y: number };
    await clickOn(`the panel’s “${name}”`, { x: Math.round(spot.x), y: Math.round(spot.y) }, t.app.pid);
  };
  type Box = { left: number; top: number; right: number; bottom: number };
  /** Opens the page with the blocks once there is one. It stays loaded afterwards. */
  const blocksShow = async (words: string) => {
    screen ??= await t.open((url) => url.includes('/assistant-blocks'));
    await until(`a block with “${words}”`, () => screen<boolean>(`[...document.querySelectorAll('[data-block][data-placed="true"]')].some(b => b.innerText.includes(${JSON.stringify(words)}))`));
  };
  const blocksText = () => screen<string>('document.body?.innerText ?? ""');
  /** Where parts of the blocks page are, in physical pixels. */
  const boxes = async (selector: string) => JSON.parse(await screen<string>(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})].map(e => {
    const r = e.getBoundingClientRect(), d = devicePixelRatio;
    return { left: (screenX + r.left) * d, top: (screenY + r.top) * d, right: (screenX + r.right) * d, bottom: (screenY + r.bottom) * d };
  }))`)) as Box[];
  const middle = (box: Box) => ({ x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2) });
  const pressEsc = async () => { await safe(); user32.key(0x1b, 1, 0, 0); await sleep(30); user32.key(0x1b, 1, 2, 0); };
  const idOf = (observation: AgentObservation, name: string) => observation.elements.find((e) => e.name === name)?.id ?? 'none';
  const plain = { risky: false, english: 'Next', effect: 'Go to the next page' };

  beforeAll(async () => {
    folder = mkdtempSync(path.join(tmpdir(), 'yapyap-app-check-'));
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi', { with: { 'resolution-mode': 'import' } });
    const lib = koffi.load('user32.dll');
    koffi.struct('AGENT_CHECK_POINT', { x: 'long', y: 'long' });
    lib.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t context)')(-4);
    user32 = {
      setCursor: lib.func('bool __stdcall SetCursorPos(int x, int y)'), mouse: lib.func('void __stdcall mouse_event(uint32_t f, uint32_t x, uint32_t y, uint32_t d, uintptr_t e)'),
      key: lib.func('void __stdcall keybd_event(uint8_t v, uint8_t s, uint32_t f, uintptr_t e)'), at: lib.func('intptr_t __stdcall WindowFromPoint(AGENT_CHECK_POINT p)'),
      owner: lib.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)'),
    };
    const exe = await buildForm(folder);
    t = await openApp(folder);
    form = spawn(exe, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    createInterface({ input: form.stdout! }).on('line', (line) => lines.shift()?.(line));
    mouseAt = cursorPosition();
    await bringToFront();
  }, 180_000);
  beforeEach(() => { t.script.length = 0; t.checks.length = 0; });
  afterEach(async () => { expect(await t.owner('window.__realMicrophone')).toBe(0); });
  afterAll(async () => {
    if (mouseAt) user32.setCursor(mouseAt.x, mouseAt.y);
    form?.stdin?.end();
    await t?.close();
    form?.kill();
    await sleep(500);
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }, 30_000);

  it('turns on from the card, works without cards, and asks in words before Enter sends something nobody asked for', async () => {
    const enter: Step = () => ({ action: 'keys', combo: 'enter', risky: true, english: 'Enter', effect: 'Send the message' });
    t.script.push((o) => ({ action: 'click', element: idOf(o, 'Next'), ...plain }), (o) => ({ action: 'type', element: idOf(o, 'Message Ana'), text: 'hello مرحبا' }),
      // Esc does different things in other windows, so only here.
      (o) => (o.window.process === 'AgentAppCheck' ? { action: 'keys', combo: 'esc' } : { action: 'done', message: 'Another window is in front.' }), enter, enter, () => ({ action: 'done', message: 'All **sent**.' }));
    t.checks.push(() => '', (q) => q.answer!.reply, () => 'send it');
    await tell('reset');
    await safe();
    await startAssistant();
    await say('write hello to Ana in the test window');
    await shows('Turn on');
    expect(await text()).toContain('fake-model');
    expect(t.asked).toEqual([]);
    await press('Turn on');
    await blocksShow('Shall I press Enter');
    expect(await blocksText()).toContain('hello مرحبا');
    expect(await text()).not.toContain('Do it');
    expect(await tell('state')).toMatchObject({ front: true, log: 'next;esc;', text: 'hello مرحبا' });
    // The text is edited while the question is open, so the yes was for something else.
    await tell(`text ${Buffer.from('hello everyone').toString('base64')}`);
    await say('yes, send it');
    await shows('All **sent**.');
    expect((await tell('state')).log).toBe('next;esc;enter;');
    expect(t.checked.at(-1)!.step.fields?.[0].text).toBe('hello everyone');
    expect(t.asked.at(-1)!.steps.map((s) => s.outcome.split(':')[0])).toEqual(['ok', 'ok', 'ok', 'the screen changed, look again', 'ok']);
    expect(JSON.stringify(t.asked)).not.toMatch(/stamp|bounds|hwnd|valueMark/i);
  }, 120_000);

  it('frames two things, lets clicks through beside them, and takes a click on a frame without taking the focus', async () => {
    await tell('reset');
    await safe();
    let seen: AgentObservation | undefined;
    t.script.push((o) => ({ action: 'ask_user', title: 'Two fit', question: 'Which one do you mean?', about: [idOf(seen = o, 'Next'), idOf(o, 'Later')], notes: [{ text: 'A note on the field', element: idOf(o, 'Message Ana') }] }),
      (o) => ({ action: 'done', message: 'It was that one.', notes: [{ text: 'This one', element: idOf(o, 'Later') }] }));
    await say('press the button in the test window');
    await blocksShow('Which one do you mean?');
    await blocksShow('A note on the field');
    expect(seen).toBeDefined();
    const frames = await boxes('.yy-blocks-pick');
    expect(frames).toHaveLength(2);
    // Around the real buttons, at the scaling of this display.
    for (const [i, name] of ['Next', 'Later'].entries()) {
      const real = JSON.parse((await tell(`box ${name}`)).text) as number[];
      const { left, top, right, bottom } = frames[i];
      [real[0] - left, real[1] - top, right - real[2], bottom - real[3]].forEach((gap) => { expect(gap).toBeGreaterThanOrEqual(0); expect(gap).toBeLessThan(16); });
    }
    // The window covers the whole screen, yet the program below gets the click.
    await clickOn('the test window beside the frames', { x: 660, y: 300 }, form.pid);
    await until('the click to go through', async () => (await tell('state')).log === 'form;', 3_000);
    // An X takes only its own block away.
    const [, note] = await boxes('[data-block]');
    user32.setCursor(middle(note).x, middle(note).y);
    await clickOn('the X of the note', middle((await boxes('[data-block] .yy-blocks-x'))[1]), t.app.pid);
    await until('the note to go', async () => !(await blocksText()).includes('A note on the field'), 3_000);
    expect(await blocksText()).toContain('Which one do you mean?');
    await clickOn('the frame around “Later”', middle(frames[1]), t.app.pid);
    await shows('It was that one.');
    // The button under the frame was not pressed, and the window kept the focus.
    expect(await tell('state')).toMatchObject({ front: true, log: 'form;' });
    expect(t.asked.at(-1)!.steps.at(-1)!.outcome).toContain('"Later"');
    await blocksShow('This one');
    await shows('Listening');
    await say('clear');
    await until('the screen to be clear', async () => !(await blocksText()).trim(), 10_000);
    await shows('Listening');
  }, 90_000);

  it('switches a real switch once, however often the AI wants to press it', async () => {
    await tell('reset');
    await bringToFront();
    await tell('reset');
    const before = t.asked.length;
    const press: Step = (o) => ({ action: 'click', element: idOf(o, 'Mute'), risky: false, english: 'Mute', effect: 'Mute the microphone' });
    t.script.push(press, press, press, press, press);
    await say('mute me in the test window');
    await shows('That’s done.');
    expect(await tell('state')).toMatchObject({ front: true, log: 'muted;' });
    const states = t.asked.slice(before).map(({ observation }) => observation.elements.find((e) => e.name === 'Mute')?.on);
    expect(states).toEqual([false, true, true]);
    await shows('Listening');
  }, 60_000);

  it('stops a task with Esc and keeps the session open', async () => {
    await tell('reset');
    const before = t.asked.length;
    t.script.push('never');
    await say('do something else in the test window');
    await until('the next task', () => t.asked.length > before);
    await pressEsc();
    await shows('Stopped. Nothing else was done.');
    await shows('Listening');
    expect(await tell('state')).toMatchObject({ front: true, log: '', text: '' });
  }, 60_000);

  it('gives the microphone to a dictation while a task asks something, and Esc then cancels that dictation', async () => {
    t.script.push(() => ({ action: 'ask_user', question: 'Which colour?' }));
    await say('ask me something in the test window');
    await blocksShow('Which colour?');
    await until('the question to be listened for', () => t.owner('window.__listening === true'));
    // The same start as from a shortcut, without taking the focus.
    await t.owner('window.__dictation = ""; document.querySelector(\'[aria-label="Click to start Dictate mode"]\').click(); 1');
    await until('the dictation to record', () => t.owner('window.__dictation === "recording"'));
    expect(await text()).toContain('Stopped. Nothing else was done.');
    await sleep(1_500);
    expect(await t.owner('window.__dictation')).toBe('recording');
    await pressEsc();
    await until('the dictation to be cancelled', () => t.owner('window.__dictation === "over"'));
    expect(await tell('state')).toMatchObject({ front: true, log: '' });
  }, 60_000);
});
