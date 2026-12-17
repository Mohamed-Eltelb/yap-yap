// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PCM_FLUSH_TIMEOUT_MS, startAudioRecording } from '../utils/audioRecorder';
import { pcmTapWorkletSource } from '../utils/pcmTapWorklet';

interface MockWorkletMessageEvent {
  data: { samples?: Float32Array; final?: boolean; paused?: boolean };
}

class FakeMessagePort {
  onmessage: ((event: MockWorkletMessageEvent) => void) | null = null;
  postMessage = vi.fn((msg: unknown) => {
    if (msg === 'flush' && this.autoFlush) {
      queueMicrotask(() => {
        this.emit(this.flushSamples, true);
      });
    }
  });
  close = vi.fn();
  autoFlush = true;
  flushSamples = new Float32Array(0);

  emit(samples: Float32Array, final = false) {
    this.onmessage?.({ data: { samples, final } });
  }
}

class FakeAudioWorkletNode {
  options: AudioWorkletNodeOptions | undefined;
  port = new FakeMessagePort();
  connect = vi.fn();
  disconnect = vi.fn();
  constructor(_ctx: AudioContext, _name: string, options?: AudioWorkletNodeOptions) {
    this.options = options;
    lastWorkletNode = this;
  }
}

class FakeMediaRecorder {
  static isTypeSupported = vi.fn((mime: string) => mime === 'audio/webm;codecs=opus');
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  trailingChunk: Blob | null = new Blob([new Uint8Array([9, 10])], { type: 'audio/webm' });

  constructor(_stream: MediaStream, opts?: { mimeType?: string }) {
    this.mimeType = opts?.mimeType ?? 'audio/webm';
    lastRecorder = this;
  }

  start(_timeslice?: number) {
    this.state = 'recording';
  }

  pause() {
    this.state = 'paused';
  }

  resume() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    if (this.trailingChunk) {
      this.ondataavailable?.({ data: this.trailingChunk });
    }
    this.onstop?.();
  }

  emitChunk(blob: Blob) {
    this.ondataavailable?.({ data: blob });
  }
}

