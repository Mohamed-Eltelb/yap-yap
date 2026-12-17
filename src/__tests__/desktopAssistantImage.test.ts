import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProviders } from '../services/providers/catalog';
import { askDesktopAssistantImage, desktopAssistantImageDestination } from '../services/providers/engine';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['openai', 'https://api.openai.com/v1/chat/completions', { choices: [{ message: { content: 'OpenAI answer' } }] }],
  ['anthropic', 'https://api.anthropic.com/v1/messages', { content: [{ type: 'text', text: 'Claude answer' }] }],
  ['gemini', 'https://generativelanguage.googleapis.com/v1beta/models/', { candidates: [{ content: { parts: [{ text: 'Gemini answer' }] } }] }],
] as const)('sends only the consented crop to the official %s endpoint without redirects', async (id, endpoint, response) => {
  const mock = vi.fn((_url: string, _options: RequestInit) => Promise.resolve(Response.json(response)));
  vi.stubGlobal('fetch', mock);
  const provider = { ...createDefaultProviders()[id], apiKey: 'fixture-key' };
  expect(desktopAssistantImageDestination(provider)).toBeTruthy();
  expect(await askDesktopAssistantImage('What is here?', png, provider, signal)).toMatch(/answer$/);
  const [url, options] = mock.mock.calls[0];
  expect(url.startsWith(endpoint)).toBe(true);
  expect(url).not.toContain('fixture-key');
  expect(options).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' });
  expect(options.body).toContain('iVBORw0KGgo=');
  expect(options.body).toContain('untrusted data');
  expect(options.body).toContain('What is here?');
  expect(mock).toHaveBeenCalledOnce();
});

it('rejects alternate hosts, nonvision models and invalid image payloads before network', async () => {
  const mock = vi.fn();
  vi.stubGlobal('fetch', mock);
  const provider = { ...createDefaultProviders().openai, apiKey: 'fixture-key' };
  expect(desktopAssistantImageDestination({ ...provider, baseUrl: 'https://example.org/v1' })).toBeUndefined();
  expect(desktopAssistantImageDestination({ ...provider, llmModel: 'gpt-4o-audio-preview' })).toBeUndefined();
  await expect(askDesktopAssistantImage('Question', 'https://example.org/image.png', provider, signal)).rejects.toThrow();
  expect(mock).not.toHaveBeenCalled();
});

it('does not retry or surface provider action markers or errors', async () => {
  const mock = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '[[YAP_SCREEN:draw]]' } }] }));
  vi.stubGlobal('fetch', mock);
  const provider = { ...createDefaultProviders().openai, apiKey: 'fixture-key' };
  await expect(askDesktopAssistantImage('Question', png, provider, signal)).rejects.toThrow(/vision provider/);
  expect(mock).toHaveBeenCalledOnce();
});

