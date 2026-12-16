import { speechLanguages } from '../../data/spokenLanguages';
import type { ProviderConfig } from '../../types/app';
import { PROVIDER_CATALOG } from '../providers/catalog';
import {
  cleanBaseUrl,
  requestOpenAiRealtimeClientSecret,
  type TranscribeOptions,
} from '../providers/engine';
import { pcm16ToBase64 } from './pcm';
import { openQueuedSocket, type QueuedSocket } from './socket';
import type { LiveTranscription } from './types';

export const OPENAI_COMMIT_EVERY_MS = 60_000;

const OPENAI_SAMPLE_RATE = 24_000;
const MIN_COMMIT_SAMPLES = OPENAI_SAMPLE_RATE / 10;
const SAMPLES_PER_COMMIT = (OPENAI_SAMPLE_RATE * OPENAI_COMMIT_EVERY_MS) / 1000;
const MAX_KEYWORDS = 60;

const OPENAI_LIVE_MODELS = new Set([
  'gpt-live-transcribe',
  'gpt-transcribe',
  'gpt-4o-transcribe',
  'gpt-4o-mini-transcribe',
  'whisper-1',
]);

const PLURAL_LANGUAGES_MODELS = new Set(['gpt-live-transcribe', 'gpt-transcribe']);

interface OpenAiRealtimeMessage {
  type?: unknown;
  item_id?: unknown;
  previous_item_id?: unknown;
  transcript?: unknown;
  error?: unknown;
  message?: unknown;
}

/** Returns the supported OpenAI Realtime transcription model ID, or undefined when unsupported. */
export function openAiLiveModel(provider: ProviderConfig): string | undefined {
  if (provider.id !== 'openai') return undefined;
  const model = (provider.sttModel || PROVIDER_CATALOG.openai.sttModels[0]?.id || 'gpt-transcribe').trim();
  return OPENAI_LIVE_MODELS.has(model) ? model : undefined;
}

function sanitizeOpenAiKeywords(words: string[] | undefined): string[] {
  return (words ?? [])
    .map((word) => word.replace(/[<>]/g, '').replace(/[\r\n]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, MAX_KEYWORDS);
}

function buildSessionUpdate(model: string, options: TranscribeOptions) {
  const { languages } = speechLanguages(options.spokenLanguages, options.languageVariants);
  const transcription: Record<string, unknown> = { model };

  if (PLURAL_LANGUAGES_MODELS.has(model)) {
    if (languages.length > 0) {
      transcription.languages = languages.map((language) => language.code);
    }
    const keywords = sanitizeOpenAiKeywords(options.dictionaryWords);
    if (keywords.length > 0) {
      transcription.keywords = keywords;
    }
  } else {
    if (languages.length === 1) {
      transcription.language = languages[0].code;
    }
    const dictHint = (options.dictionaryWords ?? [])
      .map((word) => word.trim())
      .filter(Boolean)
      .slice(0, MAX_KEYWORDS)
      .join(', ');
    if (dictHint) {
      transcription.prompt = dictHint;
    }
  }

  return {
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: OPENAI_SAMPLE_RATE },
          transcription,
          turn_detection: null,
        },
      },
    },
  };
}

function openAiErrorMessage(payload: OpenAiRealtimeMessage, fallback: string): string {
  if (typeof payload.error === 'string' && payload.error.trim()) {
    return payload.error.trim();
  }
  if (payload.error && typeof payload.error === 'object') {
    const errObj = payload.error as { message?: unknown; code?: unknown };
    if (typeof errObj.message === 'string' && errObj.message.trim()) {
      return errObj.message.trim();
    }
    if (typeof errObj.code === 'string' && errObj.code.trim()) {
      return errObj.code.trim();
    }
  }
  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message.trim();
  }
  return fallback;
}

