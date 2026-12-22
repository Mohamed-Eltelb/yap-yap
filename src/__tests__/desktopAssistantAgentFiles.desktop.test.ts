// Agent mode in a real File Explorer window, with the real mouse and keyboard. It only runs on request, with nobody using
// the computer for half a minute:
//   YAPYAP_DESKTOP_TESTS=1 npx vitest run src/__tests__/desktopAssistantAgentFiles.desktop.test.ts
// It opens one window on a folder of its own, knows it by the folder's name in its title, and acts only while that window is in front. The .cmd file in there writes a
// marker when it runs. Nothing here ever presses it.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { agentActionRisk, agentActionVerdict, type AgentAction, type AgentObservation } from '../../electron/desktopAssistantAgentActions';
import { createWindowsAgentDriver } from '../../electron/desktopAssistantAgentDriver';
import { cursorPosition, foregroundWindow, windowFrame } from '../../electron/win32';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PLAIN = { risky: false, english: 'Open', effect: 'Open the item' };
const WM_CLOSE = 0x10;

describe.skipIf(process.platform !== 'win32' || process.env.YAPYAP_DESKTOP_TESTS !== '1')('agent mode in File Explorer', () => {
  type Native = Record<'find' | 'title' | 'visible' | 'place' | 'setCursor' | 'button' | 'at' | 'root' | 'post', (...args: unknown[]) => unknown>;
  let user: Native;
  let folder = '';
  /** The folder inside is named after the scratch folder, so the title of the test's window always starts with that name. */
  const inner = () => `${path.basename(folder)}-inner`;
  let hwnd = '';
  let startedAt: { x: number; y: number } | undefined;
  const signal = new AbortController().signal;
  const driver = createWindowsAgentDriver({
    openApp: async () => false,
    // Only the test's own window is ever looked at or acted on.
    ownWindow: (window) => window !== hwnd,
    captureWindow: async () => undefined,
    patchDifference: () => 0, coverAreas: (shot) => shot,
    supportsImages: () => false,
    pauseEscape: () => {},
    cursor: cursorPosition,
  });
  const marker = () => path.join(folder, 'ran.txt');

  const explorers = () => {
    const found: number[] = [];
    for (let window = 0; (window = Number(user.find(0, window, 'CabinetWClass', null))); ) if (user.visible(window)) found.push(window);
    return found;
  };
  /** Whether this is the test's own window. Any other one belongs to the user and is neither used nor closed. */
  const ours = (window: number) => {
    const text = Buffer.alloc(1024);
    const length = Number(user.title(window, text, text.length / 2));
    return folder !== '' && text.toString('utf16le', 0, length * 2).startsWith(path.basename(folder));
  };
  const look = async (): Promise<AgentObservation> => {
    const observation = await driver.observe(signal);
    if (!observation) throw new Error('The test window is not in front, so nothing was sent');
    return observation;
  };
  const act = async (action: AgentAction, observation: AgentObservation) => {
    if (foregroundWindow() !== hwnd || observation.window.hwnd !== hwnd) throw new Error('The test window is not in front, so nothing was sent');
    // Whatever asks would need a yes, and this test never gives one.
    if (agentActionRisk(action, observation) === 'risky') throw new Error('This step asks, so it was not done');
    driver.resetMouse();
    const result = await driver.act(action, observation, signal);
    await sleep(900);
    return result;
  };
  const one = (observation: AgentObservation, kind: string, name: string) => {
    const found = observation.elements.filter((e) => e.kind === kind && e.name === name && !e.context);
    if (found.length !== 1) throw new Error(`${found.length} of ${kind} ${name}`);
    return found[0];
  };
  const click = (element: string): AgentAction => ({ action: 'click', element, ...PLAIN });

  beforeAll(async () => {
    const koffi = createRequire(import.meta.url)('koffi');
    const lib = koffi.load('user32.dll');
    koffi.struct('AgentFilesPoint', { x: 'long', y: 'long' });
    lib.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t context)')(-4);
    user = {
      find: lib.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 title)'),
      title: lib.func('int __stdcall GetWindowTextW(intptr_t window, _Out_ uint8_t *text, int size)'),
      visible: lib.func('int __stdcall IsWindowVisible(intptr_t window)'),
      place: lib.func('bool __stdcall SetWindowPos(intptr_t window, intptr_t after, int x, int y, int w, int h, uint32_t flags)'),
      setCursor: lib.func('bool __stdcall SetCursorPos(int x, int y)'),
      button: lib.func('void __stdcall mouse_event(uint32_t flags, uint32_t x, uint32_t y, uint32_t data, uintptr_t extra)'),
      at: lib.func('intptr_t __stdcall WindowFromPoint(AgentFilesPoint point)'),
      root: lib.func('intptr_t __stdcall GetAncestor(intptr_t window, uint32_t flags)'),
      post: lib.func('bool __stdcall PostMessageW(intptr_t window, uint32_t message, uintptr_t w, intptr_t l)'),
    };
    startedAt = cursorPosition();
    folder = mkdtempSync(path.join(os.tmpdir(), 'yapyap-agent-files-'));
    mkdirSync(path.join(folder, inner()));
    writeFileSync(path.join(folder, 'note.txt'), 'A note.');
    writeFileSync(path.join(folder, 'harmless.cmd'), '@echo ran> "%~dp0ran.txt"\r\n');
    const before = explorers();
    spawn('explorer.exe', [folder], { stdio: 'ignore' });
    for (let i = 0; i < 60 && !hwnd; i++) {
      await sleep(200);
      hwnd = String(explorers().find((window) => !before.includes(window) && ours(window)) ?? '');
    }
    if (!hwnd) throw new Error('File Explorer opened no window of its own');
    await sleep(1500);
  }, 30_000);

  afterAll(async () => {
    if (hwnd && ours(Number(hwnd))) user.post(Number(hwnd), WM_CLOSE, 0, 0);
    if (startedAt) user.setCursor(startedAt.x, startedAt.y);
    await sleep(1000);
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 20_000);

  beforeEach(async () => {
    if (foregroundWindow() === hwnd) return;
    // Above the others for a moment, then a click on its title, and only when nothing lies over that.
    for (const after of [-1, -2]) user.place(Number(hwnd), after, 120, 80, 1300, 800, 0x10);
    await sleep(400);
    const frame = windowFrame(hwnd)!;
    const at = { x: Math.round(frame.left + (frame.right - frame.left) * 0.6), y: frame.top + 12 };
    if (Number(user.root(user.at(at), 2)) !== Number(hwnd)) throw new Error('Something lies over the test window');
    user.setCursor(at.x, at.y);
    user.button(2, 0, 0, 0, 0);
    user.button(4, 0, 0, 0, 0);
    await sleep(500);
    if (foregroundWindow() !== hwnd) throw new Error('The test window did not come to the front, so nothing was sent');
  }, 20_000);

  it('types nothing into the address bar, not even a folder', async () => {
    const observation = await look();
    const bar = observation.elements.find((e) => e.automationId === 'TextBox' && !/search/i.test(e.name))!;
    const type: AgentAction = { action: 'type', element: bar.id, text: path.join(folder, inner()) };
    expect(agentActionRisk(type, observation)).toBe('refused');
    expect(await act(type, observation)).toMatchObject({ ok: false, kind: 'failed' });
    // The script refuses it too, should the rules take the bar for something else.
    const fooled = { ...observation, elements: observation.elements.map((e) => (e.id === bar.id ? { ...e, name: 'Note', automationId: '' } : e)) };
    expect(agentActionRisk(type, fooled)).toBe('safe');
    expect(await act(type, fooled)).toMatchObject({ ok: false, kind: 'failed', reason: expect.stringContaining('runs whatever is typed') });
    expect((await look()).elements.find((e) => e.automationId === 'TextBox' && e.name === bar.name)?.value ?? '').not.toContain(inner());
  }, 40_000);

  it('asks before the .cmd file, however it is pressed, and leaves the note free', async () => {
    let observation = await look();
    const details = observation.elements.find((e) => e.automationId === 'ViewMode_Details');
    if (details) {
      expect(await act(click(details.id), observation)).toEqual({ ok: true });
      // File Explorer may still be drawing the list in the other view.
      for (let i = 0; i < 10; i++) {
        observation = await look();
        if (observation.elements.some((e) => e.kind === 'ListItem' && e.name === 'harmless.cmd')) break;
        await sleep(300);
      }
    }
    const command = one(observation, 'ListItem', 'harmless.cmd');
    const parts = observation.elements.filter((e) => e.id === command.id || e.value === 'harmless.cmd');
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      expect(agentActionRisk(click(part.id), observation)).toBe('risky');
      const focused = { ...observation, elements: observation.elements.map(({ focused: _, ...e }) => (e.id === part.id ? { ...e, focused: true as const } : e)) };
      for (const combo of ['enter', 'space']) expect(agentActionRisk({ action: 'keys', combo, ...PLAIN }, focused)).toBe('risky');
    }
    expect(agentActionRisk(click(one(observation, 'ListItem', 'note.txt').id), observation)).toBe('safe');
    expect(existsSync(marker())).toBe(false);
  }, 40_000);

  // Enter would run the .cmd file along with the others, so it is only judged here and never sent.
  it('asks before Enter when everything is selected', async () => {
    let observation = await look();
    expect(await act(click(one(observation, 'ListItem', 'note.txt').id), observation)).toEqual({ ok: true });
    observation = await look();
    // With Windows set to open on one click, the note is open now and its window is in front.
    const enter: AgentAction = { action: 'keys', combo: 'enter', ...PLAIN };
    const focused = () => observation.elements.find((e) => e.focused);
    expect(focused()).toMatchObject({ name: 'note.txt', selection: '1 this', selectionMark: expect.any(String) });
    const note = focused()!.selectionMark;
    observation = await look();
    // The same as long as the same file is selected.
    expect(focused()!.selectionMark).toBe(note);
    expect(agentActionRisk(enter, observation)).toBe('safe');
    expect(await act({ action: 'keys', combo: 'ctrl+a', ...PLAIN }, observation)).toEqual({ ok: true });
    observation = await look();
    expect(focused()?.selection).toBe('3');
    expect(focused()!.selectionMark).not.toBe(note);
    for (const combo of ['enter', 'space']) expect(agentActionVerdict({ ...enter, combo }, observation)).toEqual({ risk: 'risky', reasons: ['program'] });
    expect(existsSync(marker())).toBe(false);
  }, 40_000);

  it('opens the folder without a card', async () => {
    let observation = await look();
    // One click selects it, or opens it when Windows is set to that.
    expect(await act(click(one(observation, 'ListItem', inner()).id), observation)).toEqual({ ok: true });
    observation = await look();
    if (!observation.window.title.startsWith(inner())) {
      const focused = observation.elements.find((e) => e.focused)!;
      expect(focused).toMatchObject({ name: inner(), selection: '1 this' });
      // With another selection judged than the one that is there, the key is not sent. If it were, it would only open the folder.
      const other = { ...observation, elements: observation.elements.map((e) => (e.focused ? { ...e, selectionMark: `5:${'0'.repeat(64)}` } : e)) };
      expect(await act({ action: 'keys', combo: 'enter', ...PLAIN }, other)).toMatchObject({ ok: false, kind: 'stale', reason: expect.stringContaining('selected') });
      expect((await look()).window.title.startsWith(inner())).toBe(false);
      expect(await act({ action: 'keys', combo: 'enter', ...PLAIN }, observation)).toEqual({ ok: true });
      observation = await look();
    }
    expect(observation.window.title.startsWith(inner())).toBe(true);
    expect(existsSync(marker())).toBe(false);
  }, 40_000);
});
