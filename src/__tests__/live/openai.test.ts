import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSocketEvent } from '../../../electron/liveSocket';
import { createDefaultProviders } from '../../services/providers/catalog';
import { OPENAI_COMMIT_EVERY_MS, startOpenAiLive } from '../../services/live/openai';
import type { ProviderConfig } from '../../types/app';
import { FakeWebSocket } from './fakeWebSocket';

function makeOpenAi(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    ...createDefaultProviders().openai,
    apiKey: 'sk-test-key',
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

describe('openai live adapter', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects unsupported models, missing key, and non-openai custom provider', () => {
    expect(OPENAI_COMMIT_EVERY_MS).toBe(60_000);

    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    expect(startOpenAiLive(makeOpenAi({ apiKey: '   ' }), {})).toBeUndefined();
    expect(startOpenAiLive(makeOpenAi({ sttModel: 'whisper-large-v3' }), {})).toBeUndefined();
    expect(
      startOpenAiLive(
        { ...createDefaultProviders().custom, apiKey: 'sk-custom', sttModel: 'gpt-transcribe' },
        {},
      ),
    ).toBeUndefined();
    expect(stub.apiWebSocket).not.toHaveBeenCalled();
  });

  it('reports uncommitted audio as pending until finish commits it', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', { yapyap: { isElectron: true, platform: 'win32', apiWebSocket: stub.apiWebSocket } });

    const session = startOpenAiLive(makeOpenAi(), {})!;
    stub.emit({ type: 'open' });
    session.push(new Int16Array(36_000));
    expect(session.pendingAudioMs?.()).toBe(1_500);
    session.finish().catch(() => {});
    expect(session.pendingAudioMs?.()).toBe(0);
    session.abort();
  });

  it('connects to OpenAI Realtime without model in URL and sends Bearer header in Electron', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi({ sttModel: 'gpt-live-transcribe' }), {});
    expect(session).toBeDefined();
    expect(session?.providerId).toBe('openai');
    expect(session?.input).toEqual({ kind: 'pcm16', sampleRate: 24_000 });

    const req = stub.apiWebSocket.mock.calls[0][0];
    const url = new URL(req.url);
    expect(url.protocol).toBe('wss:');
    expect(url.host).toBe('api.openai.com');
    expect(url.pathname).toBe('/v1/realtime');
    expect(url.searchParams.get('intent')).toBe('transcription');
    expect(url.searchParams.get('model')).toBeNull();
    expect(req.headers).toEqual({ Authorization: 'Bearer sk-test-key' });
    session?.abort();
  });

  it.each(['gpt-transcribe', 'gpt-live-transcribe'])('configures documented realtime input for %s', (model) => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi({ sttModel: model }), {
      spokenLanguages: ['English', 'Arabic'],
      dictionaryWords: ['Yap Yap', 'bad<tag>\nline', '<>\r\n'],
    })!;

    stub.emit({ type: 'open' });
    expect(stub.sendText).toHaveBeenCalledTimes(1);

    const first = JSON.parse(stub.sendText.mock.calls[0][0] as string);
    expect(first).toEqual({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: {
              model,
              languages: ['ar', 'en'],
              keywords: ['Yap Yap', 'badtag line'],
            },
            turn_detection: null,
          },
        },
      },
    });
    expect(first.session.audio.input.transcription.language).toBeUndefined();
    session.abort();
  });

  it('uses singular language and prompt for legacy gpt-4o-transcribe', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi({ sttModel: 'gpt-4o-transcribe' }), {
      spokenLanguages: ['Arabic'],
      dictionaryWords: ['Yap Yap', 'Typeless'],
    })!;

    stub.emit({ type: 'open' });
    const first = JSON.parse(stub.sendText.mock.calls[0][0] as string);
    expect(first.session.audio.input.transcription).toEqual({
      model: 'gpt-4o-transcribe',
      language: 'ar',
      prompt: 'Yap Yap, Typeless',
    });
    expect(first.session.audio.input.transcription.languages).toBeUndefined();
    expect(first.session.audio.input.transcription.keywords).toBeUndefined();
    session.abort();
  });

  it('appends base64 PCM audio and commits on finish', async () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi({ sttModel: 'gpt-transcribe' }), {})!;
    stub.emit({ type: 'open' });

    session.push(Int16Array.of(1, -1));
    expect(stub.sendText).toHaveBeenCalledTimes(2);
    expect(JSON.parse(stub.sendText.mock.calls[1][0] as string)).toEqual({
      type: 'input_audio_buffer.append',
      audio: 'AQD//w==',
    });

    const finishPromise = session.finish();
    expect(stub.sendText).toHaveBeenCalledTimes(4);
    const padding = JSON.parse(stub.sendText.mock.calls[2][0] as string);
    expect(padding.type).toBe('input_audio_buffer.append');
    expect(Buffer.from(padding.audio, 'base64')).toEqual(Buffer.alloc((2400 - 2) * 2));
    expect(JSON.parse(stub.sendText.mock.calls[3][0] as string)).toEqual({
      type: 'input_audio_buffer.commit',
    });

    stub.emit({
      type: 'message',
      data: JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item_1' }),
    });
    stub.emit({
      type: 'message',
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_1',
        transcript: '  Hello OpenAI  ',
      }),
    });

    await expect(finishPromise).resolves.toBe('Hello OpenAI');
    expect(stub.close).toHaveBeenCalledWith(1000);
  });

  it('commits every 60 s of audio and joins in commit order', async () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi({ sttModel: 'gpt-live-transcribe' }), {})!;
    stub.emit({ type: 'open' });

    // Push 61 s (1_464_000 samples) at 24 kHz -> 60 s intermediate commit + 1 s remaining
    session.push(new Int16Array(1_464_000));
    const finishPromise = session.finish();

    const sentTypes = stub.sendText.mock.calls.map(([raw]) => JSON.parse(raw as string).type);
    expect(sentTypes.filter((t) => t === 'input_audio_buffer.commit')).toHaveLength(2);

    // The predecessor establishes order even when both acknowledgements and results arrive out of order.
    stub.emit({
      type: 'message',
      data: JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item_2', previous_item_id: 'item_1' }),
    });
    stub.emit({
      type: 'message',
      data: JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item_1', previous_item_id: null }),
    });
    stub.emit({
      type: 'message',
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_2',
        transcript: 'second',
      }),
    });
    stub.emit({
      type: 'message',
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_1',
        transcript: 'first',
      }),
    });

    await expect(finishPromise).resolves.toBe('first second');
    expect(stub.close).toHaveBeenCalledWith(1000);
  });

  it('does not commit an empty buffer on finish', async () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi({ sttModel: 'gpt-transcribe' }), {})!;
    stub.emit({ type: 'open' });

    // Exactly 60 s empties the buffer via periodic commit
    session.push(new Int16Array(1_440_000));
    expect(stub.sendText).toHaveBeenCalledTimes(3); // session.update, append, commit

    stub.emit({
      type: 'message',
      data: JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item_1' }),
    });

    const finishPromise = session.finish();
    // Must not send an extra empty commit
    expect(stub.sendText).toHaveBeenCalledTimes(3);

    stub.emit({
      type: 'message',
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_1',
        transcript: 'exact minute',
      }),
    });

    await expect(finishPromise).resolves.toBe('exact minute');
    expect(stub.close).toHaveBeenCalledWith(1000);
  });

  it('rejects on error and on input_audio_transcription.failed', async () => {
    const stub1 = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub1.apiWebSocket,
      },
    });

    const s1 = startOpenAiLive(makeOpenAi(), {})!;
    stub1.emit({ type: 'open' });
    stub1.emit({
      type: 'message',
      data: JSON.stringify({ type: 'error', error: { message: 'Invalid session' } }),
    });
    await expect(s1.finish()).rejects.toThrow('Invalid session');

    const stub2 = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub2.apiWebSocket,
      },
    });

    const s2 = startOpenAiLive(makeOpenAi(), {})!;
    stub2.emit({ type: 'open' });
    s2.push(Int16Array.of(1, -1));
    const p2 = s2.finish();
    stub2.emit({
      type: 'message',
      data: JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'item_1' }),
    });
    stub2.emit({
      type: 'message',
      data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.failed',
        item_id: 'item_1',
        error: { message: 'Audio could not be transcribed' },
      }),
    });
    await expect(p2).rejects.toThrow('Audio could not be transcribed');
  });

  it('drops frames while paused', () => {
    const stub = createElectronSocketStub();
    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket: stub.apiWebSocket,
      },
    });

    const session = startOpenAiLive(makeOpenAi(), {})!;
    stub.emit({ type: 'open' });
    session.pause();
    session.push(Int16Array.of(10, 20));
    expect(stub.sendText).toHaveBeenCalledTimes(1); // only session.update

    session.resume();
    session.push(Int16Array.of(1, -1));
    expect(stub.sendText).toHaveBeenCalledTimes(2);
    session.abort();
  });

  it('fetches ephemeral client secret in browser fallback and flushes buffered audio after session.update', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    let resolveSecret!: (value: unknown) => void;
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<unknown>>(
      () =>
        new Promise((resolve) => {
          resolveSecret = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const session = startOpenAiLive(makeOpenAi({ sttModel: 'gpt-live-transcribe' }), {})!;
    session.push(Int16Array.of(1, -1));
    const finishPromise = session.finish();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [secretUrl, secretInit] = fetchMock.mock.calls[0];
    expect(secretUrl).toBe('https://api.openai.com/v1/realtime/client_secrets');
    expect(secretInit.method).toBe('POST');
    expect(JSON.parse(secretInit.body as string)).toEqual({
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            transcription: { model: 'gpt-live-transcribe' },
            turn_detection: null,
          },
        },
      },
    });

    resolveSecret({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ value: 'ek_test_secret' }),
    });

    await vi.waitFor(() => {
      expect(FakeWebSocket.instances).toHaveLength(1);
    });
    const ws = FakeWebSocket.instances[0];
    expect(ws.protocols).toEqual(['realtime', 'openai-insecure-api-key.ek_test_secret']);
    ws.open();

    const sentTypes = ws.sent.map((raw) => JSON.parse(raw as string).type);
    expect(sentTypes).toEqual([
      'session.update',
      'input_audio_buffer.append',
      'input_audio_buffer.append',
      'input_audio_buffer.commit',
    ]);

    ws.message({ type: 'input_audio_buffer.committed', item_id: 'item_1' });
    ws.message({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'item_1',
      transcript: 'browser fallback',
    });

    await expect(finishPromise).resolves.toBe('browser fallback');
  });

  it('rejects finish when aborted while browser-fallback client secret fetch is pending', async () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    let resolveSecret!: (value: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveSecret = resolve;
          }),
      ),
    );

    const session = startOpenAiLive(makeOpenAi(), {})!;
    session.abort();
    resolveSecret({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ value: 'ek_aborted' }),
    });
    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(0);
    await expect(session.finish()).rejects.toThrow();
  });
});
