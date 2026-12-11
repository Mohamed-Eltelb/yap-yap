import type { ProviderConfig } from '../../types/app';
import { transcribeAudio, type TranscribeOptions } from '../providers/engine';
import type { LiveTranscription } from './types';

export const LIVE_FINISH_TIMEOUT_MS = 4000;

function finishWithTimeout(live: LiveTranscription, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Live transcription timed out'));
    }, timeoutMs);

    try {
      live.finish().then(
        (text) => {
          clearTimeout(timer);
          resolve(text);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

/**
 * Finishes an active live transcription session when it matches `provider`,
 * falling back to uploading `blob` via `transcribeAudio` on mismatch, empty text,
 * rejection, or timeout.
 */
export async function transcribeRecording(
  live: LiveTranscription | undefined,
  blob: Blob,
  provider: ProviderConfig,
  options: TranscribeOptions = {},
): Promise<{ text: string; live: boolean }> {
  if (live) {
    if (live.providerId === provider.id) {
      try {
        const text = (await finishWithTimeout(live, LIVE_FINISH_TIMEOUT_MS)).trim();
        if (text) {
          return { text, live: true };
        }
      } catch {
        // Fall through to abort and upload the full recording.
      }
    }
    live.abort();
  }

  return {
    text: await transcribeAudio(blob, provider, options),
    live: false,
  };
}
