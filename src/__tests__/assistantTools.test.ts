import { afterEach, expect, it, vi } from 'vitest';
import { ASSISTANT_TOOLS, assistantPictureLimit, assistantSent, assistantToolBody, assistantToolCalls, assistantToolReply, assistantToolsFor } from '../services/providers/assistantTools';
import { createDefaultProviders } from '../services/providers/catalog';
import { nextDesktopAssistantAgentStep, type DesktopAssistantImageTarget } from '../services/providers/engine';
import { parseAgentAction, type AgentObservation, type ModelObservation } from '../../electron/desktopAssistantAgentActions';

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, args });
const reply = (...calls: ReturnType<typeof call>[]) => JSON.parse(assistantToolReply(calls, { dataUrl: '', across: 1280, down: 1280 })!);

it('turns a call into the action that is checked and carried out', () => {
  expect(reply(call('answer', { message: 'Yes, you are muted.' }))).toEqual({ action: 'done', message: 'Yes, you are muted.' });
  expect(reply(call('click', { element: 'e1', english: 'Mute', effect: 'Mute', risky: false, goal: 'Mute' }))).toEqual({ action: 'click', element: 'e1', english: 'Mute', effect: 'Mute', risky: false, goal: 'Mute' });
  expect(reply(call('click_at', { x: 500, y: 250, english: 'Play', effect: 'Play', risky: false }))).toMatchObject({ action: 'click_at', x: 640, y: 320 });
  expect(reply(call('press_keys', { combo: 'ctrl+z', effect: 'Undo', risky: false }))).toEqual({ action: 'keys', combo: 'ctrl+z', effect: 'Undo', risky: false });
  expect(reply(call('answer', { message: 'Here.', notes: [{ text: 'This one', element_id: 'e3' }] })).notes).toEqual([{ text: 'This one', element: 'e3' }]);
  expect(reply(call('hand_over'))).toEqual({ action: 'hand_over' });
  expect(assistantToolReply([])).toBeUndefined();
});

it('repeats only keys that send and delete nothing', () => {
  const observation = { window: { hwnd: '1', title: 't', process: 'p' }, elements: [], windows: [] };
  const pressed = (combo: string, times: unknown) => parseAgentAction(assistantToolReply([call('press_keys', { combo, times })])!, observation);
  expect(pressed('ctrl+z', 32)).toMatchObject({ action: { combo: 'ctrl+z', times: 32 } });
  expect(pressed('ctrl+z', 9999)).toMatchObject({ action: { times: 100 } });
  for (const [combo, times] of [['enter', 5], ['delete', 5], ['ctrl+z', 1], ['ctrl+z', '7'], ['ctrl+z', -3]]) expect(pressed(combo as string, times)).not.toHaveProperty('action.times');
});

it('plans ahead only what needs no new look', () => {
  // The Enter carries what it brings about, so that it is judged like any other.
  expect(reply(call('type_text', { element: 'e5', text: 'hi', press_enter: true, effect: 'Send the message', risky: true }))).toEqual({
    action: 'type', element: 'e5', text: 'hi', next: [{ action: 'keys', combo: 'enter', english: 'Enter', effect: 'Send the message', risky: true }] });
  const pressed = call('click', { element: 'e1' });
  expect(reply(pressed, call('type_text', { text: 'a' }), pressed, call('type_text', { text: 'b' })).next).toEqual([{ action: 'type', text: 'a' }]);
  expect(reply(pressed, call('type_text', { element: 'e2', text: 'a' }))).not.toHaveProperty('next');
  expect(reply(call('answer', { message: 'ok' }), call('press_keys', { combo: 'a' }))).toEqual({ action: 'done', message: 'ok' });
});

it('does not press what lies outside the window', () => {
  const observation: AgentObservation = { window: { hwnd: '1', title: 't', process: 'p' }, elements: [], windows: [], screenshot: { pngDataUrl: '', width: 1280, height: 720, window: { left: 0, top: 0, right: 1280, bottom: 720 } } };
  const at = (y: number) => parseAgentAction(assistantToolReply([call('click_at', { x: 500, y })], { dataUrl: '', across: 1280, down: 1280 })!, observation);
  expect(at(500)).toHaveProperty('action');
  expect(at(600)).toHaveProperty('error');
});

