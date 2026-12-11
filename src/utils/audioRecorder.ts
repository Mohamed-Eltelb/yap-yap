import { createPcmResampler } from '../services/live/pcm';
import { pcmTapWorkletSource } from './pcmTapWorklet';
import { createRecordingClock } from './recordingClock';

export interface RecorderTaps {
  onChunk?: (chunk: Blob) => void;
  pcm?: {
    sampleRate: number;
    onFrame: (samples: Int16Array) => void;
    onError?: (err: unknown) => void;
  };
}
export interface RecorderSession {
  stop: () => Promise<{
    blob: Blob;
    durationMs: number;
    dataUrl: string;
    mimeType: string;
    /** False when the microphone never picked up a voice; undefined when it could not tell. */
    heardSpeech?: boolean;
  }>;
  cancel: () => void;
  /** Stops capturing until resume; the recording stays one file. */
  pause: () => void;
  resume: () => void;
}

// A frame counts as voice when the waveform swings this far from silence (0–128).
const VOICE_PEAK = 8;
// Background windows can pause the level meter, so it only judges after enough frames.
const FRAMES_TO_JUDGE = 30;

/** Whether a recording held a voice, from how many sampled frames were loud. */
export function heardSpeech(loudFrames: number, frames: number): boolean | undefined {
  if (loudFrames >= 3) return true;
  return frames < FRAMES_TO_JUDGE ? undefined : false;
}

let rnnoiseWasm: Promise<ArrayBuffer> | undefined;

/**
 * Runs the microphone through RNNoise, which removes noises the browser's own filter
 * misses (voices, traffic, dogs). Returns undefined when it can't load, so the caller
 * records the plain microphone instead.
 */
async function rnnoiseStream(audioCtx: AudioContext, source: MediaStreamAudioSourceNode) {
  try {
    const { loadRnnoise, RnnoiseWorkletNode } = await import('@sapphi-red/web-noise-suppressor');
    // Inlined, because the packaged app loads from file://, where fetch can't read files.
    const [{ default: workletSource }, { default: wasmUrl }, { default: simdUrl }] = await Promise.all([
      import('@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?raw'),
      import('@sapphi-red/web-noise-suppressor/rnnoise.wasm?url&inline'),
      import('@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url&inline'),
    ]);
    rnnoiseWasm ??= loadRnnoise({ url: wasmUrl, simdUrl });
    const wasmBinary = await rnnoiseWasm;
    const workletUrl = URL.createObjectURL(new Blob([workletSource], { type: 'text/javascript' }));
    try {
      await audioCtx.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
    const rnnoise = new RnnoiseWorkletNode(audioCtx, { wasmBinary, maxChannels: 1 });
    // RNNoise cleans only its first channel. Most microphones deliver two, which left the
    // second one silent: recordings played in the left ear only. Mixing the microphone
    // down to one channel first gives a mono recording that plays in both ears.
    rnnoise.channelCount = 1;
    rnnoise.channelCountMode = 'explicit';
    const output = audioCtx.createMediaStreamDestination();
    output.channelCount = 1;
    source.connect(rnnoise);
    rnnoise.connect(output);
    return { node: rnnoise as AudioNode, stream: output.stream };
  } catch (error) {
    rnnoiseWasm = undefined;
    console.warn('Strong noise reduction is unavailable; recording without it', error);
    return undefined;
  }
}

/** How many bars of voice levels the meters draw. */
const LEVEL_BANDS = 20;

/** A microphone opened for recording or testing, with its level analyser attached. */
interface OpenMicrophone {
  stream: MediaStream;
  audioCtx: AudioContext;
  analyser: AnalyserNode;
  tapNode: AudioNode;
  /** What gets recorded: the cleaned stream with strong noise reduction, else the microphone. */
  recorded: MediaStream;
  close: () => void;
}

/**
 * Opens a microphone exactly as dictation hears it. With fallback, a saved microphone that
 * is gone falls back to the default one; without it, opening that microphone fails.
 */
async function openMicrophone(
  deviceId: string | undefined,
  { strongNoiseReduction = false, fallback = true }: { strongNoiseReduction?: boolean; fallback?: boolean } = {},
): Promise<OpenMicrophone> {
  const defaultAudioConstraints: MediaTrackConstraints = {
    echoCancellation: true,
    // RNNoise replaces the browser's filter; running both muffles the voice.
    noiseSuppression: !strongNoiseReduction,
  };

  let stream: MediaStream;
  if (deviceId && deviceId !== 'default') {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...defaultAudioConstraints, deviceId: { exact: deviceId } },
      });
    } catch (error) {
      if (!fallback) throw error;
      // Fallback to default device if stored device was unplugged
      stream = await navigator.mediaDevices.getUserMedia({
        audio: defaultAudioConstraints,
      });
    }
  } else {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: defaultAudioConstraints,
    });
  }

  // Analyser for live waveform bars
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  // RNNoise works on 48 kHz audio.
  const audioCtx = strongNoiseReduction ? new AudioCtx({ sampleRate: 48000 }) : new AudioCtx();
  const source = audioCtx.createMediaStreamSource(stream);
  const filtered = strongNoiseReduction ? await rnnoiseStream(audioCtx, source) : undefined;
  const analyser = audioCtx.createAnalyser();
  // 256 points give ~190 Hz bins, so the bars can follow the voice range (up to ~4 kHz)
  // instead of mostly showing quiet high frequencies.
  analyser.fftSize = 256;
  // Little smoothing so the bars react at once, like a live meter.
  analyser.smoothingTimeConstant = 0.35;
  // Room noise sits below this, so the bars fall flat between words.
  analyser.minDecibels = -72;
  analyser.maxDecibels = -25;
  const tapNode = filtered?.node ?? source;
  tapNode.connect(analyser);

  return {
    stream,
    audioCtx,
    analyser,
    tapNode,
    recorded: filtered?.stream ?? stream,
    close: () => {
      stream.getTracks().forEach((t) => t.stop());
      void audioCtx.close().catch(() => {});
    },
  };
}

