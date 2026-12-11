import { speechLanguages } from '../../data/spokenLanguages';
import type { ProviderConfig } from '../../types/app';
import { PROVIDER_CATALOG } from '../providers/catalog';
import { cleanBaseUrl, DEEPGRAM_MULTI_CODES, type TranscribeOptions } from '../providers/engine';
import { openQueuedSocket } from './socket';
import type { LiveTranscription } from './types';

const KEEP_ALIVE_MS = 4000;
const MAX_TERMS = 20;

interface DeepgramStreamMessage {
  type?: unknown;
  sha256?: unknown;
  is_final?: unknown;
  channel?: {
    alternatives?: Array<{
      transcript?: unknown;
    }>;
  };
}

/** Builds the Deepgram `/v1/listen` query string, or returns undefined when streaming must fall back to batch. */
export function deepgramLiveQuery(
  provider: ProviderConfig,
  options: TranscribeOptions = {},
): string | undefined {
  const model = provider.sttModel || 'nova-3';
  const { languages } = speechLanguages(options.spokenLanguages, options.languageVariants);
  const onlyLanguage = languages.length === 1 ? languages[0] : undefined;

  const languageParams: Array<[string, string]> = [];
  if (model.startsWith('nova-3')) {
    if (!model.includes('pharma')) {
      if (onlyLanguage) {
        languageParams.push(['language', onlyLanguage.code]);
      } else {
        languageParams.push(['language', 'multi']);
        if (!model.includes('medical')) {
          for (const language of languages) {
            if (DEEPGRAM_MULTI_CODES.has(language.code)) {
              languageParams.push(['language_hint', language.code]);
            }
          }
        }
      }
    }
  } else if (onlyLanguage) {
    languageParams.push(['language', onlyLanguage.code]);
  } else if (languages.length >= 2 && languages.every((language) => language.code === 'en' || language.code === 'es')) {
    languageParams.push(['language', 'multi']);
  } else {
    // Legacy models use detect_language=true, which is batch-only and rejected on /v1/listen WebSockets.
    return undefined;
  }

  const params = new URLSearchParams({
    model,
    smart_format: 'true',
    punctuate: 'true',
  });
  for (const [name, value] of languageParams) {
    params.append(name, value);
  }
  const termName = model.startsWith('nova-3') ? 'keyterm' : 'keywords';
  const terms = (options.dictionaryWords ?? []).map((term) => term.trim()).filter(Boolean);
  for (const term of terms.slice(0, MAX_TERMS)) {
    params.append(termName, term);
  }
  return params.toString();
}

function deepgramWebSocketUrl(provider: ProviderConfig, query: string): string {
  const fallback = PROVIDER_CATALOG.deepgram.defaultBaseUrl ?? 'https://api.deepgram.com/v1';
  const wsBase = cleanBaseUrl(provider.baseUrl, fallback).replace(/^http(s?):\/\//i, 'ws$1://');
  return `${wsBase}/listen?${query}`;
}

/** Starts a live containerized WebSocket transcription session against Deepgram `/v1/listen`. */
export function startDeepgramLive(
  provider: ProviderConfig,
  options: TranscribeOptions = {},
): LiveTranscription | undefined {
  const key = provider.apiKey.trim();
  if (!key) return undefined;

  const query = deepgramLiveQuery(provider, options);
  if (query === undefined) return undefined;

  const hasElectronSocket = typeof window !== 'undefined' && Boolean(window.yapyap?.apiWebSocket);
  const socket = openQueuedSocket(deepgramWebSocketUrl(provider, query), {
    headers: { Authorization: `Token ${key}` },
    ...(hasElectronSocket ? {} : { protocols: ['token', key] }),
  });

  const transcripts: string[] = [];
  let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
  let finishing = false;
  let aborted = false;
  let settled = false;
  let closeResult: { code: number; opened: boolean } | undefined;
  let finishPromise: Promise<string> | undefined;
  let resolveFinish!: (text: string) => void;
  let rejectFinish!: (err: Error) => void;

  const stopKeepAlive = () => {
    if (keepAliveTimer !== undefined) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = undefined;
    }
  };

  const joinedTranscript = () => transcripts.join(' ').trim();

  const settleResolve = (text: string) => {
    if (settled) return;
    settled = true;
    stopKeepAlive();
    resolveFinish(text);
  };

  const settleReject = (err: Error) => {
    if (settled) return;
    settled = true;
    stopKeepAlive();
    rejectFinish(err);
  };

  socket.onMessage((raw) => {
    if (aborted || settled) return;
    let payload: DeepgramStreamMessage;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      payload = parsed as DeepgramStreamMessage;
    } catch {
      return;
    }

    if (payload.type === 'Results' && payload.is_final === true) {
      const part = payload.channel?.alternatives?.[0]?.transcript;
      if (typeof part === 'string') {
        const trimmed = part.trim();
        if (trimmed) {
          transcripts.push(trimmed);
        }
      }
      return;
    }

    if (payload.type === 'Metadata' && finishing && payload.sha256 !== 'incomplete') {
      settleResolve(joinedTranscript());
      socket.close();
    }
  });

  void socket.closed.then((result) => {
    closeResult = result;
    stopKeepAlive();
    if (aborted || settled || !finishing) return;
    if (result.opened && result.code === 1000) {
      settleResolve(joinedTranscript());
    } else {
      settleReject(
        new Error(
          result.opened
            ? `Deepgram live stream closed unexpectedly (${result.code})`
            : `Deepgram live stream failed to connect (${result.code})`,
        ),
      );
    }
  });

  return {
    providerId: 'deepgram',
    input: { kind: 'container' },

    push(audio) {
      if (aborted || finishing) return;
      if (audio instanceof Blob) {
        socket.send(audio);
      } else {
        socket.send(new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength));
      }
    },

    pause() {
      if (aborted || finishing || closeResult || keepAliveTimer !== undefined) return;
      keepAliveTimer = setInterval(() => {
        if (aborted || finishing) {
          stopKeepAlive();
          return;
        }
        socket.send('{"type":"KeepAlive"}');
      }, KEEP_ALIVE_MS);
    },

    resume() {
      stopKeepAlive();
    },

    finish() {
      if (finishPromise) return finishPromise;
      finishPromise = new Promise<string>((resolve, reject) => {
        resolveFinish = resolve;
        rejectFinish = reject;
      });

      if (aborted) {
        settleReject(new Error('Deepgram live stream aborted'));
        return finishPromise;
      }

      finishing = true;
      stopKeepAlive();

      if (closeResult) {
        settleReject(
          new Error(
            closeResult.opened
              ? `Deepgram live stream closed before finish (${closeResult.code})`
              : `Deepgram live stream failed to connect (${closeResult.code})`,
          ),
        );
        return finishPromise;
      }

      socket.send('{"type":"CloseStream"}');
      return finishPromise;
    },

    abort() {
      if (aborted) return;
      aborted = true;
      stopKeepAlive();
      socket.close(true);
      if (finishing && !settled) {
        settleReject(new Error('Deepgram live stream aborted'));
      }
    },
  };
}