interface FakeGainNode {
  gain: { value: number };
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

let lastRecorder: FakeMediaRecorder | undefined;
let lastWorkletNode: FakeAudioWorkletNode | undefined;
let lastGainNode: FakeGainNode | undefined;
let fakeDestination: object;
let addModuleMock: ReturnType<typeof vi.fn>;
let trackStopMock: ReturnType<typeof vi.fn>;
let audioCtxCloseMock: ReturnType<typeof vi.fn>;
let sourceConnectMock: ReturnType<typeof vi.fn>;
let biquadFilters: Array<{ type: string; frequency: { value: number }; Q: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }>;

beforeEach(() => {
  lastRecorder = undefined;
  lastWorkletNode = undefined;
  lastGainNode = undefined;
  fakeDestination = {};
  addModuleMock = vi.fn().mockResolvedValue(undefined);
  trackStopMock = vi.fn();
  audioCtxCloseMock = vi.fn().mockResolvedValue(undefined);
  sourceConnectMock = vi.fn();
  biquadFilters = [];

  const fakeStream = {
    getTracks: () => [{ stop: trackStopMock }],
  } as unknown as MediaStream;

  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: vi.fn().mockResolvedValue(fakeStream),
    },
  });

  const fakeAnalyser = {
    fftSize: 256,
    frequencyBinCount: 128,
    smoothingTimeConstant: 0,
    minDecibels: -100,
    maxDecibels: -30,
    getByteFrequencyData: vi.fn(),
    getByteTimeDomainData: vi.fn((arr: Uint8Array) => arr.fill(128)),
  };

  class FakeAudioContext {
    state = 'running';
    sampleRate = 48000;
    destination = fakeDestination;
    audioWorklet = { addModule: addModuleMock };
    createMediaStreamSource = vi.fn(() => ({ connect: sourceConnectMock }));
    createAnalyser = vi.fn(() => fakeAnalyser);
    createBiquadFilter = vi.fn(() => {
      const filter = {
        type: 'allpass',
        frequency: { value: 350 },
        Q: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      biquadFilters.push(filter);
      return filter;
    });
    createGain = vi.fn(() => {
      lastGainNode = {
        gain: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      return lastGainNode;
    });
    close = audioCtxCloseMock;
  }

  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:mock-worklet');
  } else {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-worklet');
  }
  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = vi.fn();
  } else {
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('startAudioRecording taps', () => {
  it('releases the microphone if building the audio graph fails', async () => {
    vi.stubGlobal('AudioContext', class {
      close = audioCtxCloseMock;
      createMediaStreamSource() {
        throw new Error('Audio graph failed');
      }
    });

    await expect(startAudioRecording(undefined, () => {})).rejects.toThrow('Audio graph failed');
    expect(trackStopMock).toHaveBeenCalledTimes(1);
    expect(audioCtxCloseMock).toHaveBeenCalledTimes(1);
  });

  it('rolls over quiet assistant audio without closing or reacquiring the same stream', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const session = await startAudioRecording(undefined, () => {}, {
      onSpeechFrame: () => {}, maxQuietLeadInMs: 500,
    });
    let stopped = false;
    try {
      const original = lastRecorder!;
      original.emitChunk(new Blob(['old quiet container']));
      vi.advanceTimersByTime(600);
      const replacement = lastRecorder!;
      expect(replacement).not.toBe(original);
      expect(original.state).toBe('inactive');
      expect(replacement.state).toBe('recording');
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
      expect(trackStopMock).not.toHaveBeenCalled();
      replacement.trailingChunk = null;
      replacement.emitChunk(new Blob(['new']));
      const result = await session.stop();
      stopped = true;
      expect(result.blob.size).toBe(3);
      expect(trackStopMock).toHaveBeenCalledOnce();
    } finally {
      if (!stopped) session.cancel();
    }
  });

  it('forwards each chunk to onChunk', async () => {
    const chunks: Blob[] = [];
    const session = await startAudioRecording(undefined, () => {}, {
      taps: { onChunk: (chunk) => chunks.push(chunk) },
    });

    const c1 = new Blob([new Uint8Array([1, 2])], { type: 'audio/webm' });
    const c2 = new Blob([new Uint8Array([3, 4, 5])], { type: 'audio/webm' });
    lastRecorder!.trailingChunk = null;
    lastRecorder!.emitChunk(c1);
    lastRecorder!.emitChunk(c2);

    expect(chunks).toEqual([c1, c2]);
    const result = await session.stop();
    expect(result.blob.size).toBe(5);
  });

  it('delivers the final chunk before stop resolves', async () => {
    const events: string[] = [];
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        onChunk: () => {
          events.push('chunk');
        },
      },
    });

    await session.stop().then(() => {
      events.push('resolved');
    });

    expect(events).toEqual(['chunk', 'resolved']);
  });

  it('flushes buffered PCM samples before stop resolves', async () => {
    const frames: Int16Array[] = [];
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: (samples) => frames.push(samples),
        },
      },
    });

    // 480 samples at 48 kHz -> 160 samples at 16 kHz
    lastWorkletNode!.port.flushSamples = new Float32Array(480).fill(0.5);

    let resolved = false;
    const stopPromise = session.stop().then(() => {
      resolved = true;
    });
    await stopPromise;

    expect(resolved).toBe(true);
    expect(lastWorkletNode!.port.postMessage).toHaveBeenCalledWith('flush');
    expect(frames.length).toBe(1);
    expect(frames[0].length).toBe(160);
  });

  it('still resolves stop immediately if onFrame throws during final flush', async () => {
    const onError = vi.fn();
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: () => {
            throw new Error('onFrame boom');
          },
          onError,
        },
      },
    });

    lastWorkletNode!.port.autoFlush = false;
    lastWorkletNode!.port.postMessage.mockImplementation((msg: unknown) => {
      if (msg === 'flush') {
        queueMicrotask(() => {
          lastWorkletNode!.port.emit(new Float32Array(480).fill(0.5), true);
        });
      }
    });

    const result = await session.stop();
    expect(result.blob.size).toBeGreaterThan(0);
    expect(onError).toHaveBeenCalledWith(new Error('onFrame boom'));
  });

  it('resolves stop within the flush timeout if the worklet never answers flush', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: () => {},
          onError,
        },
      },
    });

    lastWorkletNode!.port.autoFlush = false;
    await vi.advanceTimersByTimeAsync(700);

    let resolved = false;
    const stopPromise = session.stop().then((recording) => {
      resolved = true;
      return recording;
    });

    await vi.advanceTimersByTimeAsync(PCM_FLUSH_TIMEOUT_MS - 5);
    expect(resolved).toBe(false);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    await expect(stopPromise).resolves.toMatchObject({ durationMs: 700 });

    expect(resolved).toBe(true);
    expect(onError).toHaveBeenCalledWith(new Error('Live audio did not finish flushing'));
  });

  it('drops PCM frames while paused and resets resampler on resume', async () => {
    const frames: Int16Array[] = [];
    const events: string[] = [];
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: (samples) => {
            frames.push(samples);
            events.push('audio');
          },
          onPause: () => { events.push('pause'); },
          onResume: () => { events.push('resume'); },
        },
      },
    });

    // First frame while recording: ends with +1.0
    const first = new Float32Array(481).fill(1.0);
    lastWorkletNode!.port.emit(first);
    expect(frames.length).toBe(1);

    session.pause();
    expect(lastWorkletNode!.port.postMessage).toHaveBeenCalledWith('pause');
    lastWorkletNode!.port.emit(new Float32Array(32).fill(1.0));
    lastWorkletNode!.port.onmessage?.({ data: { paused: true } });
    lastWorkletNode!.port.emit(new Float32Array(480).fill(0.25));
    expect(frames.length).toBe(2);

    session.resume();
    expect(lastWorkletNode!.port.postMessage).toHaveBeenCalledWith('resume');
    lastWorkletNode!.port.onmessage?.({ data: { paused: false } });
    // After reset, the first output sample of the resumed chunk must come purely from -1.0,
    // not interpolated against the pre-pause +1.0 sample.
    lastWorkletNode!.port.emit(new Float32Array(480).fill(-1.0));
    expect(frames.length).toBe(3);
    expect(frames[2][0]).toBe(-32768);
    expect(events).toEqual(['audio', 'audio', 'pause', 'resume', 'audio']);

    lastWorkletNode!.port.flushSamples = new Float32Array(0);
    await session.stop();
  });

  it('routes the PCM worklet through a muted GainNode to destination and cleans it up', async () => {
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: () => {},
        },
      },
    });

    expect(lastWorkletNode!.options).toEqual({
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    expect(lastGainNode).toBeDefined();
    expect(lastGainNode!.gain.value).toBe(0);
    expect(lastWorkletNode!.connect).toHaveBeenCalledWith(lastGainNode);
    expect(lastGainNode!.connect).toHaveBeenCalledWith(fakeDestination);

    // 48 kHz down to 16 kHz goes through two lowpass stages below the new Nyquist limit.
    expect(biquadFilters).toHaveLength(2);
    for (const filter of biquadFilters) {
      expect(filter.type).toBe('lowpass');
      expect(filter.frequency.value).toBe(7200);
    }
    expect(sourceConnectMock).toHaveBeenCalledWith(biquadFilters[0]);
    expect(biquadFilters[0].connect).toHaveBeenCalledWith(biquadFilters[1]);
    expect(biquadFilters[1].connect).toHaveBeenCalledWith(lastWorkletNode);

    await session.stop();
    expect(lastWorkletNode!.disconnect).toHaveBeenCalled();
    expect(lastGainNode!.disconnect).toHaveBeenCalled();
    for (const filter of biquadFilters) expect(filter.disconnect).toHaveBeenCalled();
  });

  it('skips the lowpass when the context rate is not above the target rate', async () => {
    const session = await startAudioRecording(undefined, () => {}, {
      taps: { pcm: { sampleRate: 48000, onFrame: () => {} } },
    });
    expect(biquadFilters).toHaveLength(0);
    expect(sourceConnectMock).toHaveBeenCalledWith(lastWorkletNode);
    session.cancel();
  });

  it('prevents another session from opening the microphone until the existing session cancels', async () => {
    const first = await startAudioRecording(undefined, () => {});
    try {
      await expect(startAudioRecording(undefined, () => {})).rejects.toThrow('already in use');
    } finally {
      first.cancel();
    }
    const next = await startAudioRecording(undefined, () => {});
    next.cancel();
  });

  it('adds no worklet without a pcm tap', async () => {
    const session = await startAudioRecording(undefined, () => {}, {
      taps: { onChunk: () => {} },
    });
    expect(addModuleMock).not.toHaveBeenCalled();
    await session.stop();
  });

  it('degrades cleanly if worklet setup fails', async () => {
    const err = new Error('worklet boom');
    addModuleMock.mockRejectedValueOnce(err);
    const onError = vi.fn();

    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: () => {},
          onError,
        },
      },
    });

    expect(onError).toHaveBeenCalledWith(err);
    const result = await session.stop();
    expect(result.blob.size).toBeGreaterThan(0);
  });

  it('disconnects the tap on cancel', async () => {
    const session = await startAudioRecording(undefined, () => {}, {
      taps: {
        pcm: {
          sampleRate: 16000,
          onFrame: () => {},
        },
      },
    });

    session.cancel();

    expect(lastWorkletNode!.disconnect).toHaveBeenCalled();
    expect(lastGainNode!.disconnect).toHaveBeenCalled();
    expect(lastWorkletNode!.port.close).toHaveBeenCalled();
    expect(trackStopMock).toHaveBeenCalled();
    expect(audioCtxCloseMock).toHaveBeenCalled();
  });
});