/** Reads one frame: the voice level per band, and how far the waveform swings (0–128). */
function createLevelReader(analyser: AnalyserNode) {
  const dataArray = new Uint8Array(analyser.frequencyBinCount);
  const waveform = new Uint8Array(analyser.fftSize);
  return () => {
    analyser.getByteFrequencyData(dataArray);
    analyser.getByteTimeDomainData(waveform);
    let peak = 0;
    for (const sample of waveform) peak = Math.max(peak, Math.abs(sample - 128));
    const levels: number[] = [];
    // Bins 1–20 cover roughly 190 Hz to 3.9 kHz, where speech carries its energy.
    for (let i = 0; i < LEVEL_BANDS; i++) {
      const val = dataArray[i + 1] ?? 0;
      levels.push(Math.min(1, (val / 255) * 1.3));
    }
    return { levels, peak };
  };
}

/** Whether a waveform swing is loud enough to count as a voice. */
function isVoicePeak(peak: number): boolean {
  return peak >= VOICE_PEAK;
}

/**
 * Opens a microphone the way dictation does and reports its levels, without recording.
 * Fails when that microphone can't open, so a missing one is not hidden by the default.
 * Returns a function that closes it.
 */
export async function startMicrophoneTest(
  deviceId: string | undefined,
  onLevels: (levels: number[]) => void,
  { strongNoiseReduction = false }: { strongNoiseReduction?: boolean } = {},
): Promise<() => void> {
  const mic = await openMicrophone(deviceId, { strongNoiseReduction, fallback: false });
  const read = createLevelReader(mic.analyser);
  // A timer, not requestAnimationFrame, so the meter keeps pace in a covered window.
  const timerId = setInterval(() => onLevels(read().levels), 1000 / 60);
  return () => {
    clearInterval(timerId);
    mic.close();
  };
}

interface PcmTapHandle {
  reset: () => void;
  flush: () => Promise<void>;
  close: () => void;
}

