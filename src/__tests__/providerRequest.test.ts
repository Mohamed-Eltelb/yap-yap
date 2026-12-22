import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cancelProviderRequest, runProviderRequest, sendProviderRequest } from '../../electron/providerRequest';
import { checkDesktopAssistantAsked, nextDesktopAssistantAgentStep, transformSelectedText } from '../services/providers/engine';
import { createDefaultProviders } from '../services/providers/catalog';

const hang = (signal?: AbortSignal) => new Promise<string>((_resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason)); });
const page = () => new EventEmitter() as unknown as Electron.WebContents;
afterEach(() => { vi.unstubAllGlobals(); });

it('ends a request the page cancelled, or whose page is gone, without an error', async () => {
  const sender = page();
  const cancelled = runProviderRequest(sender, 'a', hang);
  cancelProviderRequest(sender, 'a');
  expect(await cancelled).toBeNull();
  const gone = runProviderRequest(sender, 'b', hang);
  (sender as unknown as EventEmitter).emit('destroyed');
  expect(await gone).toBeNull();
});

it('still fails on every other error: the network, a timeout, and another request being cancelled', async () => {
  const sender = page();
  await expect(runProviderRequest(sender, 'a', async () => { throw new Error('ECONNRESET'); })).rejects.toThrow('ECONNRESET');
  const timeout = new AbortController();
  const slow = runProviderRequest(sender, 'b', hang, timeout.signal);
  cancelProviderRequest(sender, 'other');
  timeout.abort(new DOMException('Too slow', 'TimeoutError'));
  await expect(slow).rejects.toThrow('Too slow');
});

it('follows a redirect for other requests, and refuses one for a step of a task and its check', async () => {
  const reached: string[] = [];
  const server = createServer((request, response) => {
    reached.push(request.url!);
    if (request.url!.startsWith('/first')) response.writeHead(307, { Location: '/second' }).end();
    else response.end(JSON.stringify({ choices: [{ message: { content: 'answered' } }] }));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const sender = page();
    vi.stubGlobal('window', { yapyap: {
      apiRequest: (req: Parameters<typeof sendProviderRequest>[0] & { requestId?: string }) => runProviderRequest(sender, req.requestId, signal => sendProviderRequest(req, signal)),
      cancelApiRequest: (id: string) => cancelProviderRequest(sender, id),
    } });
    const provider = { ...createDefaultProviders().custom, apiKey: 'fixture-only', llmModel: 'm', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/first` };
    expect(await transformSelectedText(provider, 'Shorten it', 'text')).toBe('answered');
    expect(reached).toEqual(['/first/chat/completions', '/second']);
    reached.length = 0;
    const observation = { window: { title: 'T', process: 'p' }, elements: [], windows: [] } as unknown as Parameters<typeof nextDesktopAssistantAgentStep>[3];
    await expect(nextDesktopAssistantAgentStep(provider, 'mute me', [], observation, new AbortController().signal)).rejects.toThrow();
    expect(reached).toEqual(['/first/chat/completions']);
    reached.length = 0;
    const question = { said: ['mute me'], step: { does: 'click the button', app: 'p', window: 'T' }, allowed: [] };
    await expect(checkDesktopAssistantAsked(provider, question, new AbortController().signal)).rejects.toThrow();
    expect(reached).toEqual(['/first/chat/completions']);
  } finally {
    server.close();
  }
});

it('reaches the caller as an abort, never as an empty reply', async () => {
  const sender = page();
  vi.stubGlobal('window', { yapyap: {
    apiRequest: ({ requestId }: { requestId?: string }) => runProviderRequest(sender, requestId, hang),
    cancelApiRequest: (id: string) => cancelProviderRequest(sender, id),
  } });
  const stop = new AbortController();
  const observation = { window: { title: 'T', process: 'p' }, elements: [], windows: [] } as unknown as Parameters<typeof nextDesktopAssistantAgentStep>[3];
  const step = nextDesktopAssistantAgentStep({ ...createDefaultProviders().openai, apiKey: 'fixture-only' }, 'mute me', [], observation, stop.signal);
  setTimeout(() => stop.abort(), 5);
  await expect(step).rejects.toMatchObject({ name: 'AbortError' });
});

it('tells the check about a changed text in all three places of its instructions', async () => {
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => { sent.push(init.body); return new Response('{}', { status: 400 }); }));
  const provider = { ...createDefaultProviders().groq, apiKey: 'fixture-only' };
  const step = { does: 'press Enter', app: 'p', window: 'T', fields: [{ name: 'Message', text: 'Hi.', before: 'Hi' }] };
  await checkDesktopAssistantAsked(provider, { said: ['add a full stop'], step, allowed: [] }, new AbortController().signal).catch(() => undefined);
  for (const part of ['before: what the field held until', 'includes saving the change', 'compare before with text']) expect(sent[0]).toContain(part);
  // The rules for several files only come along when there are several.
  expect(sent[0]).not.toContain('With among');
  expect(sent[0]).not.toContain('A dialog that comes up after');
  sent.length = 0;
  await checkDesktopAssistantAsked(provider, { said: ['delete the hard file'], step: { does: 'press Delete', app: 'p', window: 'T' }, allowed: [], among: ['Hard 2.txt', 'Hard.txt'] }, new AbortController().signal).catch(() => undefined);
  expect(sent[0]).toContain('With among');
});
