import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../types/app';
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
  expect(reply(call('hover', { x: 500, y: 250, english: 'Row' }))).toMatchObject({ action: 'hover', x: 640, y: 320 });
  expect(reply(call('hover', { element: 'e2', x: 500, y: 250, english: 'Row' }))).toEqual({ action: 'hover', element: 'e2', english: 'Row' });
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
  expect(reply(call('type_text', { element: 'e5', text: 'hi', replace: true, press_enter: true, effect: 'Send the message', risky: true }))).toEqual({
    action: 'type', element: 'e5', text: 'hi', replace: true, next: [{ action: 'keys', combo: 'enter', english: 'Enter', effect: 'Send the message', risky: true }] });
  const pressed = call('click', { element: 'e1' });
  // What this picture shows can be pressed one after another. A menu that a hover opens is not in it.
  expect(reply(pressed, call('type_text', { element: 'e2', text: 'a' }), call('click', { element: 'e3' }), call('hover', { element: 'e4' }), pressed).next)
    .toEqual([{ action: 'type', element: 'e2', text: 'a' }, { action: 'click', element: 'e3' }]);
  expect(reply(pressed, call('click_at', { x: 1, y: 1 }))).not.toHaveProperty('next');
  // "You are muted now" is said once the camera is off too, and not when a step had to be left out.
  const [mute, camera] = ['e1', 'e2'].map(element => call('click', { element, then_say: element }));
  expect(reply(mute, camera)).toEqual({ action: 'click', element: 'e1', next: [{ action: 'click', element: 'e2', finish: 'e2' }] });
  expect(reply(mute, call('hover', { element: 'e2' }))).not.toHaveProperty('finish');
  expect(reply(mute, call('answer', { message: 'ok' }))).toHaveProperty('finish', 'e1');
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
  expect(names({ elements: [1] }, true, true)).toEqual(ASSISTANT_TOOLS.map(({ name }) => name).filter((name) => !['change_picture', 'remove_picture', 'more_to_do'].includes(name)));
  // With a picture of its own, that one is changed as a whole, and not over and over.
  expect(names({ elements: [1] }, true, true, true)).toEqual(ASSISTANT_TOOLS.map(({ name }) => name).filter((name) => !['draw', 'click_at', 'more_to_do'].includes(name)));
  // Right after a picture there is nothing to click.
  expect(names({ elements: [1] }, true, false, true, true, true)).toEqual(['answer', 'more_to_do']);
  expect(names({ elements: [1] }, true, true, true, true).filter((name) => name.endsWith('_picture'))).toEqual([]);
  expect(names({ elements: [] }, true, true)).not.toContain('click');
  expect(assistantToolsFor({ elements: [] }, true, true).find(({ name }) => name === 'type_text')!.parameters.properties).not.toHaveProperty('element');
  expect(names({ elements: [1] }, false, true)).not.toContain('click_at');
  expect(names({ elements: [1] }, true, false)).not.toContain('hand_over');
  expect(names({ elements: [], possible: [] }, false, true)).toEqual(['answer', 'look_up', 'open_app', 'switch_to', 'ask_user', 'hand_over']);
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

it('sends the user’s own instructions with a step, and nothing about them when there are none', async () => {
  const fetch = vi.fn(async () => answered(scrolled));
  vi.stubGlobal('fetch', fetch);
  const sent = async (wishes?: string) => {
    fetch.mockClear();
    await nextDesktopAssistantAgentStep(target('w').provider, 'mute me', [], observation, new AbortController().signal, [], undefined, [], target('w'), undefined, undefined, undefined, wishes);
    return String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body);
  };
  const without = await sent();
  expect(without).not.toContain('user_preferences');
  expect(await sent('  ')).toBe(without);
  expect(await sent('Use Outlook for email.')).toContain('Use Outlook for email.');
  expect((await sent('x'.repeat(5_000))).length).toBeLessThan(without.length + 1_500);
});

it('looks things up by itself, keeps what it found, and sends nothing private', async () => {
  const uses = (question: string) => ({ choices: [{ message: { tool_calls: [{ function: { name: 'look_up', arguments: JSON.stringify({ question }) } }] } }] });
  const replies = [uses('How do I mute in Discord?'), { choices: [{ message: { content: 'Ctrl+Shift+M' } }] }, uses('Who is sam@example.com?'), scrolled];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => answered(replies.shift()!));
  vi.stubGlobal('fetch', fetch);
  const found: { question: string; answer: string }[] = [];
  const reply = await nextDesktopAssistantAgentStep(target('l').provider, 'mute me', [], observation, new AbortController().signal, [], undefined, [], target('l'), undefined, found);
  expect(JSON.parse(reply)).toEqual({ action: 'scroll', direction: 'up' });
  expect(found[0]).toEqual({ question: 'How do I mute in Discord?', answer: 'Ctrl+Shift+M' });
  // The search gets the question only, and never the one with an address in it.
  const sent = fetch.mock.calls.map(([, init]) => init.body);
  expect(sent).toHaveLength(4);
  expect(sent[1]).not.toContain('mute me');
  expect(sent.join()).not.toContain('sam@example.com');
  expect(JSON.parse(JSON.parse(sent[2]).messages[1].content[0].text).found).toEqual([found[0]]);
});

