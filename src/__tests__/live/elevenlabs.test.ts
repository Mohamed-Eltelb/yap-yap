import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSocketEvent } from '../../../electron/liveSocket';
import { createDefaultProviders } from '../../services/providers/catalog';
import {
  ELEVENLABS_COMMIT_EVERY_MS,
  ELEVENLABS_LIVE_MODELS,
  startElevenLabsLive,
} from '../../services/live/elevenlabs';
import type { ProviderConfig } from '../../types/app';
import { FakeWebSocket } from './fakeWebSocket';

function makeElevenLabs(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    ...createDefaultProviders().elevenlabs,
    apiKey: 'sk_test_key',
    ...overrides,
  };
}

function createElectronSocketStub() {
  let eventCb: ((event: LiveSocketEvent) => void) | undefined;
  const sendText = vi.fn();
  const sendBinary = vi.fn();
  const close = vi.fn();
  const apiWebSocket = vi.fn(
    (
      _req: { url: string; headers?: Record<string, string>; protocols?: string[] },
      onEvent: (event: LiveSocketEvent) => void,
    ) => {
      eventCb = onEvent;
      return { sendText, sendBinary, close };
    },
  );
  return {
    apiWebSocket,
    sendText,
    sendBinary,
    close,
    emit(event: LiveSocketEvent) {
      eventCb?.(event);
    },
  };
}