describe('pcmTapWorkletSource', () => {
  it('flushes the pre-pause tail, skips paused audio, and buffers resumed samples', () => {
    let RegisteredProcessor:
      | (new () => {
          port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: ReturnType<typeof vi.fn> };
          process: (inputs: Float32Array[][]) => boolean;
        })
      | undefined;

    class BaseProcessor {
      port = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        postMessage: vi.fn(),
      };
    }

    const factory = new Function(
      'AudioWorkletProcessor',
      'registerProcessor',
      'sampleRate',
      pcmTapWorkletSource,
    );
    factory(
      BaseProcessor,
      (_name: string, ctor: typeof RegisteredProcessor) => {
        RegisteredProcessor = ctor;
      },
      48000,
    );

    const processor = new RegisteredProcessor!();
    processor.process([[new Float32Array(256).fill(0.5)]]);
    processor.port.onmessage?.({ data: 'pause' });
    processor.process([[new Float32Array(512).fill(0.75)]]);
    processor.port.onmessage?.({ data: 'resume' });
    processor.process([[new Float32Array(128).fill(-0.25)]]);
    processor.port.onmessage?.({ data: 'flush' });

    expect(processor.port.postMessage).toHaveBeenCalledTimes(4);
    expect(processor.port.postMessage.mock.calls[0][0]).toEqual({
      samples: new Float32Array(256).fill(0.5),
      final: false,
    });
    expect(processor.port.postMessage.mock.calls[1][0]).toEqual({ paused: true });
    expect(processor.port.postMessage.mock.calls[2][0]).toEqual({ paused: false });
    const [payload] = processor.port.postMessage.mock.calls[3] as [{ samples: Float32Array; final: boolean }];
    expect(payload.final).toBe(true);
    expect(payload.samples.length).toBe(128);
    expect(payload.samples[0]).toBe(-0.25);
  });
});