it('reads a closer picture in a request of its own, and passes on what it says', async () => {
  vi.stubGlobal('Image', class { naturalWidth = 200; naturalHeight = 150; src = ''; async decode() {} });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: () => 'data:image/webp;base64,AAAA' }) });
  const replies = [{ choices: [{ message: { content: 'S/N: 8K3B' } }] }, scrolled];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => answered(replies.shift()!));
  vi.stubGlobal('fetch', fetch);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAA=';
  await nextDesktopAssistantAgentStep(target('n').provider, 'read it', [], { ...observation, screenshot: { width: 200, height: 150 } } as unknown as ModelObservation, new AbortController().signal, [], { target: target('n'), pngDataUrl: png, closerPngDataUrl: png }, [], target('n'));
  const [first, second] = fetch.mock.calls.map(([, init]) => init.body);
  expect(first).not.toContain('read it');
  expect(second).toContain('S/N: 8K3B');
  expect(second.match(/data:image/g)).toHaveLength(1);
});

it('reads a code three times, and takes the reading that two agree on', async () => {
  vi.stubGlobal('Image', class { naturalWidth = 200; naturalHeight = 150; src = ''; async decode() {} });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: () => 'data:image/webp;base64,AAAA' }) });
  const says = (content: string) => ({ choices: [{ message: { content } }] });
  const replies = [says('S/N: 8K38-Q71M'), says('S/N: 8K3B-Q71M'), says('It says S/N: 8K3B-Q71M'), scrolled];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => answered(replies.shift()!));
  vi.stubGlobal('fetch', fetch);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAA=';
  await nextDesktopAssistantAgentStep(target('n').provider, 'read it', [], { ...observation, screenshot: { width: 200, height: 150 } } as unknown as ModelObservation, new AbortController().signal, [], { target: target('n'), pngDataUrl: png, closerPngDataUrl: png }, [], target('n'));
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(fetch.mock.calls[3][1].body).toContain('8K3B-Q71M');
  expect(fetch.mock.calls[3][1].body).not.toContain('8K38-Q71M');
});

it('does something after three looks to the side', async () => {
  const again = { choices: [{ message: { tool_calls: [{ function: { name: 'look_up', arguments: '{"question":"Why?"}' } }] } }] };
  const known = { choices: [{ message: { content: 'So.' } }] };
  const replies = [again, known, again, known, again, known, scrolled];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => answered(replies.shift()!));
  vi.stubGlobal('fetch', fetch);
  expect(JSON.parse(await step('m'))).toEqual({ action: 'scroll', direction: 'up' });
  expect(fetch.mock.calls.map(([, init]) => init.body.includes('"name":"look_up"'))).toEqual([true, false, true, false, true, false, false]);
});

