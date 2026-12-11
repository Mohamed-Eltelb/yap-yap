import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSocketEvent } from '../../../electron/liveSocket';
import { createDefaultProviders } from '../../services/providers/catalog';
import { deepgramLiveQuery, startDeepgramLive } from '../../services/live/deepgram';
import type { ProviderConfig } from '../../types/app';
import { FakeWebSocket } from './fakeWebSocket';

function makeDeepgram(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    ...createDefaultProviders().deepgram,
    apiKey: 'dg_test_key',
    ...overrides,
  };
}

describe('deepgram live adapter', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('builds streaming query without encoding, sample_rate, or detect_language', () => {
    const single = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-3' }), { spokenLanguages: ['Arabic'] }),
    );
    expect(single.get('model')).toBe('nova-3');
    expect(single.get('smart_format')).toBe('true');
    expect(single.get('punctuate')).toBe('true');
    expect(single.get('language')).toBe('ar');
    expect(single.get('encoding')).toBeNull();
    expect(single.get('sample_rate')).toBeNull();
    expect(single.get('detect_language')).toBeNull();

    const multi = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-3' }), {
        spokenLanguages: ['English', 'Arabic', 'Urdu'],
      }),
    );
    expect(multi.get('language')).toBe('multi');
    expect(multi.getAll('language_hint')).toEqual(['ar', 'en']);

    const autoDetect = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-3' }), { spokenLanguages: [] }),
    );
    expect(autoDetect.get('language')).toBe('multi');
    expect(autoDetect.getAll('language_hint')).toEqual([]);

    const medical = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-3-medical' }), {
        spokenLanguages: ['English', 'Arabic'],
      }),
    );
    expect(medical.get('language')).toBe('multi');
    expect(medical.getAll('language_hint')).toEqual([]);

    const pharma = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-3-pharma' }), {
        spokenLanguages: ['English', 'Arabic'],
      }),
    );
    expect(pharma.get('language')).toBeNull();
    expect(pharma.getAll('language_hint')).toEqual([]);

    const words = Array.from({ length: 25 }, (_, i) => `term${i + 1}`);
    const nova3Terms = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-3' }), {
        spokenLanguages: ['English'],
        dictionaryWords: words,
      }),
    );
    expect(nova3Terms.getAll('keyterm')).toHaveLength(20);
    expect(nova3Terms.getAll('keywords')).toEqual([]);

    const nova2Single = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-2' }), {
        spokenLanguages: ['French'],
        dictionaryWords: ['Yap Yap'],
      }),
    );
    expect(nova2Single.get('language')).toBe('fr');
    expect(nova2Single.getAll('keywords')).toEqual(['Yap Yap']);
    expect(nova2Single.getAll('keyterm')).toEqual([]);

    const nova2EnEs = new URLSearchParams(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-2' }), {
        spokenLanguages: ['English', 'Spanish'],
      }),
    );
    expect(nova2EnEs.get('language')).toBe('multi');

    expect(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-2' }), { spokenLanguages: [] }),
    ).toBeUndefined();
    expect(
      deepgramLiveQuery(makeDeepgram({ sttModel: 'nova-2' }), {
        spokenLanguages: ['English', 'Arabic'],
      }),
    ).toBeUndefined();
  });

  it('connects with Authorization Token header in Electron and token subprotocol in browser, with transformed baseUrl', () => {
    const apiWebSocket = vi.fn(
      (
        _req: { url: string; headers?: Record<string, string>; protocols?: string[] },
        _onEvent: (event: LiveSocketEvent) => void,
      ) => ({
        sendText: vi.fn(),
        sendBinary: vi.fn(),
        close: vi.fn(),
      }),
    );

    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket,
      },
    });

    const session = startDeepgramLive(
      makeDeepgram({ baseUrl: 'https://proxy.example.com/dg/v1/' }),
      { spokenLanguages: ['English'] },
    );
    expect(session).toBeDefined();
    expect(session?.providerId).toBe('deepgram');
    expect(session?.input).toEqual({ kind: 'container' });

    const req = apiWebSocket.mock.calls[0][0];
    expect(req.url).toMatch(/^wss:\/\/proxy\.example\.com\/dg\/v1\/listen\?/);
    expect(req.headers).toEqual({ Authorization: 'Token dg_test_key' });
    expect(req.protocols).toBeUndefined();

    session?.abort();

    vi.stubGlobal('window', undefined);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const localSession = startDeepgramLive(
      makeDeepgram({ baseUrl: 'http://localhost:8080/v1/' }),
      { spokenLanguages: ['English'] },
    );
    expect(localSession).toBeDefined();
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toMatch(/^ws:\/\/localhost:8080\/v1\/listen\?/);
    expect(ws.protocols).toEqual(['token', 'dg_test_key']);
    localSession?.abort();
  });

  it('sends KeepAlive every 4 s while paused and stops on resume', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const session = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws = FakeWebSocket.instances[0];
    ws.open();

    session.pause();
    session.pause();
    await vi.advanceTimersByTimeAsync(8500);
    expect(ws.sent).toEqual(['{"type":"KeepAlive"}', '{"type":"KeepAlive"}']);

    session.resume();
    await vi.advanceTimersByTimeAsync(10000);
    expect(ws.sent).toHaveLength(2);

    session.abort();
  });

  it('finish sends CloseStream, joins final Results, and resolves on Metadata or clean close', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const session = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws = FakeWebSocket.instances[0];
    ws.open();

    session.push(new Blob([new Uint8Array([1, 2, 3])]));
    await vi.waitFor(() => {
      expect(ws.sent).toHaveLength(1);
    });
    expect(ws.sent[0]).toEqual(new Uint8Array([1, 2, 3]));

    // Interim and empty results must be ignored; early Metadata before finish must not resolve early
    ws.message({ type: 'Metadata', request_id: 'early' });
    ws.message({
      type: 'Results',
      is_final: false,
      channel: { alternatives: [{ transcript: 'hel' }] },
    });
    ws.message({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: '   ' }] },
    });
    ws.message({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'hello' }] },
    });

    const finishPromise = session.finish();
    expect(ws.sent.at(-1)).toBe('{"type":"CloseStream"}');

    ws.message({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'world' }] },
    });
    ws.message({ type: 'Metadata', request_id: 'final' });

    await expect(finishPromise).resolves.toBe('hello world');
    expect(ws.closeCalls).toHaveLength(1);
    expect(ws.closeCalls[0].code).toBe(1000);

    // Also resolves on clean close (code 1000) without Metadata
    const session2 = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws2 = FakeWebSocket.instances[1];
    ws2.open();
    ws2.message({
      type: 'Results',
      is_final: true,
      channel: { alternatives: [{ transcript: 'clean close' }] },
    });
    const finishPromise2 = session2.finish();
    ws2.close(1000);
    await expect(finishPromise2).resolves.toBe('clean close');
  });

  it('rejects when the socket closes abnormally before or during finish', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    // Abnormal close during finish
    const s1 = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    const p1 = s1.finish();
    ws1.message({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'partial capture' }] } });
    ws1.message({ type: 'Metadata', sha256: 'incomplete' });
    ws1.close(1011);
    await expect(p1).rejects.toThrow();

    // Abnormal close before finish
    const s2 = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws2 = FakeWebSocket.instances[1];
    ws2.open();
    ws2.close(1011);
    await Promise.resolve();
    await expect(s2.finish()).rejects.toThrow();
  });

  it('rejects when the handshake never opens', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const s1 = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws1 = FakeWebSocket.instances[0];
    ws1.close(1006);
    await Promise.resolve();
    await expect(s1.finish()).rejects.toThrow();

    const s2 = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws2 = FakeWebSocket.instances[1];
    const p2 = s2.finish();
    ws2.close(1006);
    await expect(p2).rejects.toThrow();
  });

  it('abort closes once, clears KeepAlive timer, and ignores later pushes', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const session = startDeepgramLive(makeDeepgram(), { spokenLanguages: ['English'] })!;
    const ws = FakeWebSocket.instances[0];
    ws.open();

    session.pause();
    session.abort();
    session.abort();

    expect(ws.closeCalls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10000);
    expect(ws.sent).toEqual([]);

    session.push(new Blob([new Uint8Array([9, 9])]));
    await vi.advanceTimersByTimeAsync(20);
    expect(ws.sent).toEqual([]);

    await expect(session.finish()).rejects.toThrow();
  });
});
