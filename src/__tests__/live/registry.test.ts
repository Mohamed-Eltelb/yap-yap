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

  it('reports supportsLiveTranscription for deepgram rules and false for groq, custom, and unregistered providers', () => {
    const providers = createDefaultProviders();
    for (const provider of Object.values(providers)) {
      provider.apiKey = 'test-key';
    }

    expect(supportsLiveTranscription(providers.deepgram)).toBe(true);
    expect(supportsLiveTranscription({ ...providers.deepgram, sttModel: 'nova-2' }, {})).toBe(false);
    expect(
      supportsLiveTranscription({ ...providers.deepgram, sttModel: 'nova-2' }, { spokenLanguages: ['English'] }),
    ).toBe(true);

    expect(supportsLiveTranscription(providers.groq)).toBe(false);
    expect(supportsLiveTranscription(providers.custom)).toBe(false);
    expect(supportsLiveTranscription(providers.openai)).toBe(false);
    expect(supportsLiveTranscription(providers.gemini)).toBe(false);
    expect(supportsLiveTranscription(providers.anthropic)).toBe(false);
    expect(supportsLiveTranscription(providers.elevenlabs)).toBe(false);
  });

  it('starts deepgram when configured and returns undefined for unsupported providers or missing keys', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    const providers = createDefaultProviders();

    expect(startLiveTranscription({ ...providers.groq, apiKey: 'gsk_test' }, {})).toBeUndefined();
    expect(startLiveTranscription({ ...providers.custom, apiKey: 'custom_test' }, {})).toBeUndefined();
    expect(
      startLiveTranscription({ ...providers.deepgram, apiKey: 'dg_test', sttModel: 'nova-2' }, {}),
    ).toBeUndefined();

    for (const provider of Object.values(providers)) {
      expect(startLiveTranscription({ ...provider, apiKey: '   ' }, {})).toBeUndefined();
      if (provider.id !== 'deepgram') {
        expect(startLiveTranscription({ ...provider, apiKey: 'test-key' }, {})).toBeUndefined();
      }
    }

    const session = startLiveTranscription({ ...providers.deepgram, apiKey: 'dg_test' }, {});
    expect(session).toBeDefined();
    expect(session?.providerId).toBe('deepgram');
    expect(session?.input).toEqual({ kind: 'container' });
    session?.abort();
  });
});
