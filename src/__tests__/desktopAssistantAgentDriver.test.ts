import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWindowsAgentDriver, parseAgentObservation, type WindowsAgentDriverDeps } from '../../electron/desktopAssistantAgentDriver';
import { agentActionRisk, type AgentAction, type AgentObservation, type AgentRect, type AgentScreenshot } from '../../electron/desktopAssistantAgentActions';
import { AGENT_BOOTSTRAP, AGENT_SCRIPT, AGENT_TERMINAL_RULE } from '../../electron/desktopAssistantAgentScript';
import { GLIDE_SCRIPT } from '../../electron/desktopAssistantGlideScript';

type Raw = Record<string, unknown>;
const HWND = '4242';
const stamp = (n: number) => `42,${n}|10,20,110,50|${n.toString(16).padStart(64, '0')}`;
const raw = (n: number, more: Raw = {}): Raw => ({ stamp: stamp(n), kind: 'Button', name: `Item ${n}`, automationId: '', context: '', box: [10, 20, 110, 50], ...more });
const printed = (elements: Raw[], more: Raw = {}) =>
  JSON.stringify({ window: { hwnd: HWND, title: 'Chat', process: 'discord', dialog: false }, complete: true, password: false, elements, windows: [], ...more });
const search = raw(1, { kind: 'Edit', name: 'Search', editable: true, focused: true, value: 'cats' });
const message = raw(2, { kind: 'Edit', name: 'Message', editable: true, multiline: true });
const shot: AgentScreenshot = { pngDataUrl: 'data:image/png;base64,AA==', width: 960, height: 540, window: { left: 100, top: 50, right: 2020, bottom: 1130 } };
const signal = new AbortController().signal;

type Places = { x: number; y: number }[];
/** Twelve places that look new, next to each other from here. */
const fresh = (x: number, y: number): Places => Array.from({ length: 12 }, (_, i) => ({ x: x + (i % 4) * 8, y: y + Math.floor(i / 4) * 8 }));

function setup(output: string | ((mode: string) => string), more: Partial<WindowsAgentDriverDeps> = {}) {
  let at: { x: number; y: number } | undefined = { x: 500, y: 400 };
  const runScript = vi.fn(async (mode: string, env: Record<string, string>, _signal: AbortSignal, onReady?: () => boolean | Promise<boolean>) => {
    // Like the real script: it asks before a click on a point and before Esc, and a "no" ends it.
    if ((mode === 'click_at' || env.YAPYAP_AGENT_WAIT) && !(await onReady?.())) return 'READY\nCANCELLED';
    return typeof output === 'string' ? output : output(mode);
  });
  const deps = {
    ownWindow: () => false,
    captureWindow: vi.fn(async (): Promise<AgentScreenshot | undefined> => shot),
    coverAreas: vi.fn((picture: AgentScreenshot, _areas: readonly AgentRect[]): AgentScreenshot | undefined => picture),
    patchDifference: vi.fn((): number | undefined => 0), changeWatch: vi.fn(() => (): Places => []),
    supportsImages: () => true,
    pauseEscape: vi.fn(),
    cursor: () => at,
    foreground: () => HWND,
    shown: () => true,
    release: vi.fn(),
    ...more,
    runScript,
  };
  return { deps, runScript, driver: createWindowsAgentDriver(deps), moveMouse: (to: typeof at) => { at = to; } };
}
const seen = (elements: Raw[], more?: Raw): AgentObservation => parseAgentObservation(printed(elements, more))!;

// --- Observing ----------------------------------------------------------------------------------------------------------

it('caps the observation at 200 elements, on-screen first, keeping the focused one', () => {
  const many = Array.from({ length: 2000 }, (_, i) => raw(i + 1, { ...(i < 100 ? { offscreen: true } : {}) }));
  many[1999] = raw(2000, { offscreen: true, focused: true });
  const { elements } = seen(many);
  expect(elements).toHaveLength(200);
  expect(elements.filter((e) => e.focused).map((e) => e.name)).toEqual(['Item 2000']);
  // The first hundred are off screen, so the visible ones after them win.
  expect(elements.some((e) => e.name === 'Item 1')).toBe(false);
  expect(elements.some((e) => e.name === 'Item 101')).toBe(true);
  expect(new Set(elements.map((e) => e.id)).size).toBe(200);
});

it('reads the text of a window, but not next to a private field, and without card numbers', async () => {
  const read = (elements: Raw[], text: string) => {
    const t = setup(() => JSON.stringify({ text }));
    return t.driver.act({ action: 'read_window' }, seen(elements), signal).then((result) => ({ result, runs: t.runScript.mock.calls.map(([mode]) => mode) }));
  };
  expect(await read([search], 'Paid with 4111 1111 1111 1111\nThanks')).toMatchObject({ result: { ok: true, read: expect.not.stringContaining('4111 1111') }, runs: ['read'] });
  expect(await read([search, raw(3, { kind: 'Edit', editable: true, password: true })], 'x')).toMatchObject({ result: { ok: false }, runs: [] });
  expect(await read([search], '')).toMatchObject({ result: { ok: false } });
  const long = (await read([search], `start ${'word '.repeat(5_000)}end`)).result as { read: string };
  expect(long.read.length).toBeLessThan(6_100);
  expect(long.read).toMatch(/^start .* end$/s);
});

it('takes a closer picture only of a window without a private field', async () => {
  const look = async (secrets: unknown) => {
    const captureCloser = vi.fn(async () => 'data:image/png;base64,BB==');
    const t = setup(printed([search], { secrets }), { captureCloser });
    const now = (await t.driver.observe(signal))!;
    return { result: await t.driver.act({ action: 'look_closer', x: 480, y: 135 }, now, signal), calls: captureCloser.mock.calls };
  };
  expect(await look([])).toEqual({ result: { ok: true, closer: 'data:image/png;base64,BB==' }, calls: [[HWND, 0.5, 0.25]] });
  expect(await look([[10, 20, 110, 50]])).toMatchObject({ result: { ok: false }, calls: [] });
});

