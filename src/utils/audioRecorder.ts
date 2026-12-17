import { createPcmResampler } from '../services/live/pcm';
import { pcmTapWorkletSource } from './pcmTapWorklet';
import { createRecordingClock } from './recordingClock';
import { takeMicrophoneLease } from './microphoneLease';

/** How long stop waits for the live audio tap's last frame before giving up on live. */
export const PCM_FLUSH_TIMEOUT_MS = 750;

export interface RecorderTaps {
  onChunk?: (chunk: Blob) => void;
  pcm?: {
    sampleRate: number;
    onFrame: (samples: Int16Array) => void;
    onPause?: () => void;
    onResume?: () => void;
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
async function openMicrophoneUnlocked(
  deviceId: string | undefined,
  { strongNoiseReduction = false, fallback = true, signal }: { strongNoiseReduction?: boolean; fallback?: boolean; signal?: AbortSignal },
  release: () => void,
): Promise<OpenMicrophone> {
  signal?.throwIfAborted();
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
      if (!fallback || signal?.aborted) throw error;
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
  let audioCtx: AudioContext | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    stream.getTracks().forEach((track) => track.stop());
    void audioCtx?.close().catch(() => {});
    release();
  };
  signal?.addEventListener('abort', close, { once: true });
  try {
    signal?.throwIfAborted();
    // RNNoise works on 48 kHz audio.
    audioCtx = strongNoiseReduction ? new AudioCtx({ sampleRate: 48000 }) : new AudioCtx();
    const source = audioCtx.createMediaStreamSource(stream);
    const filtered = strongNoiseReduction ? await rnnoiseStream(audioCtx, source) : undefined;
    signal?.throwIfAborted();
    const analyser = audioCtx.createAnalyser();
    // 256 points give ~190 Hz bins so the bars follow the voice range up to ~4 kHz.
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.35;
    // Room noise sits below this, so the bars fall flat between words.
    analyser.minDecibels = -72;
    analyser.maxDecibels = -25;
    const tapNode = filtered?.node ?? source;
    tapNode.connect(analyser);

    return { stream, audioCtx, analyser, tapNode, recorded: filtered?.stream ?? stream, close };
  } catch (err) {
    close();
    throw err;
  }
}

async function openMicrophone(
  deviceId: string | undefined,
  options: Parameters<typeof openMicrophoneUnlocked>[1] = {},
): Promise<OpenMicrophone> {
  options.signal?.throwIfAborted();
  const release = takeMicrophoneLease();
  try {
    return await openMicrophoneUnlocked(deviceId, options, release);
  } catch (error) {
    release();
    throw error;
  }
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
  pause: () => void;
  resume: () => void;
  flush: () => Promise<void>;
  close: () => void;
}

async function attachPcmTap(
  mic: OpenMicrophone,
  pcmConfig: NonNullable<RecorderTaps['pcm']>,
): Promise<PcmTapHandle | undefined> {
  let node: AudioWorkletNode | undefined;
  let sink: GainNode | undefined;
  const lowpass: BiquadFilterNode[] = [];
  const disconnectTap = () => {
    for (const filter of lowpass) {
      try {
        filter.disconnect();
      } catch {
        // ignore
      }
    }
    if (node) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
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
    let paused = false;
    let closed = false;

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

    const close = () => {
      if (closed) return;
      closed = true;
      finishFlush();
      disconnectTap();
    };
    const fail = (err: unknown) => {
      close();
      pcmConfig.onError?.(err);
    };
    node.onprocessorerror = () => fail(new Error('Live audio processor stopped unexpectedly'));
    node.port.onmessage = (event: MessageEvent<{ samples?: Float32Array; final?: boolean; paused?: boolean }>) => {
      const { samples, final, paused: pausedMessage } = event.data ?? {};
      try {
        // Frames posted before pause must reach the adapter before it closes its turn.
        if (samples?.length && !paused) {
          const resampled = resampler.push(samples);
          if (resampled.length > 0) pcmConfig.onFrame(resampled);
        }
        if (pausedMessage === true) {
          paused = true;
          pcmConfig.onPause?.();
        } else if (pausedMessage === false) {
          paused = false;
          resampler.reset();
          pcmConfig.onResume?.();
        }
      } catch (err) {
        fail(err);
      } finally {
        if (final) finishFlush();
      }
    };

    // Route through a muted GainNode to destination so Chromium's pull-based audio graph
    // never prunes the worklet node as an unconnected leaf.
    sink = mic.audioCtx.createGain();
    sink.gain.value = 0;
    // Downsampling by interpolation alone folds sound above the new Nyquist limit
    // (such as 's' sounds) back into the speech band. Two lowpass stages remove it first.
    let input: AudioNode = mic.tapNode;
    if (mic.audioCtx.sampleRate > pcmConfig.sampleRate) {
      for (let stage = 0; stage < 2; stage++) {
        const filter = mic.audioCtx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = pcmConfig.sampleRate * 0.45;
        filter.Q.value = Math.SQRT1_2;
        input.connect(filter);
        input = filter;
        lowpass.push(filter);
      }
    }
    input.connect(node);
    node.connect(sink);
    sink.connect(mic.audioCtx.destination);

    const activeNode = node;
    const sendCommand = (command: 'pause' | 'resume' | 'flush') => {
      if (closed) return;
      try {
        activeNode.port.postMessage(command);
      } catch (err) {
        fail(err);
      }
    };
    return {
      pause: () => sendCommand('pause'),
      resume: () => sendCommand('resume'),
      flush: () =>
        new Promise<void>((resolve) => {
          if (closed) {
            resolve();
            return;
          }
          resolveFlush = resolve;
          flushTimer = setTimeout(() => fail(new Error('Live audio did not finish flushing')), PCM_FLUSH_TIMEOUT_MS);
          sendCommand('flush');
        }),
      close,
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
  { strongNoiseReduction = false, taps, signal, onSpeechFrame, maxQuietLeadInMs }: {
    strongNoiseReduction?: boolean;
    taps?: RecorderTaps;
    signal?: AbortSignal;
    /** The same waveform detector used to reject silent dictation. Not called if the analyser is suspended. */
    onSpeechFrame?: (voiced: boolean) => void;
    /** Optional voice-session cap: rotate only a fully quiet segment, keeping the same mic stream. */
    maxQuietLeadInMs?: number;
  } = {},
): Promise<RecorderSession> {
  const mic = await openMicrophone(deviceId, { strongNoiseReduction, signal });
  let pcmTap: PcmTapHandle | undefined;

  try {
    const preferredMimes = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';

    const makeCapture = () => {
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
      return { recorder, chunks };
    };
    let capture = makeCapture();

    const read = createLevelReader(mic.analyser);
    let frames = 0;
    let loudFrames = 0;
    let timerId: ReturnType<typeof setInterval> | undefined;
    let stopped = false;

    if (taps?.pcm) {
      pcmTap = await attachPcmTap(mic, taps.pcm);
    }
    const clock = createRecordingClock();
    let segmentStart = 0;
    let lastVoicedAt = -Infinity;
    let finishing = false;
    let rotateQuiet = !!onSpeechFrame && !taps && (maxQuietLeadInMs ?? 0) > 0;

    const tick = () => {
      if (stopped) return;
      // Nothing is recorded while paused, so the meter lies flat and nothing counts as voice.
      if (clock.paused) {
        onLevels(new Array(LEVEL_BANDS).fill(0));
        return;
      }
      const { levels, peak } = read();
      if (!onSpeechFrame || mic.audioCtx.state === 'running') {
        const voiced = isVoicePeak(peak);
        frames += 1;
        if (voiced) {
          loudFrames += 1;
          if (rotateQuiet) lastVoicedAt = clock.elapsed();
        }
        onSpeechFrame?.(voiced);
        if (rotateQuiet && !finishing && !voiced) {
          const now = clock.elapsed();
          if (now - segmentStart >= maxQuietLeadInMs! && now - lastVoicedAt >= 1_500) {
            try {
              // Each segment has its own valid container header. Never discard chunks
              // from a still-active container, or reopen the mic/steal its lease here.
              const replacement = makeCapture();
              replacement.recorder.start(100);
              const previous = capture.recorder;
              capture = replacement;
              segmentStart = now;
              frames = loudFrames = 0;
              previous.ondataavailable = null;
              if (previous.state !== 'inactive') previous.stop();
            } catch {
              // A failed encoder replacement must not spin on every meter tick.
              rotateQuiet = false;
            }
          }
        }
      }
      onLevels(levels);
    };

    capture.recorder.start(100);
    // Assistant capture can be initiated through a global shortcut while this window is hidden.
    // If autoplay suspended analysis, try to resume it without delaying capture or manual Stop.
    if (onSpeechFrame && mic.audioCtx.state === 'suspended') void mic.audioCtx.resume().catch(() => {});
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
          finishing = true;
          const { recorder, chunks } = capture;
          const stopRecorder = new Promise<{ durationMs: number; heardSpeech?: boolean }>((resRec, rejRec) => {
            recorder.onerror = () => {
              rejRec(new Error('Audio recording failed'));
            };
            const finishRecorder = () => {
              clearInterval(timerId);
              resRec({ durationMs: Math.max(400, clock.elapsed() - segmentStart), heardSpeech: heardSpeech(loudFrames, frames) });
            };
            recorder.onstop = finishRecorder;
            // A recorder that already stopped on its own (the microphone went away) never fires
            // onstop again, so hand back what was captured instead of waiting forever.
            if (recorder.state !== 'inactive') recorder.stop();
            else finishRecorder();
          });
          const flushPcm = pcmTap ? pcmTap.flush() : Promise.resolve();

          Promise.all([stopRecorder, flushPcm])
            .then(async ([recorded]) => {
              cleanup();
              const actualMime = recorder.mimeType || mimeType || 'audio/webm';
              const blob = new Blob(chunks, { type: actualMime });
              const dataUrl = await blobToDataUrl(blob);
              resolve({ blob, ...recorded, dataUrl, mimeType: actualMime });
            })
            .catch((err) => {
              cleanup();
              reject(err);
            });
        }),
      pause: () => {
        const { recorder } = capture;
        if (stopped || clock.paused || recorder.state !== 'recording') return;
        recorder.pause();
        clock.pause();
        pcmTap?.pause();
      },
      resume: () => {
        const { recorder } = capture;
        if (stopped || !clock.paused || recorder.state !== 'paused') return;
        recorder.resume();
        clock.resume();
        pcmTap?.resume();
      },
      cancel: () => {
        const { recorder } = capture;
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