async function attachPcmTap(
  mic: OpenMicrophone,
  pcmConfig: NonNullable<RecorderTaps['pcm']>,
  isPaused: () => boolean,
  isStopped: () => boolean,
): Promise<PcmTapHandle | undefined> {
  let node: AudioWorkletNode | undefined;
  let sink: GainNode | undefined;
  const disconnectTap = () => {
    if (node) {
      node.port.onmessage = null;
      try {
        node.disconnect();
      } catch {
        // ignore
      }
      try {
        node.port.close();
      } catch {
        // ignore
      }
    }
    if (sink) {
      try {
        sink.disconnect();
      } catch {
        // ignore
      }
    }
  };

  try {
    const workletUrl = URL.createObjectURL(new Blob([pcmTapWorkletSource], { type: 'text/javascript' }));
    try {
      await mic.audioCtx.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
    node = new AudioWorkletNode(mic.audioCtx, 'yapyap-pcm-tap', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    const resampler = createPcmResampler(mic.audioCtx.sampleRate, pcmConfig.sampleRate);

    let resolveFlush: (() => void) | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;

    const finishFlush = () => {
      if (flushTimer !== undefined) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      if (resolveFlush) {
        const done = resolveFlush;
        resolveFlush = undefined;
        done();
      }
    };

    node.port.onmessage = (event: MessageEvent<{ samples?: Float32Array; final?: boolean }>) => {
      const { samples, final } = event.data ?? {};
      try {
        if (samples && samples.length > 0 && !isPaused() && (!isStopped() || final)) {
          const resampled = resampler.push(samples);
          if (resampled.length > 0) pcmConfig.onFrame(resampled);
        }
      } finally {
        if (final) finishFlush();
      }
    };

    // Route through a muted GainNode to destination so Chromium's pull-based audio graph
    // never prunes the worklet node as an unconnected leaf.
    sink = mic.audioCtx.createGain();
    sink.gain.value = 0;
    mic.tapNode.connect(node);
    node.connect(sink);
    sink.connect(mic.audioCtx.destination);

    const activeNode = node;
    return {
      reset: () => {
        resampler.reset();
        try {
          activeNode.port.postMessage('reset');
        } catch {
          // ignore
        }
      },
      flush: () =>
        new Promise<void>((resolve) => {
          if (isStopped()) {
            resolve();
            return;
          }
          resolveFlush = resolve;
          flushTimer = setTimeout(finishFlush, 150);
          try {
            activeNode.port.postMessage('flush');
          } catch {
            finishFlush();
          }
        }),
      close: () => {
        finishFlush();
        disconnectTap();
      },
    };
  } catch (err) {
    disconnectTap();
    pcmConfig.onError?.(err);
    return undefined;
  }
}

export async function startAudioRecording(
  deviceId: string | undefined,
  onLevels: (levels: number[]) => void,
  { strongNoiseReduction = false, taps }: { strongNoiseReduction?: boolean; taps?: RecorderTaps } = {},
): Promise<RecorderSession> {
  const mic = await openMicrophone(deviceId, { strongNoiseReduction });
  let pcmTap: PcmTapHandle | undefined;

  try {
    const preferredMimes = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';

    const recorder = mimeType
      ? new MediaRecorder(mic.recorded, { mimeType })
      : new MediaRecorder(mic.recorded);
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
        taps?.onChunk?.(e.data);
      }
    };

    const read = createLevelReader(mic.analyser);
    let frames = 0;
    let loudFrames = 0;
    let timerId: ReturnType<typeof setInterval> | undefined;
    let stopped = false;

    const clock = createRecordingClock();
    if (taps?.pcm) {
      pcmTap = await attachPcmTap(
        mic,
        taps.pcm,
        () => clock.paused,
        () => stopped,
      );
    }

    const tick = () => {
      if (stopped) return;
      // Nothing is recorded while paused, so the meter lies flat and nothing counts as voice.
      if (clock.paused) {
        onLevels(new Array(LEVEL_BANDS).fill(0));
        return;
      }
      const { levels, peak } = read();
      frames += 1;
      if (isVoicePeak(peak)) loudFrames += 1;
      onLevels(levels);
    };

    recorder.start(100);
    // A timer, not requestAnimationFrame: animation frames nearly stop while the main
    // window is minimized or covered, and the HUD meter then crawls at about 1 FPS.
    timerId = setInterval(tick, 1000 / 60);

    const cleanup = () => {
      stopped = true;
      clearInterval(timerId);
      pcmTap?.close();
      mic.close();
    };

    return {
      stop: () =>
        new Promise((resolve, reject) => {
          const stopRecorder = new Promise<void>((resRec, rejRec) => {
            recorder.onerror = () => {
              rejRec(new Error('Audio recording failed'));
            };
            recorder.onstop = () => resRec();
            // A recorder that already stopped on its own (the microphone went away) never fires
            // onstop again, so hand back what was captured instead of waiting forever.
            if (recorder.state !== 'inactive') recorder.stop();
            else resRec();
          });
          const flushPcm = pcmTap ? pcmTap.flush() : Promise.resolve();

          Promise.all([stopRecorder, flushPcm])
            .then(async () => {
              cleanup();
              const durationMs = Math.max(400, clock.elapsed());
              const actualMime = recorder.mimeType || mimeType || 'audio/webm';
              const blob = new Blob(chunks, { type: actualMime });
              const dataUrl = await blobToDataUrl(blob);
              resolve({ blob, durationMs, dataUrl, mimeType: actualMime, heardSpeech: heardSpeech(loudFrames, frames) });
            })
            .catch((err) => {
              cleanup();
              reject(err);
            });
        }),
      pause: () => {
        if (stopped || clock.paused || recorder.state !== 'recording') return;
        recorder.pause();
        clock.pause();
      },
      resume: () => {
        if (stopped || !clock.paused || recorder.state !== 'paused') return;
        pcmTap?.reset();
        recorder.resume();
        clock.resume();
      },
      cancel: () => {
        try {
          if (recorder.state !== 'inactive') recorder.stop();
        } catch {
          // ignore
        }
        cleanup();
      },
    };
  } catch (err) {
    pcmTap?.close();
    mic.close();
    throw err;
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'));
    reader.readAsDataURL(blob);
  });
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}
