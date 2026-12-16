import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transcribeAudio } from '../../services/providers/engine';
import {
  LIVE_FINISH_MAX_TIMEOUT_MS,
  LIVE_FINISH_TIMEOUT_MS,
  liveFinishTimeoutMs,
  transcribeRecording,
} from '../../services/live/transcribe';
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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

  it('waits longer when the session still has unfinalized audio at stop', async () => {
    vi.useFakeTimers();
    const provider = makeProvider('openai');
    let resolveLive!: (text: string) => void;
    const live = {
      ...fakeLive(() => new Promise<string>((resolve) => { resolveLive = resolve; }), 'openai'),
      pendingAudioMs: vi.fn(() => 50_000),
    };
    expect(liveFinishTimeoutMs(live)).toBe(LIVE_FINISH_TIMEOUT_MS + 5_000);

    const promise = transcribeRecording(live, blob, provider, options);
    await vi.advanceTimersByTimeAsync(LIVE_FINISH_TIMEOUT_MS + 1_000);
    expect(live.abort).not.toHaveBeenCalled();
    resolveLive('long live text');

    await expect(promise).resolves.toEqual({ text: 'long live text', live: true });
    expect(mockedTranscribeAudio).not.toHaveBeenCalled();
  });

  it('caps the scaled live deadline', () => {
    const live = { ...fakeLive(Promise.resolve('')), pendingAudioMs: () => 10 * 60_000 };
    expect(liveFinishTimeoutMs(live)).toBe(LIVE_FINISH_MAX_TIMEOUT_MS);
    expect(liveFinishTimeoutMs(fakeLive(Promise.resolve('')))).toBe(LIVE_FINISH_TIMEOUT_MS);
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

  it('aborts pending live finish via AbortSignal without falling back to transcribeAudio', async () => {
    const provider = makeProvider('deepgram');
    const live = fakeLive(() => new Promise<string>(() => {}));
    const controller = new AbortController();

    const promise = transcribeRecording(live, blob, provider, options, controller.signal);
    controller.abort();
    const result = await promise;

    expect(result).toEqual({ text: '', live: false });
    expect(live.abort).toHaveBeenCalledTimes(1);
    expect(mockedTranscribeAudio).not.toHaveBeenCalled();
  });

  it('aborts immediately without calling finish or transcribeAudio when signal is already aborted', async () => {
    const provider = makeProvider('deepgram');
    const live = fakeLive(Promise.resolve('hello'));
    const controller = new AbortController();
    controller.abort();

    const result = await transcribeRecording(live, blob, provider, options, controller.signal);

    expect(result).toEqual({ text: '', live: false });
    expect(live.finish).not.toHaveBeenCalled();
    expect(live.abort).toHaveBeenCalledTimes(1);
    expect(mockedTranscribeAudio).not.toHaveBeenCalled();
  });

  it('compare mode also uploads and logs both', async () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => (key === 'yapyap.liveCompare' ? '1' : null)),
    });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    let resolveUpload!: (value: string) => void;
    mockedTranscribeAudio.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const provider = makeProvider('deepgram');
    const live = fakeLive(Promise.resolve('  hello  '));

    const result = await transcribeRecording(live, blob, provider, options);

    expect(result).toEqual({ text: 'hello', live: true });
    expect(mockedTranscribeAudio).toHaveBeenCalledTimes(1);
    expect(mockedTranscribeAudio).toHaveBeenCalledWith(blob, provider, options);
    expect(infoSpy).not.toHaveBeenCalled();

    resolveUpload('  uploaded text  ');
    await vi.waitFor(() => {
      expect(infoSpy).toHaveBeenCalledTimes(1);
    });

    expect(infoSpy).toHaveBeenCalledWith(
      '[live] compare',
      expect.objectContaining({
        providerId: 'deepgram',
        model: 'nova-3',
        liveText: 'hello',
        uploadText: 'uploaded text',
        liveMs: expect.any(Number),
        uploadMs: expect.any(Number),
      }),
    );
  });

  it('compare mode warns without failing if background upload rejects', async () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => (key === 'yapyap.liveCompare' ? '1' : null)),
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockedTranscribeAudio.mockRejectedValue(new Error('network down'));

    const provider = makeProvider('deepgram');
    const live = fakeLive(Promise.resolve('hello'));

    const result = await transcribeRecording(live, blob, provider, options);

    expect(result).toEqual({ text: 'hello', live: true });
    await vi.waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        '[live] compare upload failed',
        expect.objectContaining({
          providerId: 'deepgram',
          model: 'nova-3',
          error: 'network down',
        }),
      );
    });
  });

  it('starts the comparison upload while live is pending and reuses it on fallback', async () => {
    vi.stubGlobal('localStorage', { getItem: () => '1' });
    let rejectLive!: (error: Error) => void;
    const live = fakeLive(new Promise((_resolve, reject) => { rejectLive = reject; }));
    const transcription = transcribeRecording(live, blob, makeProvider('deepgram'), options);

    expect(mockedTranscribeAudio).toHaveBeenCalledTimes(1);
    rejectLive(new Error('socket closed'));
    await expect(transcription).resolves.toEqual({ text: 'uploaded', live: false });
    expect(mockedTranscribeAudio).toHaveBeenCalledTimes(1);
  });
});
