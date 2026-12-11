import { describe, expect, it } from 'vitest';
import { createDefaultProviders } from '../../services/providers/catalog';
import { startLiveTranscription, supportsLiveTranscription } from '../../services/live';

describe('live transcription registry', () => {
  it('reports supportsLiveTranscription as false for groq, custom, and all unregistered providers', () => {
    const providers = createDefaultProviders();
    for (const provider of Object.values(providers)) {
      provider.apiKey = 'test-key';
      expect(supportsLiveTranscription(provider)).toBe(false);
    }
    expect(supportsLiveTranscription(providers.groq)).toBe(false);
    expect(supportsLiveTranscription(providers.custom)).toBe(false);
  });

  it('returns undefined from startLiveTranscription for unsupported providers and missing keys', () => {
    const providers = createDefaultProviders();

    expect(startLiveTranscription({ ...providers.groq, apiKey: 'gsk_test' }, {})).toBeUndefined();
    expect(startLiveTranscription({ ...providers.custom, apiKey: 'custom_test' }, {})).toBeUndefined();

    for (const provider of Object.values(providers)) {
      expect(startLiveTranscription({ ...provider, apiKey: '   ' }, {})).toBeUndefined();
      expect(startLiveTranscription({ ...provider, apiKey: 'test-key' }, {})).toBeUndefined();
    }
  });
});
