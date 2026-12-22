import { speechLanguages } from '../../data/spokenLanguages';
import type { ProviderConfig } from '../../types/app';
import { PROVIDER_CATALOG } from '../providers/catalog';
import {
  cleanBaseUrl,
  filterElevenLabsKeyterms,
  requestElevenLabsRealtimeToken,
  type TranscribeOptions,
} from '../providers/engine';
import { pcm16ToBase64 } from './pcm';
import { openQueuedSocket, type QueuedSocket } from './socket';
import type { LiveTranscription } from './types';

export const ELEVENLABS_LIVE_MODELS: Readonly<Record<string, 'scribe_v3_live' | 'scribe_v2_realtime'>> = {
  scribe_v3: 'scribe_v3_live',
  scribe_v3_live: 'scribe_v3_live',
  scribe_v2: 'scribe_v2_realtime',
  scribe_v2_realtime: 'scribe_v2_realtime',
};

export const ELEVENLABS_COMMIT_EVERY_MS = 25_000;

const ELEVENLABS_SAMPLE_RATE = 16_000;
const SAMPLES_PER_COMMIT = (ELEVENLABS_SAMPLE_RATE * ELEVENLABS_COMMIT_EVERY_MS) / 1000;
const MAX_LIVE_KEYTERMS = 100;
const MAX_LIVE_KEYTERM_CHARS = 1000;

const ELEVENLABS_ERROR_TYPES = new Set([
  'error',
  'auth_error',
  'quota_exceeded',
  'commit_throttled',
  'unaccepted_terms',
  'rate_limited',
  'queue_overflow',
  'resource_exhausted',
  'session_time_limit_exceeded',
  'input_error',
  'invalid_request',
  'chunk_size_exceeded',
  'insufficient_audio_activity',
  'transcriber_error',
]);

interface ElevenLabsStreamMessage {
  message_type?: unknown;
  text?: unknown;
  error?: unknown;
  message?: unknown;
}

/** Maps a configured ElevenLabs STT model ID to its realtime WebSocket model ID, or undefined when batch-only. */
export function elevenLabsLiveModel(
  model: string | undefined,
): 'scribe_v3_live' | 'scribe_v2_realtime' | undefined {
  return ELEVENLABS_LIVE_MODELS[model || 'scribe_v3'];
}

function buildElevenLabsParams(
  modelId: 'scribe_v3_live' | 'scribe_v2_realtime',
  options: TranscribeOptions,
  token?: string,
): URLSearchParams {
  const params = new URLSearchParams({
    model_id: modelId,
    audio_format: 'pcm_16000',
    commit_strategy: 'manual',
  });

  const { languages } = speechLanguages(options.spokenLanguages, options.languageVariants);
  const preference = options.spokenLanguages ?? [];
  languages.sort((a, b) => preference.indexOf(a.name) - preference.indexOf(b.name));
  if (languages.length === 1) {
    params.append('language_code', languages[0].code);
  } else if (languages.length >= 2) {
    params.append('language_code', languages[0].code);
    for (const language of languages.slice(1)) {
      params.append('secondary_languages', language.code);
    }
    if (modelId === 'scribe_v3_live') {
      params.append('multilang_mode', 'true');
    }
  }

  let totalChars = 0;
  for (const term of filterElevenLabsKeyterms(options.dictionaryWords, MAX_LIVE_KEYTERMS)) {
    if (totalChars + term.length > MAX_LIVE_KEYTERM_CHARS) break;
    params.append('keyterms', term);
    totalChars += term.length;
  }

  if (token) {
    params.append('token', token);
  }

  return params;
}

function elevenLabsErrorMessage(payload: ElevenLabsStreamMessage, messageType: string): string {
  if (typeof payload.error === 'string' && payload.error.trim()) {
    return payload.error.trim();
  }
  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message.trim();
  }
  return `ElevenLabs realtime error: ${messageType}`;
}