it('never reads a secret value', () => {
  const { elements } = seen([
    raw(1, { kind: 'Edit', editable: true, password: true, value: 'hunter2' }),
    raw(2, { kind: 'Edit', name: 'Card number', editable: true, value: '4111' }),
    raw(3, { kind: 'Edit', name: 'Code', automationId: 'txtCvv', editable: true, value: '123' }),
    raw(4, { kind: 'Edit', name: 'City', editable: true, value: 'Cairo' }),
  ]);
  expect(elements.map((e) => [e.secret, e.value])).toEqual([[true, undefined], [true, undefined], [true, undefined], [undefined, 'Cairo']]);
  // In the script the text is read in three places only, all for what is not a password field.
  expect(AGENT_SCRIPT.match(/Get-Text \$node/g)).toHaveLength(3);
  const typing = AGENT_SCRIPT.slice(AGENT_SCRIPT.indexOf('function Invoke-Type'), AGENT_SCRIPT.indexOf('$first = Get-JudgedFocus $wanted'));
  expect(typing).toMatch(/\$node = Find-Target\s+if \(\$node\.Password\) \{ Stop-With 'SECRET' \}[\s\S]+Get-Text \$node/);
  expect(typing.match(/\$node = /g)).toHaveLength(1);
  expect(AGENT_SCRIPT).toMatch(/if \(\$node\.Password\) \{ \$item\.password = \$true \}\s+elseif \([^\n]+\) \{\s+[^\n]+\s+\$value = Get-Text \$node/);
  expect(AGENT_SCRIPT).toMatch(/if \(!\$node -or \$node\.Password -or \(Get-Mark \(Get-Text \$node/);
  expect(AGENT_SCRIPT).not.toContain('ValuePattern]::ValueProperty');
});

it('treats a name that was too long to send as unnamed, and such a field as protected', () => {
  const { elements } = seen([
    raw(1, { name: 'Next, then', context: 'Some dialog', cut: true }),
    raw(2, { kind: 'Edit', name: 'Long', editable: true, value: 'x', cut: true }),
    raw(3, { kind: 'Edit', name: 'City', automationId: 'x', cutId: true, editable: true, value: 'x' }),
  ]);
  expect(elements[0]).toMatchObject({ name: '' });
  expect(elements[0].context).toBeUndefined();
  expect(elements.slice(1).map((e) => [e.secret, e.value])).toEqual([[true, undefined], [true, undefined]]);
});

it('drops what it cannot trust and never throws', () => {
  for (const bad of ['', 'null', '[]', '{', '{"window":1}', '{"window":{"hwnd":"1; calc","title":"","process":""},"elements":[]}', 5 as unknown as string]) {
    expect(parseAgentObservation(bad)).toBeUndefined();
  }
  const { elements, windows } = seen(
    [raw(1), raw(2, { stamp: '$(calc)' }), raw(3, { name: 7 }), raw(4, { box: [1, 2, 3] }), raw(5, { box: [0, 0, 1e300, 4] }), raw(6, { kind: 'Bad kind' }), null as unknown as Raw],
    { windows: [{ hwnd: '77', app: 'Notepad' }, { hwnd: 'x', app: 'Bad' }, { hwnd: HWND, app: 'Itself' }, { hwnd: '78' }, null] },
  );
  expect(elements.map((e) => e.name)).toEqual(['Item 1']);
  expect(windows).toEqual([{ id: 'w1', hwnd: '77', app: 'Notepad' }]);
});

it('keeps quotes, dollars, backticks and line breaks in names, and negative positions', () => {
  const name = 'a "b" \'c\' $env:PATH `n $(x)\r\nd';
  expect(seen([raw(1, { name, box: [-1900, -40, -1800, 10] })]).elements[0]).toMatchObject({ name, bounds: { left: -1900, top: -40, right: -1800, bottom: 10 } });
});

it("refuses Yap Yap's own windows", async () => {
  // Nothing is read in it. The other windows are listed, so that the task can go to one of them.
  const own = setup(JSON.stringify({ windows: [{ hwnd: '8', app: 'Notepad' }, { hwnd: HWND, app: 'Yap Yap' }], elements: [search] }), { ownWindow: (hwnd) => hwnd === HWND });
  expect(await own.driver.observe(signal)).toEqual({ own: true, window: { hwnd: HWND, title: '', process: '' }, elements: [], windows: [{ id: 'w1', hwnd: '8', app: 'Notepad' }] });
  expect(own.runScript.mock.calls.map(([mode]) => mode)).toEqual(['windows']);
  expect(own.deps.captureWindow).not.toHaveBeenCalled();
  expect(await setup('', { ownWindow: () => true }).driver.observe(signal)).toMatchObject({ own: true, elements: [], windows: [] });
  // Nor does it offer them to switch to.
  const other = setup(printed([search], { windows: [{ hwnd: '7', app: 'Yap Yap' }, { hwnd: '8', app: 'Notepad' }] }), { ownWindow: (hwnd) => hwnd === '7' });
  expect((await other.driver.observe(signal))!.windows.map((w) => w.app)).toEqual(['Notepad']);
});

it('observes nothing when the script answers for another window, prints nothing or fails, and returns a new object each time', async () => {
  expect(await setup(printed([search]), { foreground: () => '9' }).driver.observe(signal)).toBeUndefined();
  expect(await setup('').driver.observe(signal)).toBeUndefined();
  expect(await setup(() => { throw new Error('gone'); }).driver.observe(signal)).toBeUndefined();
  const { driver } = setup(printed([search]));
  const first = await driver.observe(signal);
  expect(await driver.observe(signal)).not.toBe(first);
});

it('takes a picture with every look, and paints over what is secret', async () => {
  const look = async (elements: Raw[], more: Partial<WindowsAgentDriverDeps> = {}, output: Raw = {}) => {
    const { driver, deps } = setup(printed(elements, output), more);
    return { picture: (await driver.observe(signal))!.screenshot, covered: vi.mocked(deps.coverAreas).mock?.calls.map(([, areas]) => areas), deps };
  };
  const many = Array.from({ length: 20 }, (_, i) => raw(i + 1));
  expect(await look(many)).toMatchObject({ picture: shot, covered: [] });
  // A window is hardly ever read completely. That is no reason to be blind.
  expect((await look(many, {}, { complete: false })).picture).toEqual(shot);
  const off = await look(many, { supportsImages: () => false });
  expect(off.picture).toBeUndefined();
  expect(off.deps.captureWindow).not.toHaveBeenCalled();

  const field = { left: 10, top: 20, right: 110, bottom: 50 };
  const elsewhere = { left: 1, top: 2, right: 3, bottom: 4 };
  expect((await look([raw(1), raw(2, { kind: 'Edit', name: 'CVV' })])).covered).toEqual([[field]]);
  expect((await look([raw(1)], {}, { password: true, secrets: [[1, 2, 3, 4], [5, 5, 5, 5]] })).covered).toEqual([[elsewhere]]);
  // There is one and nobody knows where, or painting did not work.
  expect((await look([raw(1)], {}, { password: true })).picture).toBeUndefined();
  expect((await look([raw(1)], {}, { password: undefined })).picture).toBeUndefined();
  expect((await look([raw(1), raw(2, { password: true })], { coverAreas: () => undefined })).picture).toBeUndefined();
  // Another window came forward while it was captured.
  const fronts = [HWND, '9'];
  expect((await look([raw(1)], { foreground: () => fronts.shift()! })).picture).toBeUndefined();
});

// --- Acting --------------------------------------------------------------------------------------------------------------

it('maps screenshot coordinates to physical pixels', async () => {
  const at = async (x: number, y: number, window = shot.window) => {
    const screenshot = { ...shot, window };
    const { driver, runScript } = setup('OK 1060,590', { captureWindow: async () => screenshot });
    expect(await driver.act({ action: 'click_at', x, y }, { ...seen([search]), screenshot }, signal)).toEqual({ ok: true });
    return runScript.mock.calls[0];
  };
  const [mode, env] = await at(480, 270);
  expect(mode).toBe('click_at');
  expect(env).toMatchObject({ YAPYAP_AGENT_POINT: '1060,590', YAPYAP_AGENT_FRAME: '100,50,2020,1130', YAPYAP_AGENT_WINDOW: HWND });
  // A display to the left of and above the main one.
  expect((await at(480, 270, { left: -1920, top: -1080, right: 0, bottom: 0 }))[1].YAPYAP_AGENT_POINT).toBe('-960,-540');
  // The last pixel stays inside the window.
  expect((await at(959.9, 539.9))[1].YAPYAP_AGENT_POINT).toBe('2019,1129');
});

it('points at a control or a place, and lets the mouse rest there until the next step', async () => {
  vi.useFakeTimers();
  try {
    const letThrough = vi.fn();
    const { driver, runScript } = setup('OK 1060,590', { letThrough });
    const o = { ...seen([search]), screenshot: shot };
    expect(await driver.act({ action: 'hover', x: 480, y: 270 }, o, signal)).toEqual({ ok: true });
    expect(runScript.mock.calls[0][0]).toBe('hover');
    expect(runScript.mock.calls[0][1]).toMatchObject({ YAPYAP_AGENT_POINT: '1060,590', YAPYAP_AGENT_FRAME: '100,50,2020,1130' });
    expect(runScript.mock.calls[0][1]).not.toHaveProperty('YAPYAP_AGENT_SIDEWAYS');
    expect(letThrough.mock.calls).toEqual([[true]]);
    await driver.act({ action: 'click', element: o.elements[0].id }, o, signal);
    expect(runScript.mock.calls[1][1]).toMatchObject({ YAPYAP_AGENT_SIDEWAYS: '1' });
    expect(letThrough).toHaveBeenLastCalledWith(false);
    await driver.act({ action: 'click', element: o.elements[0].id }, o, signal);
    expect(runScript.mock.calls[2][1]).not.toHaveProperty('YAPYAP_AGENT_SIDEWAYS');
    // Nothing follows: the panel can be clicked again after a while.
    await driver.act({ action: 'hover', element: o.elements[0].id }, o, signal);
    expect(letThrough).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(10_000);
    expect(letThrough).toHaveBeenLastCalledWith(false);
  } finally { vi.useRealTimers(); }
});

it('notices a point where the picture shows nothing', () => {
  const nothing = (action: object, isBlank = () => true) => setup('OK', { isBlank }).driver.nothingAt!({ x: 480, y: 270, ...action } as never, { ...seen([]), screenshot: shot });
  expect(nothing({ action: 'click_at', english: 'High', effect: 'Set the effort to High' })).toBe(true);
  expect(nothing({ action: 'hover', english: 'Model row' })).toBe(true);
  expect(nothing({ action: 'click_at', english: 'High' }, () => false)).toBe(false);
  // What is empty can be meant.
  for (const english of ['Canvas', 'Empty square on the board', 'Blank area outside the menu']) expect(nothing({ action: 'click_at', english })).toBe(false);
  expect(nothing({ action: 'click', element: 'e1' })).toBe(false);
});

it('refuses a stale screenshot', async () => {
  const cases: Partial<WindowsAgentDriverDeps>[] = [
    { patchDifference: () => 8.1 },
    { patchDifference: () => undefined },
    { patchDifference: () => NaN },
    { captureWindow: async () => undefined },
    { captureWindow: async () => { throw new Error('gone'); } },
    { captureWindow: async () => ({ ...shot, window: { ...shot.window, left: 101 } }) },
  ];
  for (const more of cases) {
    const { driver, runScript } = setup('OK', more);
    expect(await driver.act({ action: 'click_at', x: 480, y: 270 }, { ...seen([search]), screenshot: shot }, signal)).toMatchObject({ ok: false, kind: 'stale' });
    // The script was already waiting, was told no, and the answer says why.
    expect(await runScript.mock.results[0].value).toBe('READY\nCANCELLED');
  }
});

it('compares the picture while the script is waiting, not before', async () => {
  const order: string[] = [];
  const { driver, runScript } = setup('OK', {
    captureWindow: async () => { order.push('capture'); return shot; },
    patchDifference: () => { order.push('compare'); return 0; },
  });
  runScript.mockImplementation(async (_mode, _env, _signal, onReady) => {
    order.push('script started');
    order.push(`go: ${await onReady?.()}`);
    return 'READY\nDOWN\nUP\nOK 1060,590';
  });
  expect(await driver.act({ action: 'click_at', x: 480, y: 270 }, { ...seen([search]), screenshot: shot }, signal)).toEqual({ ok: true });
  expect(order).toEqual(['script started', 'capture', 'compare', 'go: true']);
});

it('maps script results', async () => {
  const click = (output: string) => setup(output).driver.act({ action: 'click', element: 'e1' }, seen([raw(1)]), signal);
  expect(await click('OK 60,35')).toEqual({ ok: true });
  expect(await click('STALE 60,35')).toMatchObject({ ok: false, kind: 'stale' });
  expect(await click('WINDOW')).toMatchObject({ ok: false, kind: 'window' });
  expect(await click('MOVED')).toMatchObject({ ok: false, kind: 'moved' });
  expect(await click('BLOCKED')).toMatchObject({ ok: false, kind: 'failed', reason: expect.stringContaining('terminal') });
  expect(await click('ADMIN')).toMatchObject({ ok: false, kind: 'failed', reason: expect.stringContaining('administrator') });
  for (const odd of ['', 'ok', 'OK then', 'constructor', 'OK 1,2,3', 'Exception: OK']) expect(await click(odd)).toMatchObject({ ok: false, kind: 'failed' });
  expect(await click('FRAME')).toMatchObject({ ok: false, kind: 'failed', reason: expect.stringContaining('Click') });
  // Every word the script can end with is known here, so none of them turns into "may or may not have worked".
  for (const [, word] of AGENT_SCRIPT.matchAll(/(?:Stop-With|return) '([A-Z]{2,})'/g)) {
    expect((await click(word) as { reason?: string }).reason ?? '', word).not.toContain('may or may not');
  }
});

it('says so when part of the text was already typed', async () => {
  const type = (output: string) => setup(output).driver.act({ action: 'type', text: 'hello' }, seen([search]), signal);
  expect(await type('TYPED\r\nSTALE')).toMatchObject({ ok: false, kind: 'stale', reason: expect.stringContaining('part of the text was already typed') });
  expect(await type('TYPED')).toMatchObject({ ok: false, kind: 'failed', reason: expect.stringContaining('part of the text was already typed') });
  expect(await type('TYPED\r\nOK')).toEqual({ ok: true });
  expect(await type('TYPED\r\nWINDOW')).toMatchObject({ kind: 'window', already: 'typed' });
  expect(await type('WINDOW')).not.toHaveProperty('already');
  expect((await type('STALE') as { reason: string }).reason).not.toContain('already typed');
  // It cannot say both.
  for (const word of ['STALE', 'WINDOW', 'MOVED', 'HELD', 'LOST', 'ERROR', 'CANCELLED', '']) {
    expect((await type(`TYPED\n${word}`) as { reason: string }).reason.toLowerCase(), word).not.toContain('nothing');
  }
  expect((await type('STALE') as { reason: string }).reason).toContain('othing was sent');
});

it('keeps the terminal rule in step with the native one', () => {
  const source = readFileSync('native/windows/selection.cpp', 'utf8');
  const start = source.indexOf('bool LooksLikeTerminalElement(');
  const rule = source.slice(start, source.indexOf('\n}', start));
  const words = (variable: string) => [...rule.matchAll(new RegExp(`ContainsInsensitive\\(${variable}, L"([^"]+)"\\)`, 'g'))].map((m) => m[1]);
  expect(AGENT_TERMINAL_RULE.nameWords).toEqual(words('sName'));
  expect(AGENT_TERMINAL_RULE.idWords).toEqual(words('sId'));
  expect(AGENT_TERMINAL_RULE.idWords).toEqual(words('sCls'));
  expect([...rule.matchAll(/Without\((?:autoId|cls), L"([^"]+)"\)/g)].map((m) => m[1])).toEqual([AGENT_TERMINAL_RULE.notIds, AGENT_TERMINAL_RULE.notIds]);
  expect(AGENT_TERMINAL_RULE.depth).toBe(Number(/depth < (\d+)/.exec(rule)![1]));
  // And the script uses exactly these.
  expect(AGENT_SCRIPT).toContain("$terminalNames = @('terminal', 'xterm')");
  expect(AGENT_SCRIPT).toContain("$terminalIds = @('terminal', 'xterm', 'console')");
  expect(AGENT_SCRIPT).toContain('for ($depth = 0; $node -and $depth -lt 5; $depth++)');
});

it('sends the target and focus stamps with type and keys', async () => {
  const { driver, runScript } = setup('OK');
  await driver.act({ action: 'keys', combo: 'ctrl+shift+enter' }, seen([search]), signal);
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_FOCUS: stamp(1), YAPYAP_AGENT_KEYS: '17,16,13', YAPYAP_AGENT_CURSOR: '500,400' });
  await driver.act({ action: 'keys', combo: 'enter' }, seen([message]), signal);
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_FOCUS: 'none', YAPYAP_AGENT_KEYS: '13' });
  await driver.act({ action: 'type', element: 'e2', text: 'hi' }, seen([search, message]), signal);
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_TARGET: stamp(2), YAPYAP_AGENT_FOCUS: stamp(1) });
  await driver.act({ action: 'type', text: 'hi' }, seen([search, message]), signal);
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_TARGET: '', YAPYAP_AGENT_FOCUS: stamp(1) });
  // Without any focus there is no telling where the text would go.
  runScript.mockClear();
  expect(await driver.act({ action: 'type', text: 'hi' }, seen([message]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  expect(runScript).not.toHaveBeenCalled();
});

it('renames a file in Explorer through its own field', async () => {
  const cell = { ...search, kind: 'Edit', name: 'Name', automationId: 'System.ItemNameDisplay', editable: true as const, value: 'Hard.txt', mark: '8:' + 'a'.repeat(64) };
  for (const [process, renames] of [['explorer', '1'], ['notepad', undefined]] as const) {
    const { driver, runScript } = setup('TYPED\nOK');
    const o = seen([cell]);
    o.window = { ...o.window, process };
    expect(await driver.act({ action: 'type', element: o.elements[0].id, text: 'Notes', replace: true }, o, signal)).toEqual({ ok: true });
    expect(runScript.mock.lastCall![1].YAPYAP_AGENT_RENAME).toBe(renames);
  }
});

it('replaces only the text that was seen, and says what is left when it goes wrong', async () => {
  const mark = '5:' + 'a'.repeat(64);
  const field = { ...search, editable: true as const, value: 'hello', mark };
  const act = async (output: string, element: Raw = field) => {
    const { driver, runScript } = setup(output);
    const result = await driver.act({ action: 'type', text: 'hi', replace: true }, seen([element]), signal);
    return { result, env: runScript.mock.lastCall![1] };
  };
  expect(await act('TYPED\nOK')).toEqual({ result: { ok: true }, env: expect.objectContaining({ YAPYAP_AGENT_REPLACE: mark }) });
  expect((await act('TYPED\nKEPT')).result).toMatchObject({ ok: false, kind: 'failed', already: 'typed-all', reason: expect.stringMatching(/^The old text is still in the field/) });
  expect((await act('TYPED\nWINDOW')).result).toMatchObject({ kind: 'window', already: 'typed', reason: expect.stringContaining('the old text is gone') });
  expect((await act('UNSELECTED')).result).toMatchObject({ kind: 'failed', reason: expect.stringContaining('nothing was typed') });
  // An unreadable field: the model has to look before it sends.
  const { value: _, mark: __, ...unread } = field;
  const unknown = await act('TYPED\nOK', unread);
  expect(unknown.env.YAPYAP_AGENT_REPLACE).toBe('none');
  expect(unknown.result).toMatchObject({ ok: true, note: expect.stringContaining('could not be read') });
  const { driver, runScript } = setup('OK');
  await driver.act({ action: 'type', text: 'hi' }, seen([field]), signal);
  expect(runScript.mock.lastCall![1]).not.toHaveProperty('YAPYAP_AGENT_REPLACE');
});

it('types text exactly', async () => {
  const { driver, runScript } = setup('OK');
  await driver.act({ action: 'type', text: 'مرحبا 👋' }, seen([search]), signal);
  const sent = runScript.mock.lastCall![1].YAPYAP_AGENT_TEXT;
  expect(sent).toBe(Buffer.from('مرحبا 👋', 'utf8').toString('base64'));
  expect(Buffer.from(sent, 'base64').toString('utf8')).toBe('مرحبا 👋');
  // A line break is Shift+Enter; the script never presses Enter alone while typing.
  const typing = AGENT_SCRIPT.slice(AGENT_SCRIPT.indexOf('function Invoke-Type'), AGENT_SCRIPT.indexOf('function Invoke-Submit'));
  expect(typing.match(/Combo\([^)]*\)/g)).toEqual(['Combo(@(0x11, 0x23)', 'Combo(@(0x10, 0x0D)', 'Combo(@(0x09)']);
  // It says that it typed before it does, so being stopped in between cannot hide it.
  expect(typing.indexOf("WriteLine('TYPED')")).toBeGreaterThan(0);
  expect(typing.indexOf("WriteLine('TYPED')")).toBeLessThan(typing.search(/::Text\(/));
  // The longest text still fits in an environment variable; more than that is refused before anything starts.
  await driver.act({ action: 'type', text: 'م'.repeat(4000) }, seen([search]), signal);
  expect(runScript.mock.lastCall![1].YAPYAP_AGENT_TEXT.length).toBeLessThan(32_767);
  runScript.mockClear();
  expect(await driver.act({ action: 'type', text: 'م'.repeat(20_000) }, seen([search]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  expect(runScript).not.toHaveBeenCalled();
});

it('never types into protected fields or terminals, whatever the loop decided', async () => {
  const { driver, runScript } = setup('OK');
  const pin = raw(1, { kind: 'Edit', name: 'PIN', editable: true, focused: true });
  const shell = raw(1, { kind: 'Edit', name: 'Input', editable: true, focused: true, terminal: true });
  expect(await driver.act({ action: 'type', text: '1234' }, seen([pin]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  expect(await driver.act({ action: 'keys', combo: 'a' }, seen([shell]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  expect(runScript).not.toHaveBeenCalled();
});

it('refuses keys and text where only the frame of the app has the focus', async () => {
  const { driver, runScript } = setup('OK');
  const press = (observation: AgentObservation) => driver.act({ action: 'keys', combo: 'up' }, observation, signal);
  const type = (observation: AgentObservation) => driver.act({ action: 'type', text: 'ls' }, observation, signal);
  const page = raw(1, { kind: 'Document', name: 'README.md - my-app', automationId: 'RootWebArea', focused: true });
  const inside = (process: string, elements: Raw[]) => seen(elements, { window: { hwnd: HWND, title: 'README.md - my-app', process, dialog: false } });
  const refused = [
    inside('discord', [raw(1, { kind: 'Pane', focused: true, frame: true })]),
    inside('eclipse', [raw(1, { kind: 'Window', name: 'my-app - README.md', focused: true, frame: true })]),
    // Without the script's mark, the driver judges code editors by itself.
    inside('Code', [page]),
    inside('Cursor.exe', [page]),
    inside('Code', [raw(1)]),
    inside('eclipse', []),
  ];
  for (const observation of refused) {
    expect(await press(observation)).toMatchObject({ ok: false, kind: 'failed', reason: expect.stringContaining('Click') });
    expect(await type(observation)).toMatchObject({ ok: false, kind: 'failed' });
  }
  expect(runScript).not.toHaveBeenCalled();
  const allowed = [
    inside('Code', [raw(1, { kind: 'Edit', name: 'Editor content', editable: true, focused: true })]),
    inside('devenv', [raw(1, { kind: 'Document', name: 'a.cs', automationId: 'WpfTextView', focused: true })]),
    inside('chrome', [page]),
    inside('chrome', [raw(1)]),
  ];
  for (const observation of allowed) expect(await press(observation)).toEqual({ ok: true });
  // A named field in an editor can be typed into, wherever the focus is now.
  const field = inside('Code', [page, raw(2, { kind: 'Edit', name: 'Editor content', editable: true })]);
  expect(await driver.act({ action: 'type', element: 'e2', text: 'let a' }, field, signal)).toEqual({ ok: true });
});

it('never types or presses keys in a JetBrains IDE, but still clicks there', async () => {
  const { driver, runScript } = setup('OK');
  const names = ['idea', 'pycharm', 'webstorm', 'phpstorm', 'rider', 'clion', 'goland', 'rubymine', 'datagrip', 'rustrover', 'androidstudio', 'studio', 'fleet'];
  const reason = expect.stringContaining('its editor from its terminal');
  for (const process of [...names, ...names.map((name) => `${name}64`), 'Idea64.exe']) {
    const ide = seen([raw(1, { kind: 'Edit', name: 'Editor', editable: true, focused: true }), raw(2)], { window: { hwnd: HWND, title: 'my-app', process, dialog: false } });
    for (const action of [{ action: 'type', text: 'ls' }, { action: 'type', element: 'e1', text: 'ls' }, { action: 'keys', combo: 'up' }, { action: 'keys', combo: 'esc' }] as const) {
      expect(await driver.act(action, ide, signal), process).toMatchObject({ ok: false, kind: 'failed', reason });
    }
    expect(runScript).not.toHaveBeenCalled();
    expect(await driver.act({ action: 'click', element: 'e2' }, ide, signal), process).toEqual({ ok: true });
    runScript.mockClear();
  }
  // The script says the same when only it noticed.
  expect(await setup('IDE').driver.act({ action: 'keys', combo: 'up' }, seen([search]), signal)).toMatchObject({ ok: false, kind: 'failed', reason });
});

it("lets a browser's page have the keys that are safe there", async () => {
  const { driver, runScript } = setup('OK');
  const page = seen([raw(1, { kind: 'Document', name: 'News', automationId: 'RootWebArea', focused: true })], { window: { hwnd: HWND, title: 'News', process: 'chrome', dialog: false } });
  for (const combo of ['ctrl+w', 'ctrl+t', 'ctrl+l', 'alt+left', 'alt+right', 'ctrl+tab', 'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'esc', 'tab']) {
    expect(agentActionRisk({ action: 'keys', combo }, page), combo).toBe('safe');
    expect(await driver.act({ action: 'keys', combo }, page, signal), combo).toEqual({ ok: true });
  }
  expect(runScript).toHaveBeenCalledTimes(14);
});

it('pauses the Escape hotkey only from the moment the script is ready until it has pressed esc', async () => {
  const order: string[] = [];
  const pauseEscape = vi.fn((paused: boolean) => { order.push(`pause ${paused}`); });
  const working = setup('OK', { pauseEscape });
  working.runScript.mockImplementation(async (_mode, env, _signal, onReady) => {
    order.push(`started, waits: ${env.YAPYAP_AGENT_WAIT === '1'}`);
    order.push(`go: ${await onReady?.()}`);
    return 'READY\nOK';
  });
  await working.driver.act({ action: 'keys', combo: 'esc' }, seen([search]), signal);
  expect(order).toEqual(['started, waits: true', 'pause true', 'go: true', 'pause false']);
  pauseEscape.mockClear();
  await setup('OK', { pauseEscape }).driver.act({ action: 'keys', combo: 'tab' }, seen([search]), signal);
  // A script that never gets ready never switches it off.
  const early = setup('OK', { pauseEscape });
  early.runScript.mockResolvedValue('STALE');
  await early.driver.act({ action: 'keys', combo: 'esc' }, seen([search]), signal);
  expect(pauseEscape).not.toHaveBeenCalled();
  const broken = setup(() => { throw new Error('gone'); }, { pauseEscape });
  expect(await broken.driver.act({ action: 'keys', combo: 'esc' }, seen([search]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  expect(pauseEscape.mock.calls).toEqual([[true], [false]]);
});

it('userMovedMouse compares physical positions', async () => {
  const { driver, moveMouse } = setup('OK -60,35');
  driver.resetMouse();
  expect(driver.userMovedMouse()).toBe(false);
  moveMouse({ x: 503, y: 397 });
  expect(driver.userMovedMouse()).toBe(false);
  moveMouse({ x: 504, y: 400 });
  expect(driver.userMovedMouse()).toBe(true);
  driver.resetMouse();
  expect(driver.userMovedMouse()).toBe(false);
  // After a click the script says where it left the mouse, so a move right after the click is still noticed.
  await driver.act({ action: 'click', element: 'e1' }, seen([raw(1)]), signal);
  expect(driver.userMovedMouse()).toBe(true);
  moveMouse({ x: -60, y: 35 });
  expect(driver.userMovedMouse()).toBe(false);
  // Not knowing counts as moved.
  moveMouse(undefined);
  expect(driver.userMovedMouse()).toBe(true);
});

it('does not act without knowing where the mouse is, and tells the script where it should be', async () => {
  const { driver, runScript, moveMouse } = setup('OK');
  await driver.act({ action: 'scroll', direction: 'down' }, seen([search]), signal);
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_CURSOR: '500,400', YAPYAP_AGENT_TARGET: '', YAPYAP_AGENT_DIRECTION: 'down' });
  runScript.mockClear();
  moveMouse(undefined);
  driver.resetMouse();
  expect(await driver.act({ action: 'click', element: 'e1' }, seen([raw(1)]), signal)).toMatchObject({ ok: false, kind: 'moved' });
  expect(runScript).not.toHaveBeenCalled();
});

it('knows whether a click that did not finish happened', async () => {
  const click = (output: string) => setup(output).driver.act({ action: 'click', element: 'e1' }, seen([raw(1)]), signal);
  for (const [output, already] of [['DOWN\nUP', 'clicked'], ['DOWN', 'maybe-clicked'], ['PRESSED', 'maybe-clicked'], ['PRESSED\nERROR 1,2', 'maybe-clicked']]) {
    expect(await click(output), output).toMatchObject({ ok: false, already });
  }
  for (const output of ['', 'STALE', 'CANCELLED 1,2']) expect(await click(output), output).not.toHaveProperty('already');
  expect(await click('PRESSED\nOK 1,2')).toEqual({ ok: true });
});

it('knows that a key may have been pressed when it was stopped right before saying so', async () => {
  const press = (output: string) => setup(output).driver.act({ action: 'keys', combo: 'enter' }, seen([search]), signal);
  for (const output of ['PRESSED', 'PRESSED\nERROR', 'PRESSED\nLOST']) expect(await press(output), output).toMatchObject({ ok: false, already: 'maybe-pressed' });
  // The last checks come after that mark, and they end the step before the key.
  for (const output of ['', 'STALE', 'PRESSED\nHELD', 'PRESSED\nWINDOW', 'PRESSED\nMOVED', 'PRESSED\nCANCELLED']) expect(await press(output), output).not.toHaveProperty('already');
  expect(await press('PRESSED\nOK')).toEqual({ ok: true });
});

it('takes the address bar of Firefox for a field, although it says it is a list to choose from', () => {
  const bar = raw(1, { kind: 'ComboBox', name: 'Search with Google or enter address', automationId: 'urlbar-input', focused: true, ownUi: true, value: 'example.com/delete?id=4' });
  const firefox = { window: { hwnd: HWND, title: 'New Tab', process: 'firefox', dialog: false } };
  expect(seen([bar], firefox).elements[0]).toMatchObject({ editable: true });
  expect(agentActionRisk({ action: 'keys', combo: 'enter', risky: false, english: 'Address', effect: 'Open the page' }, seen([bar], firefox))).toBe('risky');
  // Any page can use that id, and other lists to choose from stay what they are.
  expect(seen([{ ...bar, ownUi: undefined }], firefox).elements[0]).not.toHaveProperty('editable');
  expect(seen([{ ...bar, automationId: 'size' }], firefox).elements[0]).not.toHaveProperty('editable');
});

it('lets go of the mouse button only when the script pressed it and did not say it let go', async () => {
  const run = async (output: string, action: Parameters<ReturnType<typeof setup>['driver']['act']>[0] = { action: 'click', element: 'e1' }) => {
    const { driver, deps } = setup(output);
    await driver.act(action, seen([search]), signal);
    return vi.mocked(deps.release!).mock.calls;
  };
  expect(await run('DOWN')).toEqual([['left']]);
  expect(await run('DOWN right')).toEqual([['right']]);
  // Stopped before it pressed anything: a button that is down now is the user's own.
  expect(await run('')).toEqual([]);
  expect(await run('STALE')).toEqual([]);
  expect(await run('DOWN\nUP')).toEqual([]);
  expect(await run('DOWN\nUP\nOK 60,35')).toEqual([]);
  // Keys go down and up in one call, so there is never one to let go of.
  expect(await run('', { action: 'keys', combo: 'ctrl+a' })).toEqual([]);
  expect(await run('TYPED', { action: 'type', text: 'a' })).toEqual([]);
});

it('warms up with a mode that gets no window, and a failure there does not matter', async () => {
  const { driver, runScript } = setup('');
  await driver.warmUp!();
  expect(runScript).toHaveBeenCalledExactlyOnceWith('warm', {}, expect.any(AbortSignal));
  await setup(() => { throw new Error('gone'); }).driver.warmUp!();
});

it('does nothing in Yap Yap’s own window but open or switch to another app', async () => {
  const own: AgentObservation = { own: true, window: { hwnd: HWND, title: '', process: '' }, elements: [], windows: [{ id: 'w1', hwnd: '8', app: 'Notepad' }] };
  const { driver, runScript } = setup('OK');
  for (const action of [{ action: 'keys', combo: 'tab' }, { action: 'type', text: 'x' }, { action: 'scroll', direction: 'down' }, { action: 'click_at', x: 1, y: 1 }] as const) {
    expect(await driver.act(action, own, signal), action.action).toMatchObject({ ok: false, kind: 'failed' });
  }
  expect(runScript).not.toHaveBeenCalled();
  expect(await driver.act({ action: 'switch_to', window: 'w1' }, own, signal)).toEqual({ ok: true });
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_WINDOW: HWND, YAPYAP_AGENT_TO: '8' });
});

describe('after opening an app', () => {
  afterEach(() => { vi.useRealTimers(); });
  const open = (more: Partial<WindowsAgentDriverDeps> = {}, name = 'Paint', title = 'Chat', process = 'discord', output = 'OK') => {
    vi.useFakeTimers();
    let front = HWND;
    const { driver } = setup(output, { foreground: () => front, ownWindow: (hwnd) => hwnd === '5', ...more });
    const stop = new AbortController();
    let result: unknown;
    void driver.act({ action: 'open_app', name }, seen([search], { window: { hwnd: HWND, title, process, dialog: false } }), stop.signal).then((r) => { result = r; });
    return { stop, setFront: (hwnd: string) => { front = hwnd; }, after: async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return result; } };
  };

  it('waits for its window and goes on as soon as it is there', async () => {
    const t = open();
    expect(await t.after(6_000)).toBeUndefined();
    // Not a window yet, and Yap Yap itself.
    for (const other of ['0', '', '5']) { t.setFront(other); expect(await t.after(500)).toBeUndefined(); }
    t.setFront('77');
    expect(await t.after(150)).toEqual({ ok: true });
  });

  it('does not take a window that nobody can see yet for the app', async () => {
    const shown = new Set<string>();
    const t = open({ shown: (hwnd) => shown.has(hwnd) });
    t.setFront('77'); // for some milliseconds, while the app builds its window
    expect(await t.after(300)).toBeUndefined();
    t.setFront(HWND);
    expect(await t.after(4_000)).toBeUndefined();
    t.setFront('77'); shown.add('77');
    expect(await t.after(150)).toEqual({ ok: true });
  });

  it('gives up after ten seconds and says so', async () => {
    const t = open();
    expect(await t.after(9_800)).toBeUndefined();
    expect(await t.after(400)).toEqual({ ok: true, note: 'Its window has not come to the front yet.' });
  });

  it('opens nothing when the app is in front already', async () => {
    for (const [name, title, process] of [['Discord', 'General', 'Discord.exe'], ['Google Chrome', 'News - Google Chrome', 'chrome'], ['Visual Studio Code', 'a.ts - Visual Studio Code', 'Code']]) {
      const t = open({}, name, title, process);
      expect(await t.after(0), name).toEqual({ ok: true, note: 'It is in front already.' });
    }
  });

  it('ends at once when the task is stopped, and waits for nothing that did not open', async () => {
    const t = open();
    await t.after(1_000);
    t.stop.abort();
    expect(await t.after(0)).toMatchObject({ ok: false, reason: 'Stopped.', already: 'opened' });
    expect(await open({}, 'Paint', 'Chat', 'discord', 'NOTFOUND').after(0)).toMatchObject({ ok: false, kind: 'failed' });
  });
});

it('draws strokes where the picture shows them, and lets go of a button that was left down', async () => {
  const t = setup('READY\nDOWN\nUP\nOK 1060,590');
  const observation = { ...seen([search]), screenshot: shot };
  const draw: Parameters<typeof t.driver.act>[0] = { action: 'draw', strokes: [[[0, 0], [480, 270]], [[480, 270]]] };
  expect(await t.driver.act(draw, observation, signal)).toEqual({ ok: true });
  expect(t.runScript.mock.lastCall!.slice(0, 2)).toEqual(['draw', expect.objectContaining({ YAPYAP_AGENT_STROKES: '100,50,1060,590;1060,590', YAPYAP_AGENT_FRAME: '100,50,2020,1130' })]);
  const cut = setup('READY\nDOWN\nUP\nDOWN');
  expect(await cut.driver.act(draw, observation, signal)).toMatchObject({ ok: false, already: 'maybe-clicked' });
  expect(cut.deps.release).toHaveBeenCalledWith('left');
});

it('gets its own windows out of the way of the mouse only while it uses it', async () => {
  const order: string[] = [];
  const { driver } = setup(() => { order.push('acts'); return 'OK'; }, { letThrough: (on) => { order.push(`through ${on}`); } });
  await driver.act({ action: 'draw', strokes: [[[0, 0], [480, 270]]] }, { ...seen([search]), screenshot: shot }, signal);
  await driver.act({ action: 'keys', combo: 'tab' }, seen([search]), signal);
  expect(order).toEqual(['through true', 'acts', 'through false', 'acts']);
  const broken = setup(() => { throw new Error('gone'); }, { letThrough: (on) => { order.push(`through ${on}`); } });
  await broken.driver.act({ action: 'click_at', x: 5, y: 5, english: 'Go', effect: 'Go on', risky: false }, { ...seen([search]), screenshot: shot }, signal);
  expect(order.at(-1)).toBe('through false');
});

it('looks at a window that has just come up only once that window has drawn itself', async () => {
  const order: string[] = [];
  let front = '5';
  const { driver } = setup((mode) => { order.push(mode); if (mode === 'open') front = HWND; return mode === 'observe' ? printed([search]) : 'OK'; }, { foreground: () => front, captureWindow: async () => { order.push('picture'); return shot; } });
  await driver.act({ action: 'open_app', name: 'Paint' }, seen([search], { window: { hwnd: '5', title: 'Chat', process: 'discord', dialog: false } }), signal);
  expect((await driver.observe(signal))?.screenshot).toBe(shot);
  await driver.observe(signal);
  expect(order).toEqual(['open', 'observe', 'picture', 'picture', 'observe']);
});

it('says which controls are greyed out', () => {
  expect(seen([raw(1, { disabled: true }), raw(2)]).elements.map(({ disabled }) => disabled)).toEqual([true, undefined]);
});

it('takes back the lines of a drawing that broke off', async () => {
  const observation = { ...seen([search]), window: { ...seen([search]).window, hwnd: '78' }, screenshot: shot };
  let output = 'READY\nDOWN\nUP\nDOWN\nUP\nMOVED';
  const { driver, runScript } = setup(() => output);
  expect(await driver.act({ action: 'draw', strokes: [1, 2, 3, 4].map((x) => [[x, 1], [x, 9]]) }, observation, signal)).toMatchObject({ ok: false });
  output = 'OK';
  expect(await driver.act({ action: 'take_back' }, observation, signal)).toEqual({ ok: true });
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_TIMES: '2' });
  // Only the last lines, and later the rest.
  await driver.act({ action: 'draw', strokes: [1, 2, 3, 4].map((x) => [[x, 1], [x, 9]]) }, observation, signal);
  for (const [lines, times] of [[1, '1'], [undefined, '3']] as const) {
    await driver.act({ action: 'take_back', ...(lines ? { lines } : {}) }, observation, signal);
    expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_TIMES: times });
  }
});

it('takes back exactly what it drew in that window, and nothing older', async () => {
  const observation = { ...seen([search]), screenshot: shot };
  const { driver, runScript } = setup('OK');
  const back = () => driver.act({ action: 'take_back' }, observation, signal);
  const undo = (times: number) => driver.act({ action: 'keys', combo: 'ctrl+z', times }, observation, signal);
  const times = () => runScript.mock.calls.filter(([mode]) => mode === 'keys').map(([, env]) => env.YAPYAP_AGENT_TIMES);
  await back();
  runScript.mockClear();
  // Nothing is there, which must not keep a new picture from being drawn.
  expect(await back()).toEqual({ ok: true });
  expect(times()).toEqual([]);
  const lines = (count: number): AgentAction => ({ action: 'draw', strokes: Array.from({ length: count }, (_, i) => [[i, 1], [i, 9]]) });
  for (const count of [120, 6]) expect(await driver.act(lines(count), observation, signal)).toEqual({ ok: true });
  const last = () => runScript.mock.lastCall![1];
  // One that was undone by hand is not undone again.
  expect(await driver.act({ action: 'keys', combo: 'ctrl+z' }, observation, signal)).toEqual({ ok: true });
  // Undoing it line by line, to change a color, would leave nothing of it.
  expect(await undo(100)).toMatchObject({ ok: false, reason: expect.stringContaining('change_picture') });
  // The next task has a driver of its own.
  const other = setup('OK');
  expect(await other.driver.act({ action: 'take_back' }, { ...observation, window: { ...observation.window, hwnd: '77' } }, signal)).toEqual({ ok: true });
  expect(other.runScript).not.toHaveBeenCalled();
  expect(await back()).toEqual({ ok: true });
  expect(times()).toEqual([undefined, '100', '25']);
  expect(last()).toMatchObject({ YAPYAP_AGENT_DREW: '1' });
  expect(await back()).toEqual({ ok: true });
  expect(times()).toHaveLength(3);
  expect(await undo(100)).toEqual({ ok: true });
  expect(last()).not.toHaveProperty('YAPYAP_AGENT_DREW');
});

describe('playing a word game', () => {
  const observation = { ...seen([search]), screenshot: shot };
  const play = (words: string[]) => ({ action: 'try_words' as const, words, x: 500, y: 300 });
  /** The game takes the word at this place in the list, or none. */
  const game = (takes: number, output: string | ((mode: string) => string) = 'TYPED\nOK', where = fresh(490, 290)) => {
    const t = setup(output, { changeWatch: () => () => (t.runScript.mock.calls.length > takes ? where : []) });
    return t;
  };
  const words = (t: ReturnType<typeof setup>) => t.runScript.mock.calls.map(([, env]) => Buffer.from(env.YAPYAP_AGENT_TEXT, 'base64').toString());

  it('tries one word after the other until the letters change', async () => {
    const t = game(1);
    const result = await t.driver.act(play(['trane', 'train', 'trade']), observation, signal);
    expect(result).toMatchObject({ ok: true, note: expect.stringContaining('“train” was accepted') });
    expect(result).toMatchObject({ note: expect.stringContaining('Not accepted: trane.') });
    expect(words(t)).toEqual(['trane', 'train']);
  });

  it('does not take the typed word, or a little counter, for a new turn', async () => {
    const field = { left: 100, top: 50, right: 500, bottom: 90 };
    const inField = { ...observation, elements: observation.elements.map((e) => ({ ...e, bounds: field })) };
    const bare = { ...observation, elements: [] };
    const notes = await Promise.all([
      game(0, undefined, fresh(20, 4)).driver.act(play(['trane']), inField, signal),
      game(0, undefined, fresh(490, 290).slice(0, 9)).driver.act(play(['trane']), inField, signal),
      // The model gave the field as the place of the letters. What is new elsewhere still tells.
      game(0, undefined, fresh(800, 400)).driver.act({ ...play(['trane']), x: 30, y: 10 }, inField, signal),
      // Without a field that can be read, only the letters count.
      game(0, undefined, fresh(800, 400)).driver.act(play(['trane']), bare, signal),
      game(0).driver.act(play(['trane']), bare, signal),
    ]);
    expect(notes.map((result) => 'note' in result && result.note?.includes('was accepted'))).toEqual([false, false, true, false, true]);
  });

  it('types nothing when the letters changed while it was thinking', async () => {
    const t = game(-1);
    expect(await t.driver.act(play(['train']), observation, signal)).toMatchObject({ ok: true, note: expect.stringContaining('Typed nothing') });
    expect(t.runScript).not.toHaveBeenCalled();
    // Something may only keep changing there. A second time it does not hold back.
    await t.driver.act(play(['train']), observation, signal);
    expect(t.runScript).toHaveBeenCalledOnce();
  });

  it('says so when no word was accepted, and stops with the turn', async () => {
    expect(await game(9).driver.act(play(['trane']), observation, signal)).toMatchObject({ ok: true, note: expect.stringContaining('Not accepted: trane.') });
    let calls = 0;
    const over = game(9, () => (calls++ ? 'STALE' : 'TYPED\nOK'));
    expect(await over.driver.act(play(['a', 'b', 'c']), observation, signal)).toMatchObject({ ok: true, note: expect.stringContaining('the turn is over') });
    expect(words(over)).toEqual(['a', 'b']);
  });

  it('waits for a change, and ends with another window or a stop', async () => {
    const action = { action: 'wait_for_change' as const, seconds: 0.4 };
    let looks = 0;
    expect(await setup('OK', { changeWatch: () => () => (++looks > 1 ? fresh(0, 0) : []) }).driver.act(action, observation, signal)).toMatchObject({ ok: true, note: 'It looks different now.' });
    expect(await setup('OK').driver.act(action, observation, signal)).toMatchObject({ ok: true, note: 'Nothing changed there so far.' });
    expect(await setup('OK', { foreground: () => '9' }).driver.act(action, observation, signal)).toMatchObject({ ok: false, kind: 'window' });
    // A clock that ticks at the same place ends only the first waits, but something new next to it still does.
    let places = fresh(0, 0);
    const clock = setup('OK', { changeWatch: () => () => places });
    const notes: unknown[] = [];
    for (let i = 0; i < 4; i++) notes.push(await clock.driver.act(action, observation, signal));
    expect(notes.map((note) => (note as { note: string }).note.startsWith('It looks'))).toEqual([true, true, true, false]);
    places = fresh(8, 0);
    expect(await clock.driver.act(action, observation, signal)).toMatchObject({ note: 'It looks different now.' });
    const stop = new AbortController();
    const waiting = setup('OK').driver.act({ ...action, seconds: 30 }, observation, stop.signal);
    stop.abort();
    expect(await waiting).toMatchObject({ ok: false, reason: 'Stopped.' });
  });
});

it('opens an app with the mouse, brings an open one to the front, and switches only to listed windows', async () => {
  let front = HWND;
  const { driver, runScript } = setup((mode) => { if (mode === 'open') front = '9'; return 'OK 700,1400'; }, { foreground: () => front });
  expect(await driver.act({ action: 'open_app', name: 'Notepad' }, seen([search]), signal)).toEqual({ ok: true });
  expect(runScript.mock.lastCall!.slice(0, 2)).toEqual(['open', expect.objectContaining({ YAPYAP_AGENT_NAME: Buffer.from('Notepad').toString('base64') })]);
  const several = (...apps: string[]) => seen([search], { windows: apps.map((app, i) => ({ hwnd: String(70 + i), app })) });
  for (const name of ['Edge', 'Microsoft Edge']) {
    await driver.act({ action: 'open_app', name }, several('Notepad', 'Microsoft Edge'), signal);
    expect(runScript.mock.lastCall!.slice(0, 2)).toEqual(['switch', expect.objectContaining({ YAPYAP_AGENT_TO: '71' })]);
  }
  front = HWND;
  await driver.act({ action: 'open_app', name: 'Visual Studio' }, several('Visual Studio Code'), signal);
  expect(runScript.mock.lastCall![0]).toBe('open');
  const observation = seen([search], { windows: [{ hwnd: '77', app: 'Bloc-notes é' }] });
  expect(await driver.act({ action: 'switch_to', window: 'w1' }, observation, signal)).toEqual({ ok: true });
  expect(runScript.mock.lastCall![1]).toMatchObject({ YAPYAP_AGENT_TO: '77', YAPYAP_AGENT_APP: Buffer.from('Bloc-notes é').toString('base64') });
  expect(await driver.act({ action: 'switch_to', window: 'w2' }, observation, signal)).toMatchObject({ ok: false, kind: 'failed' });
});

it('does nothing once stopped, and for actions that are not its own', async () => {
  const { driver, runScript } = setup('OK');
  const stopped = AbortSignal.abort();
  expect(await driver.act({ action: 'click', element: 'e1' }, seen([raw(1)]), stopped)).toMatchObject({ ok: false });
  expect(await driver.act({ action: 'open_app', name: 'Notepad' }, seen([raw(1)]), stopped)).toMatchObject({ ok: false });
  expect(await driver.observe(stopped)).toBeUndefined();
  for (const action of [{ action: 'done', message: 'x' }, { action: 'wait', seconds: 1 }, { action: 'ask_user', question: 'x' }] as const) {
    expect(await driver.act(action, seen([raw(1)]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  }
  expect(await driver.act({ action: 'click', element: 'e9' }, seen([raw(1)]), signal)).toMatchObject({ ok: false, kind: 'failed' });
  expect(runScript).not.toHaveBeenCalled();
});

it('keeps the script plain ASCII with the shared glide, and the starter short', () => {
  expect(AGENT_SCRIPT).toMatch(/^[\x00-\x7f]*$/);
  expect(AGENT_SCRIPT).toContain(GLIDE_SCRIPT);
  expect(AGENT_SCRIPT).not.toContain('undefined');
  expect(Buffer.from(AGENT_BOOTSTRAP, 'utf16le').toString('base64').length).toBeLessThan(4_000);
});

it('sends what was in the field along with Enter, and only with Enter', async () => {
  const mark = `4:${'b'.repeat(64)}`;
  const envFor = async (element: Raw, combo: string, window: Raw = {}) => {
    const { driver, runScript } = setup('OK');
    const observation = seen([raw(1, { kind: 'Edit', name: 'Message', editable: true, focused: true, ...element })], window);
    const result = await driver.act({ action: 'keys', combo }, observation, signal);
    return { env: runScript.mock.calls.at(-1)?.[1], result };
  };
  for (const combo of ['enter', 'ctrl+enter', 'shift+enter']) expect((await envFor({ value: 'cats', mark }, combo)).env).toMatchObject({ YAPYAP_AGENT_VALUE: mark });
  expect((await envFor({}, 'enter')).env).toMatchObject({ YAPYAP_AGENT_VALUE: 'none' });
  expect((await envFor({ kind: 'ComboBox', editable: false, value: 'cats', mark }, 'enter')).env).toMatchObject({ YAPYAP_AGENT_VALUE: mark });
  expect((await envFor({ value: 'cats', mark }, 'tab')).env).not.toHaveProperty('YAPYAP_AGENT_VALUE');
  expect((await envFor({ kind: 'Button', editable: false }, 'enter')).env).not.toHaveProperty('YAPYAP_AGENT_VALUE');
  // A place that runs what is typed: the script does not even start.
  const explorer = { window: { hwnd: HWND, title: 'Files', process: 'explorer', dialog: false } };
  for (const value of ['cmd', 'C:\\Users']) {
    expect(await envFor({ name: 'Address Bar', automationId: 'TextBox', value, mark }, 'enter', explorer)).toMatchObject({ env: undefined, result: { ok: false, kind: 'failed', reason: expect.stringContaining('click it in File Explorer') } });
  }
  // The group around the field tells the search box from the address bar.
  for (const [parentId, started] of [['FileExplorerSearchBox', true], ['PART_AutoSuggestBox', false]] as const) {
    const { result } = await envFor({ name: 'Dokumente durchsuchen', automationId: 'TextBox', parentId, value: 'x', mark }, 'a', explorer);
    expect((result as { reason?: string }).reason?.includes('runs whatever is typed') ?? false, parentId).toBe(!started);
  }
  // So is what is selected in a list of files, for any key that opens it.
  const item = { kind: 'ListItem', name: 'setup.exe', editable: false, selection: '3', selectionMark: mark, selectedNames: ['a.txt', 'b.txt', 'setup.exe'] };
  const desktop = { window: { ...explorer.window, className: 'Progman' } };
  for (const combo of ['enter', 'space', 'ctrl+enter', 'delete', 'shift+delete', 'ctrl+x']) {
    expect((await envFor(item, combo, desktop)).env, combo).toMatchObject({ YAPYAP_AGENT_SELECTION: mark });
    for (const broken of [{ selection: '1 that' }, { selection: undefined }, { selectionMark: '3' }, { selectionMark: undefined }, { selectedNames: undefined }, { selectedNames: ['a.txt'] }, { selectedNames: ['a', 'b', ' '] }, { selectedNames: ['a', 'b', 3] }, { selectedNames: 'abc' }, { selection: '51' }]) {
      expect((await envFor({ ...item, ...broken }, combo, desktop)).env, combo).toMatchObject({ YAPYAP_AGENT_SELECTION: 'none' });
      expect(seen([raw(1, { ...item, ...broken, focused: true })], desktop).elements[0]).not.toHaveProperty('selection');
    }
  }
  const listed = (more: object) => seen([raw(1, { ...item, focused: true, ...more })], desktop).elements[0];
  expect(listed({})).toMatchObject({ selection: '3', selectedNames: ['a.txt', 'b.txt', 'setup.exe'] });
  expect(listed({ selection: '1 this', selectedNames: ['setup.exe'] })).toMatchObject({ selection: '1 this', selectedNames: ['setup.exe'] });
  expect(listed({ selection: '0', selectedNames: [] })).toMatchObject({ selection: '0', selectedNames: [] });
  // Too many to name.
  expect(listed({ selection: '51', selectedNames: undefined })).toMatchObject({ selection: '51', selectionMark: mark });
  for (const combo of ['ctrl+a', 'ctrl+c', 'down']) expect((await envFor(item, combo, desktop)).env, combo).not.toHaveProperty('YAPYAP_AGENT_SELECTION');
  // The name of a file, with the focus on it.
  expect((await envFor({ kind: 'Edit', name: 'Name', automationId: 'System.ItemNameDisplay', selection: '1', selectionMark: mark, selectedNames: ['a.txt'] }, 'delete', desktop)).env).toMatchObject({ YAPYAP_AGENT_SELECTION: mark });
  // Any other list whose selection was read, such as one in a dialog, but nothing that has none.
  expect((await envFor(item, 'delete')).env).toMatchObject({ YAPYAP_AGENT_SELECTION: mark });
  expect((await envFor({ ...item, selection: undefined }, 'delete')).env).not.toHaveProperty('YAPYAP_AGENT_SELECTION');
  expect((await envFor({ kind: 'Edit', name: 'Message' }, 'delete', desktop)).env).not.toHaveProperty('YAPYAP_AGENT_SELECTION');
  // A mark that is not one is dropped, and so is everything about a protected field.
  expect((await envFor({ value: 'cats', mark: '$(calc)' }, 'enter')).env).toMatchObject({ YAPYAP_AGENT_VALUE: 'none' });
  expect(JSON.stringify(seen([raw(1, { kind: 'Edit', name: 'CVV', editable: true, value: '123', mark, valueCut: true })]))).not.toContain('bbb');
});

it('looks again when the selection changed before Enter', async () => {
  const { driver } = setup('SELECTION');
  expect(await driver.act({ action: 'keys', combo: 'enter' }, seen([search]), signal)).toEqual({ ok: false, kind: 'stale', reason: 'Something else is selected now. Nothing was sent.' });
});

it('looks again when the text in the field changed before Enter', async () => {
  const { driver } = setup('CHANGED');
  expect(await driver.act({ action: 'keys', combo: 'enter' }, seen([search]), signal)).toEqual({ ok: false, kind: 'stale', reason: 'The text in the field changed. Nothing was sent.' });
});

it('knows the files that are out of view by name, up to a number, and says how many more there are', async () => {
  const look = async (unseen: unknown) => (await setup(printed([raw(1)], { unseen })).driver.observe(signal))!;
  const seen = await look(['zebra.txt', '', 7, 'passwords.txt']);
  expect(seen.elements[1]).toMatchObject({ id: 'e2', stamp: 'unseen|zebra.txt', kind: 'ListItem', name: 'zebra.txt', offscreen: true });
  expect(seen).not.toHaveProperty('unlisted');
  const many = await look(Array.from({ length: 200 }, (_, i) => `part ${i}.txt`));
  expect(many.elements).toHaveLength(81);
  expect(many.unlisted).toBe(120);
  expect((await look('nonsense')).elements).toHaveLength(1);
});