describe('elevenlabs live adapter', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps models and returns undefined for scribe_v2_medical', () => {
    expect(ELEVENLABS_COMMIT_EVERY_MS).toBe(25_000);
    expect(ELEVENLABS_LIVE_MODELS.scribe_v3).toBe('scribe_v3_live');
    expect(ELEVENLABS_LIVE_MODELS.scribe_v3_live).toBe('scribe_v3_live');
    expect(ELEVENLABS_LIVE_MODELS.scribe_v2).toBe('scribe_v2_realtime');
    expect(ELEVENLABS_LIVE_MODELS.scribe_v2_realtime).toBe('scribe_v2_realtime');
    expect(ELEVENLABS_LIVE_MODELS.scribe_v2_medical).toBeUndefined();

    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    expect(startElevenLabsLive(makeElevenLabs({ sttModel: 'scribe_v2_medical' }), {})).toBeUndefined();
    expect(startElevenLabsLive(makeElevenLabs({ apiKey: '   ' }), {})).toBeUndefined();
    expect(stub.apiWebSocket).not.toHaveBeenCalled();

    const v2 = startElevenLabsLive(makeElevenLabs({ sttModel: 'scribe_v2' }), {});
    expect(v2).toBeDefined();
    expect(new URL(stub.apiWebSocket.mock.calls[0][0].url).searchParams.get('model_id')).toBe('scribe_v2_realtime');
    v2?.abort();
  });

  it('connects directly with xi-api-key header in Electron', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startElevenLabsLive(makeElevenLabs({ sttModel: 'scribe_v3' }), {});
    expect(session).toBeDefined();
    expect(session?.providerId).toBe('elevenlabs');
    expect(session?.input).toEqual({ kind: 'pcm16', sampleRate: 16000 });

    const req = stub.apiWebSocket.mock.calls[0][0];
    const url = new URL(req.url);
    expect(url.protocol).toBe('wss:');
    expect(url.host).toBe('api.elevenlabs.io');
    expect(url.pathname).toBe('/v1/speech-to-text/realtime');
    expect(url.searchParams.get('model_id')).toBe('scribe_v3_live');
    expect(url.searchParams.get('audio_format')).toBe('pcm_16000');
    expect(url.searchParams.get('commit_strategy')).toBe('manual');
    expect(url.searchParams.get('token')).toBeNull();
    expect(req.headers).toEqual({ 'xi-api-key': 'sk_test_key' });
    session?.abort();

    const localStub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: localStub.apiWebSocket,
      },
    });
    const local = startElevenLabsLive(
      makeElevenLabs({ baseUrl: 'http://localhost:8080/v1/' }),
      {},
    );
    const localUrl = new URL(localStub.apiWebSocket.mock.calls[0][0].url);
    expect(localUrl.protocol).toBe('ws:');
    expect(localUrl.host).toBe('localhost:8080');
    expect(localUrl.pathname).toBe('/v1/speech-to-text/realtime');
    local?.abort();
  });

  it('fetches single-use token in browser fallback', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    let resolveFetch!: (value: unknown) => void;
    const fetchMock = vi.fn(
      (_input: string, _init?: RequestInit) =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const session = startElevenLabsLive(makeElevenLabs(), { spokenLanguages: ['English'] })!;
    expect(session).toBeDefined();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: { 'xi-api-key': 'sk_test_key' },
    });

    // Chunks pushed before token resolves are buffered and sent once socket opens
    session.push(Int16Array.of(1, -1));

    resolveFetch({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ token: 'sutkn_123' }),
    });
    await vi.waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    const ws = FakeWebSocket.instances[0];
    const wsUrl = new URL(ws.url);
    expect(wsUrl.searchParams.get('token')).toBe('sutkn_123');
    expect(wsUrl.searchParams.get('model_id')).toBe('scribe_v3_live');

    ws.open();
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0] as string)).toEqual({
      message_type: 'input_audio_chunk',
      audio_base_64: 'AQD//w==',
      commit: false,
      sample_rate: 16000,
    });
    session.abort();

    // Token fetch failure causes finish() to reject cleanly for batch fallback
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ detail: { message: 'Invalid API key' } }),
      }),
    );
    const failedSession = startElevenLabsLive(makeElevenLabs(), {})!;
    await expect(failedSession.finish()).rejects.toThrow('Invalid API key');
  });

  it('passes language_code, secondary_languages, multilang_mode, and capped keyterms', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const single = startElevenLabsLive(makeElevenLabs({ sttModel: 'scribe_v3' }), {
      spokenLanguages: ['Arabic'],
    });
    const singleParams = new URL(stub.apiWebSocket.mock.calls[0][0].url).searchParams;
    expect(singleParams.get('language_code')).toBe('ar');
    expect(singleParams.getAll('secondary_languages')).toEqual([]);
    expect(singleParams.get('multilang_mode')).toBeNull();
    single?.abort();

    const v3Multi = startElevenLabsLive(makeElevenLabs({ sttModel: 'scribe_v3' }), {
      spokenLanguages: ['English', 'Arabic', 'Urdu'],
    });
    const v3MultiParams = new URL(stub.apiWebSocket.mock.calls[1][0].url).searchParams;
    expect(v3MultiParams.get('language_code')).toBe('en');
    expect(v3MultiParams.getAll('secondary_languages')).toEqual(['ar', 'ur']);
    expect(v3MultiParams.get('multilang_mode')).toBe('true');
    v3Multi?.abort();

    const v2Multi = startElevenLabsLive(makeElevenLabs({ sttModel: 'scribe_v2' }), {
      spokenLanguages: ['English', 'Spanish'],
    });
    const v2MultiParams = new URL(stub.apiWebSocket.mock.calls[2][0].url).searchParams;
    expect(v2MultiParams.get('language_code')).toBe('en');
    expect(v2MultiParams.getAll('secondary_languages')).toEqual(['es']);
    expect(v2MultiParams.get('multilang_mode')).toBeNull();
    v2Multi?.abort();

    const words = [
      '  ',
      'a'.repeat(51), // > 50 chars -> filtered
      'one two three four five six', // > 5 words -> filtered
      'bad<term>', // forbidden chars -> filtered
      ...Array.from({ length: 30 }, (_, i) => `${String(i).padStart(2, '0')}_${'x'.repeat(47)}`), // 50 chars each -> max 20 fit in 1000 chars
    ];
    const withTerms = startElevenLabsLive(makeElevenLabs(), {
      dictionaryWords: words,
    });
    const sentTerms = new URL(stub.apiWebSocket.mock.calls[3][0].url).searchParams.getAll('keyterms');
    expect(sentTerms).toHaveLength(20);
    expect(sentTerms.reduce((sum, t) => sum + t.length, 0)).toBeLessThanOrEqual(1000);
    withTerms?.abort();

    const manyShortTerms = Array.from({ length: 120 }, (_, i) => `t${i}`);
    const cappedCount = startElevenLabsLive(makeElevenLabs(), {
      dictionaryWords: manyShortTerms,
    });
    const countTerms = new URL(stub.apiWebSocket.mock.calls[4][0].url).searchParams.getAll('keyterms');
    expect(countTerms).toHaveLength(100);
    cappedCount?.abort();
  });

  it('sends base64 PCM chunks with all required fields', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startElevenLabsLive(makeElevenLabs(), {})!;
    stub.emit({ type: 'open' });
    session.push(Int16Array.of(1, -1));

    expect(stub.sendText).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stub.sendText.mock.calls[0][0] as string)).toEqual({
      message_type: 'input_audio_chunk',
      audio_base_64: 'AQD//w==',
      commit: false,
      sample_rate: 16000,
    });
    session.abort();
  });

  it('commits every 25 s and joins committed transcripts', async () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startElevenLabsLive(makeElevenLabs(), {})!;
    stub.emit({ type: 'open' });

    // One 26 s input chunk is split at the 25 s intermediate commit.
    session.push(new Int16Array(416_000));
    expect(stub.sendText).toHaveBeenCalledTimes(3);
    const prefix = JSON.parse(stub.sendText.mock.calls[0][0] as string);
    expect(prefix.commit).toBe(false);
    expect(Buffer.from(prefix.audio_base_64, 'base64')).toHaveLength(400_000 * 2);
    expect(JSON.parse(stub.sendText.mock.calls[1][0] as string)).toEqual({
      message_type: 'input_audio_chunk',
      audio_base_64: '',
      commit: true,
      sample_rate: 16000,
    });

    const tail = JSON.parse(stub.sendText.mock.calls[2][0] as string);
    expect(tail.commit).toBe(false);
    expect(Buffer.from(tail.audio_base_64, 'base64')).toHaveLength(16_000 * 2);

    // Partial transcripts are ignored
    stub.emit({
      type: 'message',
      data: JSON.stringify({ message_type: 'partial_transcript', text: 'fir' }),
    });

    const finishPromise = session.finish();
    expect(stub.sendText).toHaveBeenCalledTimes(4);
    expect(JSON.parse(stub.sendText.mock.calls[3][0] as string)).toEqual({
      message_type: 'input_audio_chunk',
      audio_base_64: '',
      commit: true,
      sample_rate: 16000,
    });

    stub.emit({
      type: 'message',
      data: JSON.stringify({ message_type: 'committed_transcript', text: ' first ' }),
    });
    stub.emit({
      type: 'message',
      data: JSON.stringify({ message_type: 'committed_transcript', text: ' second ' }),
    });

    await expect(finishPromise).resolves.toBe('first second');
    expect(stub.close).toHaveBeenCalledWith(1000);
  });

  it('sends only synthetic silence on a long pause and stops keepalives on resume or abort', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startElevenLabsLive(makeElevenLabs(), {})!;
    stub.emit({ type: 'open' });

    vi.useFakeTimers();
    try {
      session.pause();
      session.pause();
      session.push(Int16Array.of(10, 20));
      expect(stub.sendText).not.toHaveBeenCalled();
      vi.advanceTimersByTime(20_000);
      expect(stub.sendText).toHaveBeenCalledTimes(4);
      for (const [raw] of stub.sendText.mock.calls) {
        const chunk = JSON.parse(raw);
        expect(chunk.commit).toBe(false);
        expect(Buffer.from(chunk.audio_base_64, 'base64')).toEqual(Buffer.alloc(3200));
      }

      session.resume();
      session.push(Int16Array.of(1, -1));
      vi.advanceTimersByTime(20_000);
      expect(stub.sendText).toHaveBeenCalledTimes(5);
      session.pause();
      session.abort();
      vi.advanceTimersByTime(20_000);
      expect(stub.sendText).toHaveBeenCalledTimes(5);
    } finally {
      session.abort();
      vi.useRealTimers();
    }
  });

  it('rejects on any Scribe error message_type', async () => {
    const stub1 = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub1.apiWebSocket,
      },
    });

    const s1 = startElevenLabsLive(makeElevenLabs(), {})!;
    stub1.emit({ type: 'open' });
    stub1.emit({
      type: 'message',
      data: JSON.stringify({ message_type: 'auth_error', error: 'Authentication failed' }),
    });
    await expect(s1.finish()).rejects.toThrow('Authentication failed');

    const stub2 = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub2.apiWebSocket,
      },
    });

    const s2 = startElevenLabsLive(makeElevenLabs(), {})!;
    stub2.emit({ type: 'open' });
    s2.push(Int16Array.of(1, -1));
    const p2 = s2.finish();
    stub2.emit({
      type: 'message',
      data: JSON.stringify({
        message_type: 'insufficient_audio_activity',
        error: 'Insufficient audio activity',
      }),
    });
    await expect(p2).rejects.toThrow('Insufficient audio activity');
  });

  it('tells what it has understood so far', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', { yapyap: { isElectron: true, platform: 'win32', apiWebSocket: stub.apiWebSocket } });
    const session = startElevenLabsLive(makeElevenLabs(), {})!;
    const says = (message_type: string, text: string) => stub.emit({ type: 'message', data: JSON.stringify({ message_type, text }) });
    stub.emit({ type: 'open' });
    expect(session.soFar!()).toBe('');
    says('partial_transcript', 'Mute my');
    says('partial_transcript', 'Mute my mic.');
    expect(session.soFar!()).toBe('Mute my mic.');
    says('committed_transcript', 'Mute my mic.');
    says('partial_transcript', 'And');
    expect(session.soFar!()).toBe('Mute my mic. And');
  });

  it('resolves finish immediately when committed text already arrived with no remaining audio', async () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startElevenLabsLive(makeElevenLabs(), {})!;
    stub.emit({ type: 'open' });
    session.push(new Int16Array(400_000));
    expect(stub.sendText).toHaveBeenCalledTimes(2);

    stub.emit({
      type: 'message',
      data: JSON.stringify({ message_type: 'committed_transcript', text: 'already committed' }),
    });

    await expect(session.finish()).resolves.toBe('already committed');
    expect(stub.sendText).toHaveBeenCalledTimes(2);
    expect(stub.close).toHaveBeenCalledWith(1000);
  });

  it('handles finish and abort while browser-fallback token fetch is in flight', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    let resolveToken!: (value: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveToken = resolve;
          }),
      ),
    );

    const s1 = startElevenLabsLive(makeElevenLabs(), {})!;
    s1.push(Int16Array.of(1, -1));
    const p1 = s1.finish();

    resolveToken({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ token: 'sutkn_finish' }),
    });
    await vi.waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    expect(ws1.sent).toHaveLength(2);
    expect(JSON.parse(ws1.sent[1] as string).commit).toBe(true);
    ws1.message({ message_type: 'committed_transcript', text: 'deferred' });
    await expect(p1).resolves.toBe('deferred');

    // Aborting while token fetch is pending prevents socket creation and rejects finish
    let resolveAbortedToken!: (value: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveAbortedToken = resolve;
          }),
      ),
    );
    const s2 = startElevenLabsLive(makeElevenLabs(), {})!;
    s2.abort();
    resolveAbortedToken({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ token: 'sutkn_aborted' }),
    });
    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(1);
    await expect(s2.finish()).rejects.toThrow();
  });

  it('rejects when socket closes abnormally before or during finish', async () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const s1 = startElevenLabsLive(makeElevenLabs(), {})!;
    stub.emit({ type: 'open' });
    s1.push(Int16Array.of(1, -1));
    const p1 = s1.finish();
    stub.emit({ type: 'close', code: 1006, reason: 'lost' });
    await expect(p1).rejects.toThrow(/1006/);
  });
});