it('offers only the tools that can work', () => {
  const names = (...given: Parameters<typeof assistantToolsFor>) => assistantToolsFor(...given).map(({ name }) => name);
  expect(names({ elements: [1] }, true, true)).toEqual(ASSISTANT_TOOLS.map(({ name }) => name));
  expect(names({ elements: [] }, true, true)).not.toContain('click');
  expect(assistantToolsFor({ elements: [] }, true, true).find(({ name }) => name === 'type_text')!.parameters.properties).not.toHaveProperty('element');
  expect(names({ elements: [1] }, false, true)).not.toContain('click_at');
  expect(names({ elements: [1] }, true, false)).not.toContain('hand_over');
  expect(names({ elements: [], possible: [] }, false, true)).toEqual(['answer', 'open_app', 'switch_to', 'ask_user', 'hand_over']);
});

it.each([
  ['openai', { choices: [{ message: { tool_calls: [{ function: { name: 'scroll', arguments: '{"direction":"up"}' } }] } }] }],
  ['gemini', { candidates: [{ content: { parts: [{ text: 'hm', thought: true }, { functionCall: { name: 'scroll', args: { direction: 'up' } } }] } }] }],
  ['anthropic', { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', name: 'scroll', input: { direction: 'up' } }] }],
] as const)('reads the calls of %s', (format, json) => {
  expect(assistantToolCalls(format, json)).toEqual([call('scroll', { direction: 'up' })]);
});

it('takes plain text for the answer, and nothing that is broken or unknown', () => {
  const said = (message: object) => assistantToolCalls('openai', { choices: [{ message }] });
  expect(said({ content: 'You are muted.' })).toEqual([call('answer', { message: 'You are muted.' })]);
  expect(said({ content: '{"name":"click"}' })).toEqual([]);
  expect(said({ tool_calls: [{ function: { name: 'format_disk', arguments: '{}' } }, { function: { name: 'scroll', arguments: '{' } }] })).toEqual([]);
  for (const json of [undefined, null, 'x', {}, { choices: 3 }, { choices: [null] }]) expect(assistantToolCalls('openai', json)).toEqual([]);
});

it('sends the picture in the format of each provider', () => {
  const picture = { dataUrl: 'data:image/webp;base64,AAAA', across: 1, down: 1 };
  expect(JSON.stringify(assistantToolBody('gemini', 'm', 'u', picture, 9).body)).toContain('"inlineData":{"mimeType":"image/webp","data":"AAAA"}');
  expect(JSON.stringify(assistantToolBody('anthropic', 'm', 'u', picture, 9).body)).toContain('"media_type":"image/webp","data":"AAAA"');
  expect(JSON.stringify(assistantToolBody('openai', 'm', 'u', picture, 9).body)).toContain('"url":"data:image/webp;base64,AAAA"');
});

it('sends smaller pictures over a slow connection, and never ones too small to read', () => {
  expect(assistantPictureLimit()).toBe(200_000);
  assistantSent(5_000, 20_000); // says nothing about the connection
  expect(assistantPictureLimit()).toBe(200_000);
  assistantSent(900_000, 17_000);
  expect(assistantPictureLimit()).toBe(60_000);
  for (let i = 0; i < 8; i++) assistantSent(200_000, 700);
  expect(assistantPictureLimit()).toBe(1_500_000);
});

afterEach(() => { vi.unstubAllGlobals(); });
const observation = { window: { title: 'T', process: 'p' }, elements: [{ id: 'e1' }], windows: [] } as unknown as ModelObservation;
const target = (model: string): DesktopAssistantImageTarget => ({ provider: { ...createDefaultProviders().groq, apiKey: 'fixture' }, model, base: 'https://api.example/v1', destination: 'Groq' });
const step = (model: string) => nextDesktopAssistantAgentStep(target(model).provider, 'mute me', [], observation, new AbortController().signal, [], undefined, [], target(model));
const answered = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const scrolled = { choices: [{ message: { tool_calls: [{ function: { name: 'scroll', arguments: '{"direction":"up"}' } }] } }] };

it('tries again after a break in the connection', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(answered(scrolled));
  vi.stubGlobal('fetch', fetch);
  expect(JSON.parse(await step('a'))).toEqual({ action: 'scroll', direction: 'up' });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error', credentials: 'omit' });
});

it('works without tools with a model that does not take them, and remembers that', async () => {
  const fetch = vi.fn(async (_url: string, init: { body: string }) => ('tools' in JSON.parse(init.body)
    ? answered({ error: { message: '`tools` is not supported with this model' } }, 400) : answered({ choices: [{ message: { content: '{"action":"done","message":"ok"}' } }] })));
  vi.stubGlobal('fetch', fetch);
  expect(await step('b')).toContain('"done"');
  const before = fetch.mock.calls.length;
  await step('b');
  expect(fetch.mock.calls.slice(before).some(([, init]) => 'tools' in JSON.parse(init.body))).toBe(false);
});
