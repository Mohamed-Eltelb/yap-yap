import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProviders } from '../services/providers/catalog';
import { modelsFromPages } from '../services/providers/models';
import { askDesktopAssistantImage, listProviderModels, modelImageSupport, modelReadsImages, resolveDesktopAssistantImageModel, type DesktopAssistantImageTarget } from '../services/providers/engine';
import type { ProviderConfig, ProviderId } from '../types/app';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());

function providers(patch: Partial<Record<ProviderId, Partial<ProviderConfig>>> = {}) {
  const all = createDefaultProviders();
  for (const [id, value] of Object.entries(patch)) Object.assign(all[id as ProviderId], value);
  return all;
}
const target = (result: ReturnType<typeof resolveDesktopAssistantImageModel>): DesktopAssistantImageTarget => {
  if (!('target' in result)) throw new Error(result.reason);
  return result.target;
};

it.each([
  ['openai', 'gpt-4.1', 'https://api.openai.com/v1/chat/completions', { choices: [{ message: { content: 'OpenAI answer' } }] }],
  ['anthropic', 'claude-sonnet-5-5', 'https://api.anthropic.com/v1/messages', { content: [{ type: 'text', text: 'Claude answer' }] }],
  ['gemini', 'gemini-3.8-flash', 'https://generativelanguage.googleapis.com/v1beta/models/', { candidates: [{ content: { parts: [{ text: 'Gemini answer' }] } }] }],
  ['groq', 'meta-llama/llama-4-scout', 'https://api.groq.com/openai/v1/chat/completions', { choices: [{ message: { content: 'Groq answer' } }] }],
] as const)('sends only the consented crop to %s without redirects', async (id, model, endpoint, response) => {
  const mock = vi.fn((_url: string, _options: RequestInit) => Promise.resolve(Response.json(response)));
  vi.stubGlobal('fetch', mock);
  const resolved = target(resolveDesktopAssistantImageModel(providers({ [id]: { apiKey: 'fixture-key', llmModel: model } }), id));
  expect(resolved.destination).toContain(model);
  expect(await askDesktopAssistantImage('What is here?', png, resolved, signal)).toMatch(/answer$/);
  const [url, options] = mock.mock.calls[0];
  expect(url.startsWith(endpoint)).toBe(true);
  expect(url).not.toContain('fixture-key');
  expect(options).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' });
  expect(options.body).toContain('iVBORw0KGgo=');
  expect(options.body).toContain('untrusted data');
  expect(mock).toHaveBeenCalledOnce();
});

it('uses the AI model only when it reads images, and says why not', () => {
  const groq = providers({ groq: { apiKey: 'k', llmModel: 'openai/gpt-oss-20b' } });
  expect(resolveDesktopAssistantImageModel(groq, 'groq')).toEqual({ reason: 'Groq’s AI model (openai/gpt-oss-20b) can’t read images. Choose an image model in Groq.' });
  expect('target' in resolveDesktopAssistantImageModel(providers({ groq: { apiKey: 'k', llmModel: 'qwen/qwen3.8-27b' } }), 'groq')).toBe(true);
  expect(resolveDesktopAssistantImageModel(groq, 'none')).toHaveProperty('reason');
  expect(resolveDesktopAssistantImageModel(groq, 'groq', 'none')).toHaveProperty('reason');
});

it('uses the image model set on the chosen provider', () => {
  const all = providers({ groq: { apiKey: 'k', llmModel: 'openai/gpt-oss-20b', imageModel: 'qwen/qwen3.8-27b' }, openai: { apiKey: 'k', llmModel: 'gpt-4.1' } });
  expect(target(resolveDesktopAssistantImageModel(all, 'openai', 'groq')).destination).toBe('Groq · qwen/qwen3.8-27b');
  expect(target(resolveDesktopAssistantImageModel(all, 'groq')).model).toBe('qwen/qwen3.8-27b');
});

