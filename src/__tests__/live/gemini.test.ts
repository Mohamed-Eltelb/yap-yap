import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProviders } from '../../services/providers/catalog';
import {
  GEMINI_LIVE_MODEL,
  GEMINI_SILENT_TURN_GRACE_MS,
  GEMINI_TURN_ROTATE_MS,
  geminiLiveLanguageCode,
  startGeminiLive,
} from '../../services/live/gemini';
import type { ProviderConfig } from '../../types/app';
import { FakeWebSocket } from './fakeWebSocket';

function makeGemini(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    ...createDefaultProviders().gemini,
    apiKey: 'AIza-test-key',
    ...overrides,
  };
}

const english = { spokenLanguages: ['English'] };

describe('gemini live adapter', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps a single supported language and variant to its BCP-47 locale', () => {
    expect(GEMINI_LIVE_MODEL).toBe('gemini-transcribe-live-1');
    expect(GEMINI_TURN_ROTATE_MS).toBe(60_000);

    for (const [language, variant, code] of [
      ['English', 'English (UK)', 'en-GB'],
      ['Arabic', 'Arabic (Egypt)', 'ar-EG'],
      ['English', 'English (US)', 'en-US'],
      ['Spanish', 'Spanish (United States)', 'es-US'],
      ['Chinese', 'Traditional Chinese (Hong Kong)', 'yue-Hant-HK'],
      ['Portuguese', 'Portuguese (Brazil)', 'pt-BR'],
      ['French', 'French (France)', 'fr-FR'],
      ['Spanish', 'Spanish (Mexico)', 'es-419'],
      ['Chinese', 'Simplified Chinese (Mainland China)', 'cmn-Hans-CN'],
      ['Portuguese', 'Portuguese (Portugal)', 'pt-PT'],
    ]) {
      expect(geminiLiveLanguageCode({ spokenLanguages: [language], languageVariants: [variant] })).toBe(code);
    }

    for (const [language, code] of [
      ['Afrikaans', 'af-ZA'], ['Amharic', 'am-ET'], ['Dutch', 'nl-NL'], ['German', 'de-DE'],
      ['Hindi', 'hi-IN'], ['Japanese', 'ja-JP'], ['Korean', 'ko-KR'], ['Turkish', 'tr-TR'],
    ]) {
      expect(geminiLiveLanguageCode({ spokenLanguages: [language] })).toBe(code);
    }
    expect(geminiLiveLanguageCode({ spokenLanguages: ['English', 'English'] })).toBe('en-US');
  });

  it('uses the batch path without opening a socket for auto-detect, multiple languages, or unsupported locales', () => {
    for (const [language, variant] of [
      ['English', 'English (AU)'],
      ['English', 'English (CA)'],
      ['French', 'French (Canada)'],
      ['Spanish', 'Spanish (Spain)'],
      ['Chinese', 'Traditional Chinese (Taiwan)'],
    ]) {
      const options = { spokenLanguages: [language], languageVariants: [variant] };
      expect(startGeminiLive(makeGemini(), options)).toBeUndefined();
    }

    expect(startGeminiLive(makeGemini())).toBeUndefined();
    expect(startGeminiLive(makeGemini(), { spokenLanguages: [] })).toBeUndefined();
    expect(startGeminiLive(makeGemini(), { spokenLanguages: ['English', 'Arabic'] })).toBeUndefined();
    expect(startGeminiLive(makeGemini(), { spokenLanguages: ['English', 'Albanian'] })).toBeUndefined();
    expect(startGeminiLive(makeGemini({ apiKey: '   ' }), english)).toBeUndefined();
    expect(startGeminiLive(makeGemini(), { spokenLanguages: ['Urdu'] })).toBeUndefined();
    expect(startGeminiLive(makeGemini(), { spokenLanguages: ['Albanian'] })).toBeUndefined();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('connects to BidiGenerateContent at origin without /v1beta path prefix', () => {
    const session = startGeminiLive(
      makeGemini({
        apiKey: 'AIza+key/1',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      }),
      english,
    );
    expect(session).toBeDefined();
    expect(session?.providerId).toBe('gemini');
    expect(session?.input).toEqual({ kind: 'pcm16', sampleRate: 16_000 });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const url = new URL(FakeWebSocket.instances[0].url);
    expect(url.protocol).toBe('wss:');
    expect(url.host).toBe('generativelanguage.googleapis.com');
    expect(url.pathname).toBe(
      '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    );
    expect(url.searchParams.get('key')).toBe('AIza+key/1');

    session?.abort();
  });

  it('sends setup first and buffers audio until setupComplete', () => {
    const session = startGeminiLive(makeGemini(), {
      spokenLanguages: ['English'],
      languageVariants: ['English (US)'],
    })!;
    const ws = FakeWebSocket.instances[0];
    ws.open();

    expect(ws.sent).toHaveLength(1);
    const setupMsg = JSON.parse(ws.sent[0] as string);
    expect(setupMsg.setup.model).toBe('models/gemini-transcribe-live-1');
    expect(setupMsg.setup.generationConfig).toEqual({ responseModalities: ['TEXT'] });
    expect(setupMsg.setup.realtimeInputConfig).toEqual({
      automaticActivityDetection: { disabled: true },
      activityHandling: 'NO_INTERRUPTION',
    });

    const chunk = Int16Array.of(1, -1);
    session.push(chunk);
    // Mutating caller's buffer must not affect buffered copy
    chunk[0] = 999;

    // Audio must remain buffered until setupComplete arrives
    expect(ws.sent).toHaveLength(1);

    ws.message({ setupComplete: {} });
    expect(ws.sent).toHaveLength(3);
    expect(JSON.parse(ws.sent[1] as string)).toEqual({ realtimeInput: { activityStart: {} } });
    expect(JSON.parse(ws.sent[2] as string)).toEqual({
      realtimeInput: {
        audio: {
          data: 'AQD//w==',
          mimeType: 'audio/pcm;rate=16000',
        },
      },
    });

    session.abort();
  });

  it('authenticates the Electron socket with a header', () => {
    const apiWebSocket = vi.fn(() => ({ sendText: vi.fn(), sendBinary: vi.fn(), close: vi.fn() }));
    vi.stubGlobal('window', { yapyap: { apiWebSocket } });

    const session = startGeminiLive(makeGemini({ apiKey: 'test-key' }), english)!;
    expect(apiWebSocket).toHaveBeenCalledWith({
      url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
      headers: { 'x-goog-api-key': 'test-key' },
    }, expect.any(Function));
    session.abort();
  });

  it('includes mode VERBATIM and customVocabulary in setup', () => {
    const words = Array.from({ length: 1005 }, (_, i) => `term_${i}`);
    const session = startGeminiLive(makeGemini(), {
      spokenLanguages: ['English'],
      languageVariants: ['English (UK)'],
      dictionaryWords: ['  ', ...words],
    })!;
    const ws = FakeWebSocket.instances[0];
    ws.open();

    const setupMsg = JSON.parse(ws.sent[0] as string);
    expect(setupMsg).toEqual({
      setup: {
        model: 'models/gemini-transcribe-live-1',
        generationConfig: { responseModalities: ['TEXT'] },
        realtimeInputConfig: {
          automaticActivityDetection: { disabled: true },
          activityHandling: 'NO_INTERRUPTION',
        },
        inputAudioTranscription: {
          mode: 'VERBATIM',
          languageCodes: ['en-GB'],
          customVocabulary: words.slice(0, 1000),
        },
      },
    });
    expect(setupMsg.setup.inputAudioTranscription.customVocabulary).toHaveLength(1000);

    session.abort();
  });

  it('ends the active turn on pause and starts a new one on resume', async () => {
    const session = startGeminiLive(makeGemini(), english)!;
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message({ setupComplete: {} });

    session.push(Int16Array.of(1, -1));
    session.pause();
    // Duplicate pause or push while paused must not send extra frames
    session.pause();
    session.push(Int16Array.of(2, 3));

    expect(ws.sent.slice(1).map((raw) => JSON.parse(raw as string))).toEqual([
      { realtimeInput: { activityStart: {} } },
      { realtimeInput: { audio: { data: 'AQD//w==', mimeType: 'audio/pcm;rate=16000' } } },
      { realtimeInput: { activityEnd: {} } },
    ]);

    ws.message({
      serverContent: {
        interimInputTranscription: { text: 'ignored interim' },
      },
    });
    ws.message({
      serverContent: {
        inputTranscription: { text: 'first turn' },
        turnComplete: true,
      },
    });

    session.resume();
    session.push(Int16Array.of(4, 5));
    const finishPromise = session.finish();

    expect(ws.sent.slice(4).map((raw) => JSON.parse(raw as string))).toEqual([
      { realtimeInput: { activityStart: {} } },
      { realtimeInput: { audio: { data: 'BAAFAA==', mimeType: 'audio/pcm;rate=16000' } } },
      { realtimeInput: { activityEnd: {} } },
    ]);

    ws.message({
      serverContent: {
        inputTranscription: { text: 'second turn' },
        turnComplete: true,
      },
    });

    await expect(finishPromise).resolves.toBe('first turn second turn');
    expect(ws.closeCalls).toContainEqual({ code: 1000, reason: undefined });
  });

  it('finishes on generationComplete alone and decodes binary transcript frames', async () => {
    const session = startGeminiLive(makeGemini(), english)!;
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message({ setupComplete: {} });

    session.push(Int16Array.of(1, -1));
    const finishPromise = session.finish();

    expect(JSON.parse(ws.sent[ws.sent.length - 1] as string)).toEqual({
      realtimeInput: { activityEnd: {} },
    });

    const encodeBinary = (obj: unknown) => new TextEncoder().encode(JSON.stringify(obj)).buffer;
    ws.message(
      encodeBinary({
        serverContent: {
          inputTranscription: { text: 'Hello ' },
        },
      }),
    );
    ws.message(
      encodeBinary({
        serverContent: {
          inputTranscription: { text: 'Gemini' },
        },
      }),
    );
    ws.message({ serverContent: { generationComplete: true } });

    await expect(finishPromise).resolves.toBe('Hello Gemini');
    expect(ws.closeCalls).toContainEqual({ code: 1000, reason: undefined });
  });

  it('waits for the final input transcript when turn completion arrives first', async () => {
    const session = startGeminiLive(makeGemini(), english)!;
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message({ setupComplete: {} });

    session.push(Int16Array.of(1));
    session.pause();
    ws.message({ serverContent: { inputTranscription: { text: 'first turn' }, generationComplete: true } });
    session.resume();
    session.push(Int16Array.of(2));
    const finish = session.finish();
    ws.message({ serverContent: { generationComplete: true } });
    expect(ws.closeCalls).toHaveLength(0);
    ws.message({ serverContent: { inputTranscription: { text: 'last turn' } } });
    await expect(finish).resolves.toBe('first turn last turn');
  });

  it('completes a silent turn after a grace period instead of stalling later audio', async () => {
    vi.useFakeTimers();
    try {
      const session = startGeminiLive(makeGemini(), english)!;
      const ws = FakeWebSocket.instances[0];
      ws.open();
      ws.message({ setupComplete: {} });

      session.push(Int16Array.of(0, 0));
      session.pause();
      // A turn with only silence completes without any input transcription.
      ws.message({ serverContent: { generationComplete: true } });
      session.resume();
      session.push(Int16Array.of(4, 5));
      const starts = () => ws.sent.slice(1).filter((raw) => JSON.parse(raw as string).realtimeInput?.activityStart);
      expect(starts()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(GEMINI_SILENT_TURN_GRACE_MS);
      expect(starts()).toHaveLength(2);

      const finish = session.finish();
      ws.message({ serverContent: { inputTranscription: { text: 'after the pause' }, generationComplete: true } });
      await expect(finish).resolves.toBe('after the pause');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps late text from a turn when it arrives within the grace period', async () => {
    vi.useFakeTimers();
    try {
      const session = startGeminiLive(makeGemini(), english)!;
      const ws = FakeWebSocket.instances[0];
      ws.open();
      ws.message({ setupComplete: {} });

      session.push(Int16Array.of(1));
      const finish = session.finish();
      ws.message({ serverContent: { generationComplete: true } });
      await vi.advanceTimersByTimeAsync(GEMINI_SILENT_TURN_GRACE_MS - 1);
      ws.message({ serverContent: { inputTranscription: { text: 'late words' } } });
      await expect(finish).resolves.toBe('late words');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rotates turns every 60 s (960,000 samples) and waits for setupComplete on finish with buffered audio', async () => {
    const session = startGeminiLive(makeGemini(), english)!;
    const ws = FakeWebSocket.instances[0];
    ws.open();

    // 61 s at 16 kHz = 976,000 samples -> turn 1 (960,000) + turn 2 (16,000)
    session.push(new Int16Array(976_000));
    const finishPromise = session.finish();

    // Still waiting on setupComplete
    expect(ws.sent).toHaveLength(1);

    ws.message({ setupComplete: {} });
    const messages = () => ws.sent.slice(1).map((raw) => JSON.parse(raw as string).realtimeInput);
    expect(messages().filter((input) => input.activityStart)).toHaveLength(1);
    expect(messages().filter((input) => input.activityEnd)).toHaveLength(1);

    ws.message({ serverContent: { generationComplete: true } });
    expect(messages().filter((input) => input.activityStart)).toHaveLength(1);
    ws.message({ serverContent: { inputTranscription: { text: 'part one' } } });
    expect(messages().filter((input) => input.activityStart)).toHaveLength(2);
    expect(messages().filter((input) => input.activityEnd)).toHaveLength(2);
    ws.message({ serverContent: { turnComplete: true } });
    expect(ws.closeCalls).toHaveLength(0);
    ws.message({
      serverContent: {
        inputTranscription: { text: 'part two' },
        generationComplete: true,
      },
    });

    await expect(finishPromise).resolves.toBe('part one part two');
  });

  it('resolves empty string and closes cleanly on finish when no audio was sent', async () => {
    const session = startGeminiLive(makeGemini(), english)!;
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message({ setupComplete: {} });

    await expect(session.finish()).resolves.toBe('');
    expect(ws.sent).toHaveLength(1); // only setup
    expect(ws.closeCalls).toContainEqual({ code: 1000, reason: undefined });
  });

  it('rejects an interrupted turn after an earlier turn completed', async () => {
    const session = startGeminiLive(makeGemini(), english)!;
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message({ setupComplete: {} });
    session.push(new Int16Array(976_000));
    const finished = session.finish();

    ws.message({ serverContent: { inputTranscription: { text: 'first turn' }, generationComplete: true } });
    ws.message({ serverContent: { interrupted: true } });
    ws.message({ serverContent: { turnComplete: true } });

    await expect(finished).rejects.toThrow(/interrupted/i);
  });

  it('rejects on close before setupComplete, on unfinished close, and on goAway before finish', async () => {
    const s1 = startGeminiLive(makeGemini(), english)!;
    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    ws1.close(1000);
    await expect(s1.finish()).rejects.toThrow(/setup/i);

    const s2 = startGeminiLive(makeGemini(), english)!;
    const ws2 = FakeWebSocket.instances[1];
    ws2.open();
    ws2.message({ setupComplete: {} });
    s2.push(Int16Array.of(1, -1));
    ws2.message({ goAway: { timeLeft: '5s' } });
    await expect(s2.finish()).rejects.toThrow(/goAway/i);

    const s3 = startGeminiLive(makeGemini(), english)!;
    const ws3 = FakeWebSocket.instances[2];
    ws3.open();
    ws3.message({ setupComplete: {} });
    s3.push(Int16Array.of(1, -1));
    const p3 = s3.finish();
    ws3.close(1006);
    await expect(p3).rejects.toThrow(/closed/i);
  });
});