/** Starts a live PCM16 WebSocket transcription session against OpenAI Realtime. */
export function startOpenAiLive(
  provider: ProviderConfig,
  options: TranscribeOptions = {},
): LiveTranscription | undefined {
  const key = provider.apiKey.trim();
  if (!key) return undefined;

  const model = openAiLiveModel(provider);
  if (!model) return undefined;

  const fallback = PROVIDER_CATALOG.openai.defaultBaseUrl ?? 'https://api.openai.com/v1';
  const base = cleanBaseUrl(provider.baseUrl, fallback);
  const wsBase = base.replace(/^http(s?):\/\//i, 'ws$1://');
  const wsUrl = `${wsBase}/realtime?intent=transcription`;

  let socket: QueuedSocket | undefined;
  let bufferedChunks: Int16Array[] = [];
  const committedItems = new Map<string, string | undefined>();
  const transcriptByItem = new Map<string, string>();
  let uncommittedSamples = 0;
  let sentCommits = 0;
  let paused = false;
  let finishing = false;
  let aborted = false;
  let settled = false;
  let closeResult: { code: number; opened: boolean } | undefined;
  let fatalError: Error | undefined;
  let finishPromise: Promise<string> | undefined;
  let resolveFinish!: (text: string) => void;
  let rejectFinish!: (err: Error) => void;

  const orderedItemIds = () => {
    const receivedOrder = [...committedItems.keys()];
    const successor = new Map<string, string>();
    for (const [id, previous] of committedItems) {
      if (previous === undefined || successor.has(previous)) return receivedOrder;
      successor.set(previous, id);
    }

    let id = receivedOrder.find((item) => !committedItems.has(committedItems.get(item) ?? ''));
    const order: string[] = [];
    while (id && order.length < receivedOrder.length) {
      order.push(id);
      id = successor.get(id);
    }
    return order.length === receivedOrder.length ? order : receivedOrder;
  };

  const joinedTranscript = () =>
    orderedItemIds()
      .map((id) => transcriptByItem.get(id) ?? '')
      .filter(Boolean)
      .join(' ')
      .trim();

  const allCommitsComplete = () =>
    uncommittedSamples === 0 &&
    committedItems.size >= sentCommits &&
    [...committedItems.keys()].every((id) => transcriptByItem.has(id));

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
    socket.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
    sentCommits += 1;
    uncommittedSamples = 0;
  };

  const sendPcmChunk = (samples: Int16Array) => {
    if (!socket || aborted || settled || samples.length === 0) return;
    let offset = 0;
    while (offset < samples.length) {
      const space = SAMPLES_PER_COMMIT - uncommittedSamples;
      const take = Math.min(space, samples.length - offset);
      const slice = offset === 0 && take === samples.length ? samples : samples.subarray(offset, offset + take);
      socket.send(
        JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: pcm16ToBase64(slice),
        }),
      );
      uncommittedSamples += take;
      offset += take;
      if (uncommittedSamples >= SAMPLES_PER_COMMIT) {
        sendCommit();
      }
    }
  };

  const finalizeFinish = () => {
    if (settled) return;
    if (aborted) {
      settleReject(new Error('OpenAI live stream aborted'));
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
            ? `OpenAI live stream closed before finish (${closeResult.code})`
            : `OpenAI live stream failed to connect (${closeResult.code})`,
        ),
      );
      return;
    }
    if (!socket) return;

    if (uncommittedSamples > 0) {
      // Preserve a short tail after a periodic commit. Realtime expects 100 ms per commit.
      if (uncommittedSamples < MIN_COMMIT_SAMPLES) {
        sendPcmChunk(new Int16Array(MIN_COMMIT_SAMPLES - uncommittedSamples));
      }
      sendCommit();
    } else if (allCommitsComplete()) {
      settleResolve(joinedTranscript());
      socket.close();
    }
  };

  const attachSocket = (openedSocket: QueuedSocket) => {
    socket = openedSocket;

    openedSocket.onMessage((raw) => {
      if (aborted || settled) return;
      let payload: OpenAiRealtimeMessage;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        payload = parsed as OpenAiRealtimeMessage;
      } catch {
        return;
      }

      if (typeof payload.type !== 'string') return;

      if (
        payload.type === 'error' ||
        payload.type === 'conversation.item.input_audio_transcription.failed'
      ) {
        const err = new Error(openAiErrorMessage(payload, `OpenAI realtime error: ${payload.type}`));
        fatalError = fatalError ?? err;
        openedSocket.close(true);
        if (finishing) {
          settleReject(fatalError);
        }
        return;
      }

      if (payload.type === 'input_audio_buffer.committed') {
        const itemId = typeof payload.item_id === 'string' ? payload.item_id : '';
        if (itemId && !committedItems.has(itemId)) {
          const previous = payload.previous_item_id;
          committedItems.set(itemId, previous === null ? '' : typeof previous === 'string' ? previous : undefined);
        }
        if (finishing && allCommitsComplete()) {
          settleResolve(joinedTranscript());
          openedSocket.close();
        }
        return;
      }

      if (payload.type === 'conversation.item.input_audio_transcription.completed') {
        const itemId = typeof payload.item_id === 'string' ? payload.item_id : '';
        if (itemId) {
          const text = typeof payload.transcript === 'string' ? payload.transcript.trim() : '';
          transcriptByItem.set(itemId, text);
        }
        if (finishing && allCommitsComplete()) {
          settleResolve(joinedTranscript());
          openedSocket.close();
        }
      }
    });

    void openedSocket.closed.then((result) => {
      closeResult = result;
      if (aborted || settled || !finishing) return;
      if (allCommitsComplete() && result.opened && result.code === 1000) {
        settleResolve(joinedTranscript());
      } else {
        settleReject(
          fatalError ??
            new Error(
              result.opened
                ? `OpenAI live stream closed unexpectedly (${result.code})`
                : `OpenAI live stream failed to connect (${result.code})`,
            ),
        );
      }
    });

    openedSocket.send(JSON.stringify(buildSessionUpdate(model, options)));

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
    attachSocket(
      openQueuedSocket(wsUrl, {
        headers: { Authorization: `Bearer ${key}` },
      }),
    );
  } else {
    void requestOpenAiRealtimeClientSecret(base, key, model).then(
      (secret) => {
        if (aborted || settled) return;
        attachSocket(
          openQueuedSocket(wsUrl, {
            protocols: ['realtime', `openai-insecure-api-key.${secret}`],
          }),
        );
      },
      (err: unknown) => {
        if (aborted || settled) return;
        bufferedChunks = [];
        fatalError = err instanceof Error ? err : new Error(String(err));
        if (finishing) {
          settleReject(fatalError);
        }
      },
    );
  }

  return {
    providerId: 'openai',
    input: { kind: 'pcm16', sampleRate: OPENAI_SAMPLE_RATE },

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
      if (aborted || finishing) return;
      paused = true;
    },

    resume() {
      if (aborted || finishing) return;
      paused = false;
    },

    pendingAudioMs() {
      const buffered = bufferedChunks.reduce((total, chunk) => total + chunk.length, 0);
      return ((uncommittedSamples + buffered) / OPENAI_SAMPLE_RATE) * 1000;
    },

    finish() {
      if (finishPromise) return finishPromise;
      finishPromise = new Promise<string>((resolve, reject) => {
        resolveFinish = resolve;
        rejectFinish = reject;
      });
      finishing = true;
      finalizeFinish();
      return finishPromise;
    },

    abort() {
      if (aborted) return;
      aborted = true;
      bufferedChunks = [];
      socket?.close(true);
      if (finishing && !settled) {
        settleReject(new Error('OpenAI live stream aborted'));
      }
    },
  };
}