/** Starts a live PCM16 WebSocket transcription session against ElevenLabs Scribe realtime. */
export function startElevenLabsLive(
  provider: ProviderConfig,
  options: TranscribeOptions = {},
): LiveTranscription | undefined {
  const key = provider.apiKey.trim();
  if (!key) return undefined;

  const modelId = elevenLabsLiveModel(provider.sttModel);
  if (!modelId) return undefined;

  const fallback = PROVIDER_CATALOG.elevenlabs.defaultBaseUrl ?? 'https://api.elevenlabs.io/v1';
  const base = cleanBaseUrl(provider.baseUrl, fallback);
  const wsBase = base.replace(/^http(s?):\/\//i, 'ws$1://');

  let socket: QueuedSocket | undefined;
  let bufferedChunks: Int16Array[] = [];
  const transcripts: string[] = [];
  let partial = '';
  let uncommittedSamples = 0;
  let pendingCommits = 0;
  let paused = false;
  let pauseKeepalive: ReturnType<typeof setInterval> | undefined;
  let finishing = false;
  let aborted = false;
  let settled = false;
  let closeResult: { code: number; opened: boolean } | undefined;
  let fatalError: Error | undefined;
  let finishPromise: Promise<string> | undefined;
  let resolveFinish!: (text: string) => void;
  let rejectFinish!: (err: Error) => void;

  const joinedTranscript = () => transcripts.join(' ').trim();

  const stopPauseKeepalive = () => {
    clearInterval(pauseKeepalive);
    pauseKeepalive = undefined;
  };

  const settleResolve = (text: string) => {
    if (settled) return;
    settled = true;
    resolveFinish(text);
  };

  const settleReject = (err: Error) => {
    if (settled) return;
    settled = true;
    rejectFinish(err);
  };

  const sendCommit = () => {
    if (!socket || aborted || settled) return;
    socket.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: '',
        commit: true,
        sample_rate: ELEVENLABS_SAMPLE_RATE,
      }),
    );
    pendingCommits += 1;
    uncommittedSamples = 0;
  };

  const sendPcmChunk = (samples: Int16Array) => {
    if (!socket || aborted || settled || samples.length === 0) return;
    for (let offset = 0; offset < samples.length;) {
      const count = Math.min(SAMPLES_PER_COMMIT - uncommittedSamples, samples.length - offset);
      socket.send(JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: pcm16ToBase64(samples.subarray(offset, offset + count)),
        commit: false,
        sample_rate: ELEVENLABS_SAMPLE_RATE,
      }));
      offset += count;
      uncommittedSamples += count;
      if (uncommittedSamples === SAMPLES_PER_COMMIT) sendCommit();
    }
  };

  const finalizeFinish = () => {
    if (settled) return;
    if (aborted) {
      settleReject(new Error('ElevenLabs live stream aborted'));
      return;
    }
    if (fatalError) {
      socket?.close(true);
      settleReject(fatalError);
      return;
    }
    if (closeResult) {
      settleReject(
        new Error(
          closeResult.opened
            ? `ElevenLabs live stream closed before finish (${closeResult.code})`
            : `ElevenLabs live stream failed to connect (${closeResult.code})`,
        ),
      );
      return;
    }
    if (!socket) return;

    if (uncommittedSamples > 0) {
      sendCommit();
    } else if (pendingCommits === 0) {
      settleResolve(joinedTranscript());
      socket.close();
    }
  };

  const attachSocket = (openedSocket: QueuedSocket) => {
    socket = openedSocket;

    openedSocket.onMessage((raw) => {
      if (aborted || settled) return;
      let payload: ElevenLabsStreamMessage;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        payload = parsed as ElevenLabsStreamMessage;
      } catch {
        return;
      }

      if (typeof payload.message_type !== 'string') return;

      if (ELEVENLABS_ERROR_TYPES.has(payload.message_type)) {
        const err = new Error(elevenLabsErrorMessage(payload, payload.message_type));
        fatalError = fatalError ?? err;
        stopPauseKeepalive();
        openedSocket.close(true);
        if (finishing) {
          settleReject(fatalError);
        }
        return;
      }

      if (payload.message_type === 'partial_transcript') {
        partial = typeof payload.text === 'string' ? payload.text.trim() : '';
        return;
      }

      if (payload.message_type === 'committed_transcript') {
        partial = '';
        const part = typeof payload.text === 'string' ? payload.text.trim() : '';
        if (part) {
          transcripts.push(part);
        }
        if (pendingCommits > 0) {
          pendingCommits -= 1;
        }
        if (finishing && pendingCommits === 0) {
          settleResolve(joinedTranscript());
          openedSocket.close();
        }
      }
    });

    void openedSocket.closed.then((result) => {
      closeResult = result;
      stopPauseKeepalive();
      if (aborted || settled || !finishing) return;
      if (pendingCommits === 0 && result.opened && result.code === 1000) {
        settleResolve(joinedTranscript());
      } else {
        settleReject(
          fatalError ??
            new Error(
              result.opened
                ? `ElevenLabs live stream closed unexpectedly (${result.code})`
                : `ElevenLabs live stream failed to connect (${result.code})`,
            ),
        );
      }
    });

    const pending = bufferedChunks;
    bufferedChunks = [];
    for (const chunk of pending) {
      sendPcmChunk(chunk);
    }

    if (finishing) {
      finalizeFinish();
    }
  };

  const hasElectronSocket = typeof window !== 'undefined' && Boolean(window.yapyap?.apiWebSocket);
  if (hasElectronSocket) {
    const query = buildElevenLabsParams(modelId, options).toString();
    attachSocket(
      openQueuedSocket(`${wsBase}/speech-to-text/realtime?${query}`, {
        headers: { 'xi-api-key': key },
      }),
    );
  } else {
    void requestElevenLabsRealtimeToken(base, key).then(
      (token) => {
        if (aborted || settled) return;
        const query = buildElevenLabsParams(modelId, options, token).toString();
        attachSocket(openQueuedSocket(`${wsBase}/speech-to-text/realtime?${query}`));
      },
      (err: unknown) => {
        if (aborted || settled) return;
        bufferedChunks = [];
        stopPauseKeepalive();
        fatalError = err instanceof Error ? err : new Error(String(err));
        if (finishing) {
          settleReject(fatalError);
        }
      },
    );
  }

  return {
    providerId: 'elevenlabs',
    input: { kind: 'pcm16', sampleRate: ELEVENLABS_SAMPLE_RATE },

    push(audio) {
      if (aborted || finishing || paused || fatalError || closeResult) return;
      if (!(audio instanceof Int16Array) || audio.length === 0) return;
      if (!socket) {
        bufferedChunks.push(new Int16Array(audio));
        return;
      }
      sendPcmChunk(audio);
    },

    pause() {
      if (aborted || finishing || paused || closeResult || fatalError) return;
      paused = true;
      // Scribe closes idle connections after 15 seconds. Use synthetic silence
      // to keep the session open while the recorder's microphone tap is paused.
      const silence = new Int16Array(ELEVENLABS_SAMPLE_RATE / 10);
      pauseKeepalive = setInterval(() => sendPcmChunk(silence), 5_000);
    },

    resume() {
      if (aborted || finishing) return;
      paused = false;
      stopPauseKeepalive();
    },

    pendingAudioMs() {
      const buffered = bufferedChunks.reduce((total, chunk) => total + chunk.length, 0);
      return ((uncommittedSamples + buffered) / ELEVENLABS_SAMPLE_RATE) * 1000;
    },

    soFar: () => [...transcripts, partial].join(' ').trim(),

    finish() {
      if (finishPromise) return finishPromise;
      finishPromise = new Promise<string>((resolve, reject) => {
        resolveFinish = resolve;
        rejectFinish = reject;
      });
      finishing = true;
      stopPauseKeepalive();
      finalizeFinish();
      return finishPromise;
    },

    abort() {
      if (aborted) return;
      aborted = true;
      stopPauseKeepalive();
      bufferedChunks = [];
      socket?.close(true);
      if (finishing && !settled) {
        settleReject(new Error('ElevenLabs live stream aborted'));
      }
    },
  };
}
