import { speechLanguages } from '../../data/spokenLanguages';
import type { ProviderConfig } from '../../types/app';
import { PROVIDER_CATALOG } from '../providers/catalog';
import { cleanBaseUrl, type TranscribeOptions } from '../providers/engine';
import { pcm16ToBase64 } from './pcm';
import { openQueuedSocket } from './socket';
import type { LiveTranscription } from './types';

export const GEMINI_LIVE_MODEL = 'gemini-transcribe-live-1';
export const GEMINI_TURN_ROTATE_MS = 60_000;
/** How long a completed turn waits for late input transcription before counting as silent. */
export const GEMINI_SILENT_TURN_GRACE_MS = 1000;

const GEMINI_SAMPLE_RATE = 16_000;
const SAMPLES_PER_TURN = (GEMINI_SAMPLE_RATE * GEMINI_TURN_ROTATE_MS) / 1000;
const MAX_CUSTOM_VOCABULARY = 1000;

const UNSUPPORTED_LANGUAGES = new Set(['Albanian', 'Urdu']);
const UNLISTED_LOCALE_VARIANTS = new Set([
  'English (AU)', 'English (CA)', 'French (Canada)', 'Spanish (Spain)', 'Traditional Chinese (Taiwan)',
]);

const FIXED_LANGUAGE_CODES: Readonly<Record<string, string>> = {
  Afrikaans: 'af-ZA',
  Amharic: 'am-ET',
  Arabic: 'ar-EG',
  Dutch: 'nl-NL',
  French: 'fr-FR',
  German: 'de-DE',
  Hindi: 'hi-IN',
  Indonesian: 'id-ID',
  Italian: 'it-IT',
  Japanese: 'ja-JP',
  Korean: 'ko-KR',
  Persian: 'fa-IR',
  Polish: 'pl-PL',
  Russian: 'ru-RU',
  Turkish: 'tr-TR',
  Ukrainian: 'uk-UA',
  Vietnamese: 'vi-VN',
};

interface GeminiServerMessage {
  setupComplete?: unknown;
  goAway?: unknown;
  error?: unknown;
  serverContent?: {
    inputTranscription?: { text?: unknown };
    interimInputTranscription?: unknown;
    generationComplete?: unknown;
    interrupted?: unknown;
    turnComplete?: unknown;
  };
}

function resolveGeminiLanguageCode(name: string, dialects: string[]): string | undefined {
  if (UNSUPPORTED_LANGUAGES.has(name)) return undefined;
  if (name === 'English') {
    return dialects.includes('English (UK)') ? 'en-GB' : 'en-US';
  }
  if (name === 'Spanish') {
    return dialects.includes('Spanish (United States)') ? 'es-US' : 'es-419';
  }
  if (name === 'Chinese') {
    return dialects.includes('Traditional Chinese (Hong Kong)') ? 'yue-Hant-HK' : 'cmn-Hans-CN';
  }
  if (name === 'Portuguese') {
    return dialects.includes('Portuguese (Brazil)') ? 'pt-BR' : 'pt-PT';
  }
  return FIXED_LANGUAGE_CODES[name];
}

/** Returns the Gemini Live locale for a supported single-language setting. */
export function geminiLiveLanguageCode(options: TranscribeOptions): string | undefined {
  const { languages, dialects } = speechLanguages(options.spokenLanguages, options.languageVariants);
  // Manual endpointing can omit part of a turn when the speaker switches languages.
  if (languages.length !== 1) return undefined;
  // Keep the user's dialect and script preferences on the batch path.
  if (dialects.some((variant) => UNLISTED_LOCALE_VARIANTS.has(variant))) return undefined;
  return resolveGeminiLanguageCode(languages[0].name, dialects);
}

