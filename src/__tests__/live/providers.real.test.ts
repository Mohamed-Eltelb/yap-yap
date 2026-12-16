/**
 * Streams real speech to each live provider. Opt-in and billed: a provider runs only when its
 * YAPYAP_TEST_<PROVIDER>_KEY is set, so `npm test` skips them all. Run with `npm run test:live`.
 * YAPYAP_TEST_LIVE_LONG=1 streams a 92 s recording of 12 different sentences instead, crossing every
 * provider's commit and turn interval. (Repeating one sentence would not do: models collapse repeated text.)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLiveSocketManager, type LiveSocketEvent } from '../../../electron/liveSocket';
import { startLiveTranscription, type LiveTranscription } from '../../services/live';
import { liveFinishTimeoutMs } from '../../services/live/transcribe';
import { createDefaultProviders } from '../../services/providers/catalog';
import type { ProviderConfig, ProviderId } from '../../types/app';

const FIXTURE_TEXT =
  'The quick brown fox jumps over the lazy dog. Please send the weekly report to the design team before Friday.';
const FIXTURE_KEYWORDS = ['quick', 'brown', 'fox', 'lazy', 'dog', 'weekly', 'report', 'design', 'team', 'friday'];
const CHUNK_MS = 100;
const LONG_RUN = process.env.YAPYAP_TEST_LIVE_LONG === '1';
/** Each sentence of the long fixture starts with one of these, in this order. */
const LONG_CODE_WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'];

const PROVIDERS: Array<{ id: ProviderId; env: string }> = [
  { id: 'deepgram', env: 'YAPYAP_TEST_DEEPGRAM_KEY' },
  { id: 'elevenlabs', env: 'YAPYAP_TEST_ELEVENLABS_KEY' },
  { id: 'openai', env: 'YAPYAP_TEST_OPENAI_KEY' },
  { id: 'gemini', env: 'YAPYAP_TEST_GEMINI_KEY' },
];

interface Wav {
  sampleRate: number;
  samples: Int16Array;
}

function readWav(path: string): Wav {
  const buf = readFileSync(path);
  let offset = 12;
  let sampleRate = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      sampleRate = buf.readUInt32LE(body + 4);
      if (buf.readUInt16LE(body) !== 1 || buf.readUInt16LE(body + 2) !== 1 || buf.readUInt16LE(body + 14) !== 16) {
        throw new Error('Fixture must be 16-bit mono PCM');
      }
    } else if (id === 'data') {
      const samples = new Int16Array(size / 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = buf.readInt16LE(body + i * 2);
      return { sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('Fixture has no data chunk');
}

function resample(samples: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return samples;
  const out = new Int16Array(Math.floor((samples.length * to) / from));
  for (let i = 0; i < out.length; i += 1) {
    const pos = (i * from) / to;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, samples.length - 1);
    out[i] = Math.round(samples[lo] + (samples[hi] - samples[lo]) * (pos - lo));
  }
  return out;
}

function wavFile(samples: Int16Array, sampleRate: number): Uint8Array {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write('WAVEfmt ', 8, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1) out.writeInt16LE(samples[i], 44 + i * 2);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pushes audio at real-time pace, as the recorder would. */
async function stream(live: LiveTranscription, wav: Wav): Promise<void> {
  const audio = wav.samples;
  if (live.input.kind === 'container') {
    const file = wavFile(audio, wav.sampleRate);
    const bytesPerChunk = (wav.sampleRate * 2 * CHUNK_MS) / 1000;
    for (let at = 0; at < file.length; at += bytesPerChunk) {
      live.push(new Blob([file.slice(at, at + bytesPerChunk)], { type: 'audio/wav' }));
      await sleep(CHUNK_MS);
    }
    return;
  }
  const pcm = resample(audio, wav.sampleRate, live.input.sampleRate);
  const perChunk = (live.input.sampleRate * CHUNK_MS) / 1000;
  for (let at = 0; at < pcm.length; at += perChunk) {
    live.push(pcm.slice(at, at + perChunk));
    await sleep(CHUNK_MS);
  }
}

function keywordsHeard(text: string): string[] {
  const words = new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
  return FIXTURE_KEYWORDS.filter((word) => words.has(word));
}

/** The long fixture's code words, in the order they appear in the transcript. */
function codeWordsInOrder(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const found: string[] = [];
  for (const word of words) {
    // Prefix match: Deepgram writes the NATO spelling "Juliett".
    const code = LONG_CODE_WORDS.find((candidate) => word.startsWith(candidate));
    if (code && !found.includes(code)) found.push(code);
  }
  return found;
}

describe('live providers against the real APIs', () => {
  const wav = readWav(
    fileURLToPath(new URL(LONG_RUN ? './fixtures/speech-en-long-16k.wav' : './fixtures/speech-en-16k.wav', import.meta.url)),
  );
  let sockets: ReturnType<typeof createLiveSocketManager>;

  beforeEach(() => {
    // The same bridge the Electron preload exposes, backed by the main process's `ws` manager.
    const handlers = new Map<string, (event: LiveSocketEvent) => void>();
    sockets = createLiveSocketManager((id, event) => handlers.get(id)?.(event));
    let next = 0;
    vi.stubGlobal('window', {
      yapyap: {
        apiWebSocket(
          req: { url: string; headers?: Record<string, string>; protocols?: string[] },
          onEvent: (event: LiveSocketEvent) => void,
        ) {
          const id = `real-${(next += 1)}`;
          handlers.set(id, onEvent);
          sockets.open(id, req.url, req.headers, req.protocols);
          return {
            sendText: (text: string) => sockets.sendText(id, text),
            sendBinary: (data: Uint8Array) => sockets.sendBinary(id, data),
            close: (code?: number, discardPending?: boolean) => sockets.close(id, code, discardPending),
          };
        },
      },
    });
  });

  afterEach(() => {
    sockets.closeAll();
    vi.unstubAllGlobals();
  });

  for (const { id, env } of PROVIDERS) {
    const key = process.env[env]?.trim();
    const timeout = (LONG_RUN ? 100 : 20) * 1000 + 30_000;

    it.skipIf(!key)(`${id} transcribes ${LONG_RUN ? 'a long' : 'a short'} recording before the app's deadline`, async () => {
      const provider: ProviderConfig = { ...createDefaultProviders()[id], apiKey: key ?? '' };
      const live = startLiveTranscription(provider, { spokenLanguages: ['English'] });
      expect(live, `${id} did not start a live session`).toBeDefined();
      if (!live) return;

      try {
        await stream(live, wav);
        const deadline = liveFinishTimeoutMs(live);
        const stoppedAt = Date.now();
        const text = await live.finish();
        const finishMs = Date.now() - stoppedAt;
        const heard = LONG_RUN ? codeWordsInOrder(text) : keywordsHeard(text);
        const expected = LONG_RUN ? LONG_CODE_WORDS.length : FIXTURE_KEYWORDS.length;
        console.info(`[live:${id}]`, { finishMs, deadline, heard: `${heard.length}/${expected}`, text });

        expect(finishMs, `${id} finished after the app would have fallen back to upload`).toBeLessThan(deadline);
        if (LONG_RUN) {
          expect(heard, 'the long recording lost a sentence at a commit or turn boundary').toEqual(LONG_CODE_WORDS);
        } else {
          expect(heard.length, `expected most of: ${FIXTURE_TEXT}\ngot: ${text}`).toBeGreaterThanOrEqual(8);
        }
      } finally {
        live.abort();
      }
    }, timeout);
  }
});