it('changes a picture by taking it back and drawing the whole of it again', async () => {
  // A canvas of 200 by 150 pixels, white, with a grey frame of 10 around it.
  const [width, height] = [200, 150];
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => { const [x, y] = [(i >> 2) % width, Math.floor((i >> 2) / width)]; return x < 10 || y < 10 || x >= 190 || y >= 140 ? 128 : 255; });
  vi.stubGlobal('Image', class { naturalWidth = width; naturalHeight = height; src = ''; async decode() {} });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {}, drawImage() {}, getImageData: () => ({ data, width, height }) }), toDataURL: () => 'data:image/webp;base64,AAAA' }) });
  const plan = (line: string, pencil = 'e1') => JSON.stringify({ pencil, fill: null, shapes: [{ type: 'rectangle', points: [[100, 100], [300, 300]], line }] });
  const uses = (name: string, args: object) => ({ choices: [{ message: { tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] } }] });
  const replies = [uses('draw_picture', { what: 'a box', x: 500, y: 300 }), { choices: [{ message: { content: plan('e2') } }] }, uses('change_picture', { change: 'make it red' }), { choices: [{ message: { content: plan('e9', 'e7') } }] }];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => answered(replies.shift()!));
  vi.stubGlobal('fetch', fetch);
  // The ids are other ones at every look.
  const paint = (first: number) => ({ window: { title: 'Paint', process: 'mspaint' }, windows: [], elements: ['Pencil', 'Black', 'Red'].map((name, i) => ({ id: `e${i + first}`, kind: 'Button', name })), screenshot: { width, height } }) as unknown as ModelObservation;
  const next = async (first: number) => JSON.parse(await nextDesktopAssistantAgentStep(target('c').provider, 'draw', [], paint(first), new AbortController().signal, [], { target: target('c'), pngDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAA=' }, [], target('c')));
  const made = (step: { action: string; element?: string; next: { action: string; element?: string }[] }) => [step, ...step.next].map((one) => one.element ?? one.action);
  expect(made(await next(1))).toEqual(['e1', 'e2', 'draw']);
  expect(made(await next(7))).toEqual(['take_back', 'e7', 'e9', 'draw']);
  const sent = fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
  const offered = (body: { tools: { function: { name: string } }[] }) => body.tools.map((one) => one.function.name).filter((name) => /draw|change_p|remove_p/.test(name));
  expect([offered(sent[0]), offered(sent[2])]).toEqual([['draw_picture', 'draw'], ['draw_picture', 'change_picture', 'remove_picture']]);
  expect(JSON.parse(sent[3].messages[1].content)).toMatchObject({ draw: 'a box', change: 'make it red', before: plan('e8', 'e7') });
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

it('types into the field that was just clicked, also when the call names it again', () => {
  const click = call('click', { element: 'e3', english: 'Name', effect: 'Focus it', risky: false });
  expect(reply(click, call('type_text', { element: 'e3', text: 'Sam', replace: true, press_enter: true })).next)
    .toEqual([{ action: 'type', text: 'Sam', replace: true }, { action: 'keys', combo: 'enter', english: 'Enter' }]);
  expect(reply(click, call('type_text', { element: 'e4', text: 'Sam' })).next).toEqual([{ action: 'type', element: 'e4', text: 'Sam' }]);
});

describe('one step with tools', () => {
  const provider = (id: string) => ({ id, name: id, apiKey: 'k', llmModel: 'text' }) as unknown as ProviderConfig;
  const seen = { window: { title: 'x', process: 'chat' }, elements: [], windows: [] } as unknown as Parameters<typeof nextDesktopAssistantAgentStep>[3];
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const step = async (id: string, base: string, replies: [number, unknown][], model = 'm' + Math.random()) => {
    bodies.length = urls.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
      urls.push(url);
      bodies.push(JSON.parse(init.body));
      const [status, json] = replies[Math.min(bodies.length, replies.length) - 1];
      return new Response(JSON.stringify(json), { status });
    }));
    try {
      return JSON.parse(await nextDesktopAssistantAgentStep(provider(id), 'mute me', [], seen, new AbortController().signal, [], undefined, [], { provider: provider(id), model, base, destination: 'The AI' }));
    } finally { vi.unstubAllGlobals(); }
  };
  const groq = 'https://api.groq.com/openai/v1';
  const wrote = (content: string, finish_reason = 'stop'): [number, unknown] => [200, { choices: [{ message: { content }, finish_reason }] }];
  const scrolls: [number, unknown] = [200, { choices: [{ message: { tool_calls: [{ function: { name: 'scroll', arguments: '{"direction":"up"}' } }] }, finish_reason: 'tool_calls' }] }];

  it('does not take “I will click Mute now” for being done', async () => {
    expect(await step('groq', groq, [wrote('I will click Mute now.'), scrolls])).toMatchObject({ action: 'scroll' });
    expect(JSON.parse((bodies[1].messages as { content: { text: string }[] }[])[1].content[0].text)).toMatchObject({ you_wrote: 'I will click Mute now.' });
    // Written twice, it is what the model has to say.
    expect(await step('groq', groq, [wrote('You are muted.')])).toEqual({ action: 'done', message: 'You are muted.' });
    expect(bodies).toHaveLength(2);
  });

  it('gives a reply that was cut off more room', async () => {
    expect(await step('groq', groq, [wrote('Well, the', 'length'), scrolls])).toMatchObject({ action: 'scroll' });
    expect(bodies.map((body) => body.max_tokens)).toEqual([4096, 8192]);
  });

  it.each([[402, { error: { message: 'No money left' } }], [401, { error: { message: 'Wrong key' } }], [400, { error: { message: 'Your credit balance is too low' } }],
    [429, { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } }]])('says at once why when trying again cannot help: %s', async (status, json) => {
    await expect(step('groq', groq, [[status, json]])).rejects.toMatchObject({ message: `The AI couldn’t answer: ${json.error.message}`, final: true });
    expect(bodies).toHaveLength(1);
  });

  it('keeps the tools of a model that cannot be made to use one', async () => {
    expect(await step('groq', groq, [[400, { error: { message: 'tool_choice: required is not supported' } }], scrolls])).toMatchObject({ action: 'scroll' });
    expect(bodies.map((body) => body.tool_choice)).toEqual(['required', 'auto']);
    // The newest Claude models refuse anything else.
    await step('anthropic', 'https://api.anthropic.com/v1', [[200, { content: [{ type: 'tool_use', name: 'scroll', input: { direction: 'up' } }] }]]);
    expect(bodies[0].tool_choice).toEqual({ type: 'auto' });
  });

  it('asks OpenAI where its newer models take tools', async () => {
    const called: [number, unknown] = [200, { output: [{ type: 'reasoning', summary: [] }, { type: 'function_call', name: 'scroll', arguments: '{"direction":"up"}' }] }];
    expect(await step('openai', 'https://api.openai.com/v1', [[200, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }], called])).toMatchObject({ action: 'scroll' });
    expect(urls[0]).toBe('https://api.openai.com/v1/responses');
    expect(bodies.map((body) => body.max_output_tokens)).toEqual([4096, 8192]);
    expect((bodies[0].tools as object[])[0]).toMatchObject({ type: 'function', strict: false, name: 'answer' });
    await step('openai', 'https://proxy.example/v1', [scrolls]);
    expect(urls[0]).toBe('https://proxy.example/v1/chat/completions');
  });
});