function geminiWebSocketUrl(provider: ProviderConfig): string | undefined {
  const fallback =
    PROVIDER_CATALOG.gemini.defaultBaseUrl ?? 'https://generativelanguage.googleapis.com/v1beta';
  const base = cleanBaseUrl(provider.baseUrl, fallback);
  try {
    const wsOrigin = new URL(base).origin.replace(/^http(s?):/i, 'ws$1:');
    return `${wsOrigin}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`;
  } catch {
    return undefined;
  }
}

function buildSetupMessage(languageCode: string, dictionaryWords: string[] | undefined) {
  const customVocabulary = (dictionaryWords ?? [])
    .map((word) => word.trim())
    .filter(Boolean)
    .slice(0, MAX_CUSTOM_VOCABULARY);

  return {
    setup: {
      model: `models/${GEMINI_LIVE_MODEL}`,
      generationConfig: { responseModalities: ['TEXT'] },
      realtimeInputConfig: {
        automaticActivityDetection: { disabled: true },
        activityHandling: 'NO_INTERRUPTION',
      },
      inputAudioTranscription: {
        mode: 'VERBATIM',
        languageCodes: [languageCode],
        ...(customVocabulary.length > 0 ? { customVocabulary } : {}),
      },
    },
  };
}

function geminiErrorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const errObj = error as { message?: unknown; status?: unknown };
    if (typeof errObj.message === 'string' && errObj.message.trim()) {
      return errObj.message.trim();
    }
    if (typeof errObj.status === 'string' && errObj.status.trim()) {
      return errObj.status.trim();
    }
  }
  return 'Gemini live stream error';
}

