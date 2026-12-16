import type { ProviderConfig, ProviderId } from '../../types/app';
import { PROVIDER_CATALOG } from '../providers/catalog';
import type { TranscribeOptions } from '../providers/engine';
import { deepgramLiveQuery, startDeepgramLive } from './deepgram';
import { elevenLabsLiveModel, startElevenLabsLive } from './elevenlabs';
import { geminiLiveLanguageCode, startGeminiLive } from './gemini';
import { openAiLiveModel, startOpenAiLive } from './openai';
import type { LiveTranscription } from './types';

export type { LiveInput, LiveTranscription } from './types';

export type LiveStarter = (provider: ProviderConfig, options: TranscribeOptions) => LiveTranscription | undefined;

export interface LiveProviderEntry {
  supports: (provider: ProviderConfig, options?: TranscribeOptions) => boolean;
  start: LiveStarter;
}

const LIVE_PROVIDERS: Partial<Record<ProviderId, LiveProviderEntry>> = {
  deepgram: {
    supports: (provider, options) => deepgramLiveQuery(provider, options) !== undefined,
    start: startDeepgramLive,
  },
  elevenlabs: {
    supports: (provider) => elevenLabsLiveModel(provider.sttModel) !== undefined,
    start: startElevenLabsLive,
  },
  gemini: {
    supports: (_provider, options) => geminiLiveLanguageCode(options ?? {}) !== undefined,
    start: startGeminiLive,
  },
  openai: {
    supports: (provider) => openAiLiveModel(provider) !== undefined,
    start: startOpenAiLive,
  },
};

function hasRequiredKey(provider: ProviderConfig): boolean {
  return !PROVIDER_CATALOG[provider.id].requiresKey || Boolean(provider.apiKey.trim());
}

/** Whether the provider (and its active options/model) supports live audio streaming. */
export function supportsLiveTranscription(
  provider: ProviderConfig,
  options?: TranscribeOptions,
): boolean {
  const entry = LIVE_PROVIDERS[provider.id];
  return Boolean(entry && entry.supports(provider, options));
}

/** Starts a live streaming transcription session if supported and configured; otherwise returns undefined. */
export function startLiveTranscription(
  provider: ProviderConfig,
  options: TranscribeOptions,
): LiveTranscription | undefined {
  const entry = LIVE_PROVIDERS[provider.id];
  if (!entry || !hasRequiredKey(provider) || !entry.supports(provider, options)) {
    return undefined;
  }
  return entry.start(provider, options);
}