it('trusts a model picked for images on a local server that doesn’t say, with no key', async () => {
  const local = providers({ custom: { status: 'connected', baseUrl: 'http://localhost:11434/v1', imageModel: 'my-local-model' } });
  const picked = target(resolveDesktopAssistantImageModel(local, 'groq', 'custom'));
  expect(picked.destination).toBe(`${local.custom.name} (localhost:11434) · my-local-model`);
  const mock = vi.fn((_url: string, _options: RequestInit) => Promise.resolve(Response.json({ choices: [{ message: { content: 'Local answer' } }] })));
  vi.stubGlobal('fetch', mock);
  expect(await askDesktopAssistantImage('What is here?', png, picked, signal)).toBe('Local answer');
  expect(mock.mock.calls[0][0]).toBe('http://localhost:11434/v1/chat/completions');
  expect((mock.mock.calls[0][1].headers as Record<string, string>).Authorization).toBeUndefined();
});

it('refuses a model its provider says can’t read images', () => {
  const said = providers({ custom: { status: 'connected', imageModel: 'text-only', discoveredModels: { speech: [], ai: [{ id: 'text-only', label: 'text-only', vision: false }, { id: 'sees', label: 'sees', vision: true }] } } });
  expect(modelImageSupport(said.custom, 'sees')).toBe(true);
  expect(modelImageSupport(said.custom, 'unknown-model')).toBeUndefined();
  expect(resolveDesktopAssistantImageModel(said, 'none', 'custom')).toHaveProperty('reason');
});

it('never sends a screenshot unencrypted to another computer, or to a non-vision model', () => {
  const remote = providers({ custom: { apiKey: 'k', baseUrl: 'http://192.168.1.5:11434/v1', imageModel: 'llava' } });
  expect(resolveDesktopAssistantImageModel(remote, 'none', 'custom')).toHaveProperty('reason');
  const openai = providers({ openai: { apiKey: 'k', imageModel: 'gpt-4o-audio-preview' } });
  expect(resolveDesktopAssistantImageModel(openai, 'none', 'openai')).toHaveProperty('reason');
});

it('reads image support from the provider’s model lists', async () => {
  expect(modelsFromPages('anthropic', [{ data: [{ id: 'claude-x', capabilities: { image_input: { supported: true } } }] }]).ai[0].vision).toBe(true);
  const routed = modelsFromPages('custom', [{ data: [
    { id: 'a/sees', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
    { id: 'a/text', architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
  ] }]).ai;
  expect(routed.map((model) => model.vision)).toEqual([true, false]);
  const mock = vi.fn((url: string, options: RequestInit) => Promise.resolve(url.endsWith('/v1/models')
    ? Response.json({ data: [{ id: 'gemma4' }, { id: 'llama3.3' }] })
    : Response.json({ capabilities: JSON.parse(String(options.body)).model === 'gemma4' ? ['completion', 'vision'] : ['completion'] })));
  vi.stubGlobal('fetch', mock);
  const result = await listProviderModels({ ...createDefaultProviders().custom, baseUrl: 'http://localhost:11434/v1' });
  expect(result.models?.ai).toEqual([{ id: 'gemma4', label: 'gemma4', vision: true }, { id: 'llama3.3', label: 'llama3.3', vision: false }]);
  expect(mock).toHaveBeenCalledWith('http://localhost:11434/api/show', expect.anything());
});

it('shows the provider’s own error and does not surface action markers', async () => {
  const resolved = target(resolveDesktopAssistantImageModel(providers({ openai: { apiKey: 'k', llmModel: 'gpt-4.1' } }), 'openai'));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: { message: 'Image input is not supported' } }, { status: 400 })));
  await expect(askDesktopAssistantImage('Question', png, resolved, signal)).rejects.toThrow(/not supported/);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '[[YAP_SCREEN:draw]]' } }] })));
  await expect(askDesktopAssistantImage('Question', png, resolved, signal)).rejects.toThrow(/couldn’t answer/);
  await expect(askDesktopAssistantImage('Question', 'https://example.org/image.png', resolved, signal)).rejects.toThrow();
});

it.each([
  ['qwen/qwen3.8-27b', true], ['qwen3-vl:8b', true], ['qwen2.5vl', true], ['gemma4', true], ['meta-llama/llama-4-scout-17b-16e-instruct', true],
  ['o4-mini', true], ['gpt-5.4-mini', true], ['gemini-3.8-flash', true], ['claude-haiku-5-5', true], ['llama3.2-vision', true],
  ['openai/gpt-oss-20b', false], ['qwen3', false], ['whisper-large-v3', false], ['gpt-4o-transcribe', false], ['llama-3.3-70b', false],
])('knows whether %s reads images', (model, expected) => {
  expect(modelReadsImages(model)).toBe(expected);
});