/** Starts a live PCM16 WebSocket transcription session against Gemini Live (`gemini-transcribe-live-1`). */
export function startGeminiLive(
  provider: ProviderConfig,
  options: TranscribeOptions = {},
): LiveTranscription | undefined {
  if (provider.id !== 'gemini') return undefined;

  const key = provider.apiKey.trim();
  if (!key) return undefined;

  const languageCode = geminiLiveLanguageCode(options);
  if (languageCode === undefined) return undefined;

  const wsUrl = geminiWebSocketUrl(provider);
  if (!wsUrl) return undefined;

  const socket = typeof window !== 'undefined' && window.yapyap?.apiWebSocket
    ? openQueuedSocket(wsUrl, { headers: { 'x-goog-api-key': key } })
    : openQueuedSocket(`${wsUrl}?key=${encodeURIComponent(key)}`);

  let setupComplete = false;
  let bufferedChunks: Array<Int16Array | 'pause'> = [];
  const turnTranscripts: string[] = [];
  let currentTurnText = '';
  let everSentAudio = false;
  let turnOpen = false;
  let activeTurnSamples = 0;
  let pendingTurns = 0;
  let completedTurns = 0;
  let completesOnGeneration = false;
  let turnCompletionReceived = false;
  let finalInputReceived = false;
  let silentTurnTimer: ReturnType<typeof setTimeout> | undefined;
  let paused = false;
  let finishing = false;
  let aborted = false;
  let settled = false;
  let closeResult: { code: number; opened: boolean } | undefined;
  let fatalError: Error | undefined;
  let finishPromise: Promise<string> | undefined;
  let resolveFinish!: (text: string) => void;
  let rejectFinish!: (err: Error) => void;

  const joinedTranscript = () => {
    const trailing = currentTurnText.trim();
    return (trailing ? [...turnTranscripts, trailing] : turnTranscripts).join(' ').trim();
  };

  const allTurnsComplete = () =>
    !turnOpen &&
    activeTurnSamples === 0 &&
    bufferedChunks.length === 0 &&
    completedTurns >= pendingTurns;

  const clearSilentTurnTimer = () => {
    clearTimeout(silentTurnTimer);
    silentTurnTimer = undefined;
  };

  const settleResolve = (text: string) => {
    if (settled) return;
    settled = true;
    clearSilentTurnTimer();
    resolveFinish(text);
  };

  const settleReject = (err: Error) => {
    if (settled) return;
    settled = true;
    clearSilentTurnTimer();
    rejectFinish(err);
  };

  const startTurnIfNeeded = () => {
    if (!turnOpen && !aborted && !settled) {
      socket.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
      turnOpen = true;
    }
  };

  const endActiveTurn = () => {
    if (!turnOpen || activeTurnSamples === 0 || aborted || settled) return;
    socket.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
    turnOpen = false;
    activeTurnSamples = 0;
    pendingTurns += 1;
  };

  const sendPcmChunk = (samples: Int16Array) => {
    if (aborted || settled || samples.length === 0) return;
    everSentAudio = true;
    let offset = 0;
    while (offset < samples.length) {
      startTurnIfNeeded();
      const space = SAMPLES_PER_TURN - activeTurnSamples;
      const take = Math.min(space, samples.length - offset);
      const slice =
        offset === 0 && take === samples.length ? samples : samples.subarray(offset, offset + take);
      socket.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: pcm16ToBase64(slice),
              mimeType: `audio/pcm;rate=${GEMINI_SAMPLE_RATE}`,
            },
          },
        }),
      );
      activeTurnSamples += take;
      offset += take;
      if (activeTurnSamples >= SAMPLES_PER_TURN) {
        endActiveTurn();
        if (offset < samples.length) bufferedChunks.unshift(samples.slice(offset));
        return;
      }
    }
  };

  const finalizeFinish = () => {
    if (settled) return;
    if (aborted) {
      settleReject(new Error('Gemini live stream aborted'));
      return;
    }
    if (fatalError) {
      socket.close(true);
      settleReject(fatalError);
      return;
    }
    if (closeResult) {
      settleReject(
        new Error(
          closeResult.opened
            ? `Gemini live stream closed before finish (${closeResult.code})`
            : `Gemini live stream failed to connect (${closeResult.code})`,
        ),
      );
      return;
    }
    if (!everSentAudio && bufferedChunks.length === 0) {
      void Promise.resolve().then(() => {
        if (settled) return;
        if (aborted) {
          settleReject(new Error('Gemini live stream aborted'));
          return;
        }
        if (fatalError) {
          socket.close(true);
          settleReject(fatalError);
          return;
        }
        if (closeResult) {
          settleReject(
            new Error(
              closeResult.opened
                ? `Gemini live stream closed before finish (${closeResult.code})`
                : `Gemini live stream failed to connect (${closeResult.code})`,
            ),
          );
          return;
        }
        settleResolve('');
        socket.close();
      });
      return;
    }
    if (!setupComplete) {
      return;
    }
    if (bufferedChunks.length > 0) return;
    if (turnOpen && activeTurnSamples > 0) {
      endActiveTurn();
    }
    if (allTurnsComplete()) {
      settleResolve(joinedTranscript());
      socket.close();
    }
  };

  const completeTurn = () => {
    clearSilentTurnTimer();
    const trimmed = currentTurnText.trim();
    if (trimmed) {
      turnTranscripts.push(trimmed);
    }
    currentTurnText = '';
    turnCompletionReceived = false;
    finalInputReceived = false;
    completedTurns += 1;
    drainBufferedAudio();
  };

  const drainBufferedAudio = () => {
    // A new activity can arrive while the server is still processing the previous turn.
    while (bufferedChunks.length > 0 && completedTurns === pendingTurns) {
      const chunk = bufferedChunks.shift();
      if (chunk === 'pause') endActiveTurn();
      else if (chunk) sendPcmChunk(chunk);
    }
    if (finishing) finalizeFinish();
  };

  socket.onMessage((raw) => {
    if (aborted || settled) return;
    let payload: GeminiServerMessage;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      payload = parsed as GeminiServerMessage;
    } catch {
      return;
    }

    if (payload.error !== undefined || payload.serverContent?.interrupted === true) {
      // Resume can interrupt the previous turn. Use the full recording if any turn was interrupted.
      fatalError ??= new Error(payload.error !== undefined
        ? geminiErrorMessage(payload.error)
        : 'Gemini live transcription was interrupted');
      socket.close(true);
      if (finishing) {
        settleReject(fatalError);
      }
      return;
    }

    if (payload.goAway !== undefined) {
      fatalError = fatalError ?? new Error('Gemini live stream received goAway');
      socket.close(true);
      if (finishing) {
        settleReject(fatalError);
      }
      return;
    }

    if (payload.setupComplete !== undefined && !setupComplete) {
      setupComplete = true;
      drainBufferedAudio();
      return;
    }

    const serverContent = payload.serverContent;
    if (serverContent && typeof serverContent === 'object') {
      const text = serverContent.inputTranscription?.text;
      if (typeof text === 'string') {
        currentTurnText += text;
        if (completedTurns < pendingTurns && text.trim()) finalInputReceived = true;
      }
      // The transcription model can emit generationComplete without turnComplete. A
      // trailing turnComplete has no turn ID, so counting it could finish the next turn early.
      if (serverContent.generationComplete === true) completesOnGeneration = true;
      if (completedTurns < pendingTurns && (serverContent.generationComplete === true ||
        (!completesOnGeneration && serverContent.turnComplete === true))) {
        turnCompletionReceived = true;
      }
      // Input transcription can arrive after the turn event. Keep only one turn in flight
      // and wait for finalized input from the ended activity before starting another.
      if (turnCompletionReceived && finalInputReceived) {
        completeTurn();
      } else if (turnCompletionReceived && silentTurnTimer === undefined) {
        // A turn that held only silence never gets input transcription. Count it as
        // complete after a short wait so the audio buffered behind it is sent.
        silentTurnTimer = setTimeout(() => {
          silentTurnTimer = undefined;
          if (aborted || settled || !turnCompletionReceived) return;
          completeTurn();
        }, GEMINI_SILENT_TURN_GRACE_MS);
      }
    }
  });

  void socket.closed.then((result) => {
    closeResult = result;
    if (aborted || settled) return;
    if (!setupComplete) {
      fatalError =
        fatalError ??
        new Error(
          result.opened
            ? `Gemini live stream closed before setup completed (${result.code})`
            : `Gemini live stream failed to connect (${result.code})`,
        );
      if (finishing) {
        settleReject(fatalError);
      }
      return;
    }
    if (!finishing) return;
    if (!fatalError && allTurnsComplete() && result.opened && result.code === 1000) {
      settleResolve(joinedTranscript());
    } else {
      settleReject(
        fatalError ??
          new Error(
            result.opened
              ? `Gemini live stream closed unexpectedly (${result.code})`
              : `Gemini live stream failed to connect (${result.code})`,
          ),
      );
    }
  });

  socket.send(JSON.stringify(buildSetupMessage(languageCode, options.dictionaryWords)));

  return {
    providerId: 'gemini',
    input: { kind: 'pcm16', sampleRate: GEMINI_SAMPLE_RATE },

    push(audio) {
      if (aborted || finishing || paused || fatalError || closeResult) return;
      if (!(audio instanceof Int16Array) || audio.length === 0) return;
      if (!setupComplete || completedTurns < pendingTurns) {
        bufferedChunks.push(new Int16Array(audio));
        return;
      }
      sendPcmChunk(audio);
    },

    pause() {
      if (aborted || finishing || paused) return;
      paused = true;
      if (setupComplete && completedTurns === pendingTurns) {
        endActiveTurn();
      } else {
        bufferedChunks.push('pause');
      }
    },

    resume() {
      if (aborted || finishing) return;
      paused = false;
    },

    pendingAudioMs() {
      const buffered = bufferedChunks.reduce((total, chunk) => total + (chunk === 'pause' ? 0 : chunk.length), 0);
      return ((activeTurnSamples + buffered) / GEMINI_SAMPLE_RATE) * 1000;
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
      clearSilentTurnTimer();
      bufferedChunks = [];
      socket.close(true);
      if (finishing && !settled) {
        settleReject(new Error('Gemini live stream aborted'));
      }
    },
  };
}
