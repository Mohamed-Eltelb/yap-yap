import type { ProviderConfig } from '../../types/app';
import { transcribeAudio, type TranscribeOptions } from '../providers/engine';
import type { LiveTranscription } from './types';

export const LIVE_FINISH_TIMEOUT_MS = 4000;
/** Extra wait per second of audio the provider still has to finalize at stop. */
const LIVE_FINISH_MS_PER_PENDING_SECOND = 100;
export const LIVE_FINISH_MAX_TIMEOUT_MS = 12_000;

/** How long to wait for the live result: longer when more audio is still unfinalized. */
export function liveFinishTimeoutMs(live: LiveTranscription): number {
  const pendingMs = Math.max(0, live.pendingAudioMs?.() ?? 0);
  return Math.min(
    LIVE_FINISH_MAX_TIMEOUT_MS,
    LIVE_FINISH_TIMEOUT_MS + Math.round((pendingMs / 1000) * LIVE_FINISH_MS_PER_PENDING_SECOND),
  );
}
const LIVE_COMPARE_STORAGE_KEY = 'yapyap.liveCompare';

function isLiveCompareEnabled(): boolean {
  if (!import.meta.env.DEV) {
    return false;
  }
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(LIVE_COMPARE_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

async function measureUpload(
  blob: Blob,
  provider: ProviderConfig,
  options: TranscribeOptions,
  stoppedAt: number,
): Promise<{ text: string; ms: number }> {
  const text = await transcribeAudio(blob, provider, options);
  return { text, ms: Date.now() - stoppedAt };
}

function logComparison(
  upload: ReturnType<typeof measureUpload>,
  provider: ProviderConfig,
  liveText: string,
  liveMs: number,
): void {
  const logFailure = (err: unknown) => {
    console.warn('[live] compare upload failed', {
      providerId: provider.id,
      model: provider.sttModel,
      error: err instanceof Error ? err.message : String(err),
    });
  };

  void upload
    .then(({ text, ms }) => {
      console.info('[live] compare', {
        providerId: provider.id,
        model: provider.sttModel,
        liveMs,
        uploadMs: ms,
        liveText,
        uploadText: text.trim(),
      });
    })
    .catch(logFailure);
}

function finishWithTimeout(
  live: LiveTranscription,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onAbortSignal: () => void,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) {
      onAbortSignal();
      reject(new Error('Live transcription aborted'));
      return;
    }

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      onAbortSignal();
      reject(new Error('Live transcription aborted'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Live transcription timed out'));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      live.finish().then(
        (text) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(text);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        },
      );
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    }
  });
}

/**
 * Finishes an active live transcription session when it matches `provider`,
 * falling back to uploading `blob` via `transcribeAudio` on mismatch, empty text,
 * rejection, or timeout, unless `signal` is aborted.
 */
export async function transcribeRecording(
  live: LiveTranscription | undefined,
  blob: Blob,
  provider: ProviderConfig,
  options: TranscribeOptions = {},
  signal?: AbortSignal,
  stoppedAt = Date.now(),
): Promise<{ text: string; live: boolean }> {
  let abortedLive = false;
  const abortLive = () => {
    if (live && !abortedLive) {
      abortedLive = true;
      live.abort();
    }
  };

  if (signal?.aborted) {
    abortLive();
    return { text: '', live: false };
  }

  let compareUpload: ReturnType<typeof measureUpload> | undefined;
  const uploadOptions = signal ? { ...options, signal } : options;
  if (live) {
    if (live.providerId === provider.id) {
      try {
        const result = finishWithTimeout(live, liveFinishTimeoutMs(live), signal, abortLive);
        if (isLiveCompareEnabled()) {
          compareUpload = measureUpload(blob, provider, uploadOptions, stoppedAt);
          // It may reject before the live result arrives. The comparison or fallback handles it below.
          void compareUpload.catch(() => {});
        }
        const text = (await result).trim();
        if (signal?.aborted) {
          abortLive();
          return { text: '', live: false };
        }
        if (text) {
          if (compareUpload) {
            logComparison(compareUpload, provider, text, Date.now() - stoppedAt);
          }
          return { text, live: true };
        }
      } catch {
        // Fall through to abort and upload the full recording unless aborted.
      }
    }
    abortLive();
  }

  if (signal?.aborted) {
    return { text: '', live: false };
  }

  try {
    const text = compareUpload ? (await compareUpload).text : await transcribeAudio(blob, provider, uploadOptions);
    return { text: signal?.aborted ? '' : text, live: false };
  } catch (err) {
    if (signal?.aborted) return { text: '', live: false };
    throw err;
  }
}
