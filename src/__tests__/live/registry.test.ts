import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProviders } from '../../services/providers/catalog';
import { startLiveTranscription, supportsLiveTranscription } from '../../services/live';
import { FakeWebSocket } from './fakeWebSocket';

describe('live transcription registry', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports supportsLiveTranscription for deepgram, elevenlabs, gemini, and openai rules and false for unsupported providers', () => {
    const providers = createDefaultProviders();
    for (const provider of Object.values(providers)) {
      provider.apiKey = 'test-key';
    }

    expect(supportsLiveTranscription(providers.deepgram)).toBe(true);
    expect(supportsLiveTranscription({ ...providers.deepgram, sttModel: 'nova-2' }, {})).toBe(false);
    expect(
      supportsLiveTranscription({ ...providers.deepgram, sttModel: 'nova-2' }, { spokenLanguages: ['English'] }),
    ).toBe(true);

    expect(supportsLiveTranscription(providers.elevenlabs)).toBe(true);
    expect(supportsLiveTranscription({ ...providers.elevenlabs, sttModel: 'scribe_v2' })).toBe(true);
    expect(supportsLiveTranscription({ ...providers.elevenlabs, sttModel: 'scribe_v2_medical' })).toBe(false);

    expect(supportsLiveTranscription(providers.gemini)).toBe(false);
    expect(supportsLiveTranscription(providers.gemini, { spokenLanguages: ['English', 'Arabic'] })).toBe(false);
    expect(supportsLiveTranscription(providers.gemini, { spokenLanguages: ['English'] })).toBe(true);
    expect(supportsLiveTranscription(providers.gemini, { spokenLanguages: ['Albanian'] })).toBe(false);
    expect(supportsLiveTranscription(providers.gemini, { spokenLanguages: ['Urdu'] })).toBe(false);

    expect(supportsLiveTranscription(providers.openai)).toBe(true);
    expect(supportsLiveTranscription({ ...providers.openai, sttModel: 'gpt-live-transcribe' })).toBe(true);
    expect(supportsLiveTranscription({ ...providers.openai, sttModel: 'gpt-4o-transcribe' })).toBe(true);
    expect(supportsLiveTranscription({ ...providers.openai, sttModel: 'gpt-4o-mini-transcribe' })).toBe(true);
    expect(supportsLiveTranscription({ ...providers.openai, sttModel: 'whisper-1' })).toBe(true);
    expect(supportsLiveTranscription({ ...providers.openai, sttModel: 'whisper-large-v3' })).toBe(false);

    expect(supportsLiveTranscription(providers.groq)).toBe(false);
    expect(supportsLiveTranscription(providers.custom)).toBe(false);
    expect(supportsLiveTranscription({ ...providers.custom, sttModel: 'gpt-transcribe' })).toBe(false);
    expect(supportsLiveTranscription(providers.anthropic)).toBe(false);
  });

  it('starts deepgram, elevenlabs, gemini, and openai when configured and returns undefined for unsupported providers or missing keys', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ token: 'sutkn_registry', value: 'ek_registry' }),
      }),
    );
    const providers = createDefaultProviders();

    expect(startLiveTranscription({ ...providers.groq, apiKey: 'gsk_test' }, {})).toBeUndefined();
    expect(startLiveTranscription({ ...providers.custom, apiKey: 'custom_test' }, {})).toBeUndefined();
    expect(
      startLiveTranscription({ ...providers.deepgram, apiKey: 'dg_test', sttModel: 'nova-2' }, {}),
    ).toBeUndefined();
    expect(
      startLiveTranscription({ ...providers.elevenlabs, apiKey: 'sk_test', sttModel: 'scribe_v2_medical' }, {}),
    ).toBeUndefined();
    expect(
      startLiveTranscription({ ...providers.gemini, apiKey: 'AIza_test' }, { spokenLanguages: ['Urdu'] }),
    ).toBeUndefined();
    expect(
      startLiveTranscription({ ...providers.gemini, apiKey: 'AIza_test' }, { spokenLanguages: ['Albanian'] }),
    ).toBeUndefined();
    expect(
      startLiveTranscription({ ...providers.openai, apiKey: 'sk-test', sttModel: 'whisper-large-v3' }, {}),
    ).toBeUndefined();

    for (const provider of Object.values(providers)) {
      expect(startLiveTranscription({ ...provider, apiKey: '   ' }, {})).toBeUndefined();
      if (
        provider.id !== 'deepgram' &&
        provider.id !== 'elevenlabs' &&
        provider.id !== 'gemini' &&
        provider.id !== 'openai'
      ) {
        expect(startLiveTranscription({ ...provider, apiKey: 'test-key' }, {})).toBeUndefined();
      }
    }

    const dgSession = startLiveTranscription({ ...providers.deepgram, apiKey: 'dg_test' }, {});
    expect(dgSession).toBeDefined();
    expect(dgSession?.providerId).toBe('deepgram');
    expect(dgSession?.input).toEqual({ kind: 'container' });
    dgSession?.abort();

    const elSession = startLiveTranscription({ ...providers.elevenlabs, apiKey: 'sk_test' }, {});
    expect(elSession).toBeDefined();
    expect(elSession?.providerId).toBe('elevenlabs');
    expect(elSession?.input).toEqual({ kind: 'pcm16', sampleRate: 16000 });
    elSession?.abort();

    const geminiSession = startLiveTranscription({ ...providers.gemini, apiKey: 'AIza_test' }, { spokenLanguages: ['English'] });
    expect(geminiSession).toBeDefined();
    expect(geminiSession?.providerId).toBe('gemini');
    expect(geminiSession?.input).toEqual({ kind: 'pcm16', sampleRate: 16000 });
    geminiSession?.abort();

    const oaiSession = startLiveTranscription({ ...providers.openai, apiKey: 'sk-test' }, {});
    expect(oaiSession).toBeDefined();
    expect(oaiSession?.providerId).toBe('openai');
    expect(oaiSession?.input).toEqual({ kind: 'pcm16', sampleRate: 24000 });
    oaiSession?.abort();
  });
});
