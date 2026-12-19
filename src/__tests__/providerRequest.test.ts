import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { cancelProviderRequest, runProviderRequest } from '../../electron/providerRequest';
import { nextDesktopAssistantAgentStep } from '../services/providers/engine';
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
