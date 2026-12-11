import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transcribeAudio } from '../../services/providers/engine';
import { LIVE_FINISH_TIMEOUT_MS, transcribeRecording } from '../../services/live/transcribe';
import type { LiveTranscription } from '../../services/live/types';
import type { ProviderConfig, ProviderId } from '../../types/app';

vi.mock('../../services/providers/engine', () => ({
  transcribeAudio: vi.fn(),
}));

const mockedTranscribeAudio = vi.mocked(transcribeAudio);

function makeProvider(id: ProviderId = 'deepgram'): ProviderConfig {
  return {
    id,
    name: id,
    apiKey: 'test-key',
    sttModel: 'nova-3',
    llmModel: '',
    status: 'idle',
  };
}

function fakeLive(
  result: Promise<string> | (() => Promise<string>),
  providerId: ProviderId = 'deepgram',
): LiveTranscription {
  return {
    providerId,
    input: { kind: 'container' },
    push: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    finish: vi.fn(() => (typeof result === 'function' ? result() : result)),
    abort: vi.fn(),
  };
}

describe('transcribeRecording', () => {
  const blob = new Blob(['audio'], { type: 'audio/webm' });
  const options = { dictionaryWords: ['Yap'], spokenLanguages: ['en'] };

  beforeEach(() => {
    vi.clearAllMocks();
    mockedTranscribeAudio.mockResolvedValue('uploaded');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses live text when it arrives', async () => {
    const live = fakeLive(Promise.resolve('  hello  '));
    const result = await transcribeRecording(live, blob, makeProvider('deepgram'), options);

    expect(result).toEqual({ text: 'hello', live: true });
    expect(mockedTranscribeAudio).not.toHaveBeenCalled();
    expect(live.abort).not.toHaveBeenCalled();
  });

  it('falls back when live rejects', async () => {
    const provider = makeProvider('deepgram');
    const live = fakeLive(Promise.reject(new Error('socket dropped')));
    const result = await transcribeRecording(live, blob, provider, options);

    expect(result).toEqual({ text: 'uploaded', live: false });
    expect(mockedTranscribeAudio).toHaveBeenCalledWith(blob, provider, options);
    expect(live.abort).toHaveBeenCalledTimes(1);
  });

  it('falls back when live is empty', async () => {
    const provider = makeProvider('deepgram');
    const live = fakeLive(Promise.resolve('   '));
    const result = await transcribeRecording(live, blob, provider, options);

    expect(result).toEqual({ text: 'uploaded', live: false });
    expect(mockedTranscribeAudio).toHaveBeenCalledWith(blob, provider, options);
    expect(live.abort).toHaveBeenCalledTimes(1);
  });

  it('falls back after the timeout and aborts live', async () => {
    vi.useFakeTimers();
    const provider = makeProvider('deepgram');
    const live = fakeLive(() => new Promise<string>(() => {}));

    const promise = transcribeRecording(live, blob, provider, options);
    await vi.advanceTimersByTimeAsync(LIVE_FINISH_TIMEOUT_MS);
    const result = await promise;

    expect(result).toEqual({ text: 'uploaded', live: false });
    expect(mockedTranscribeAudio).toHaveBeenCalledWith(blob, provider, options);
    expect(live.abort).toHaveBeenCalledTimes(1);
  });

  it('ignores a live session from another provider', async () => {
    const provider = makeProvider('groq');
    const live = fakeLive(Promise.resolve('hello'), 'deepgram');
    const result = await transcribeRecording(live, blob, provider, options);

    expect(result).toEqual({ text: 'uploaded', live: false });
    expect(live.abort).toHaveBeenCalledTimes(1);
    expect(live.finish).not.toHaveBeenCalled();
    expect(mockedTranscribeAudio).toHaveBeenCalledWith(blob, provider, options);
  });

  it('uploads when there is no live session', async () => {
    const provider = makeProvider('deepgram');
    const result = await transcribeRecording(undefined, blob, provider, options);

    expect(result).toEqual({ text: 'uploaded', live: false });
    expect(mockedTranscribeAudio).toHaveBeenCalledWith(blob, provider, options);
  });
});
