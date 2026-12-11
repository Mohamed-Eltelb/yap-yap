import type { ProviderConfig } from '../../types/app';
import { transcribeAudio, type TranscribeOptions } from '../providers/engine';
import type { LiveTranscription } from './types';

export const LIVE_FINISH_TIMEOUT_MS = 4000;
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

function runCompareUpload(
  blob: Blob,
  provider: ProviderConfig,
  options: TranscribeOptions,
  liveText: string,
  liveMs: number,
): void {
  const uploadStart = Date.now();
  const logFailure = (err: unknown) => {
    console.warn('[live] compare upload failed', {
      providerId: provider.id,
      model: provider.sttModel,
      error: err instanceof Error ? err.message : String(err),
    });
  };

  try {
    transcribeAudio(blob, provider, options)
      .then((uploaded) => {
        console.info('[live] compare', {
          providerId: provider.id,
          model: provider.sttModel,
          liveMs,
          uploadMs: Date.now() - uploadStart,
          liveText,
          uploadText: uploaded.trim(),
        });
      })
      .catch(logFailure);
  } catch (err) {
    logFailure(err);
  }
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

  const start = Date.now();
  if (live) {
    if (live.providerId === provider.id) {
      try {
        const text = (await finishWithTimeout(live, LIVE_FINISH_TIMEOUT_MS, signal, abortLive)).trim();
        if (signal?.aborted) {
          abortLive();
          return { text: '', live: false };
        }
        if (text) {
          if (isLiveCompareEnabled()) {
            runCompareUpload(blob, provider, options, text, Date.now() - start);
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

  return {
    text: await transcribeAudio(blob, provider, options),
    live: false,
  };
}
