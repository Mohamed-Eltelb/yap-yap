// Listens while the assistant works: one utterance after another, each sent to speech-to-text. It never takes the
// microphone from a dictation, and stops for a turn of its own that needs it.
import { transcribeRecording } from '../services/live/transcribe';
import type { ProviderConfig } from '../types/app';
import { startAudioRecording, type RecorderSession } from './audioRecorder';

const PAUSE_MS = 500;
const MIN_VOICED_FRAMES = 3;
const MAX_UTTERANCE_MS = 20_000;
const RETRY_MS = 1_000;
const MAX_TRIES = 5;

type EarsOptions = {
  provider: ProviderConfig | undefined;
  microphoneId: string;
  strongNoiseReduction: boolean;
  spokenLanguages: string[];
  languageVariants: string[];
  dictionaryWords?: string[];
};

let quiet: (() => Promise<void>) | undefined;
/** For a dictation: resolves once the microphone is free. Undefined when nothing listens, so that it waits for nothing. */
export const quietAssistantEars = () => quiet?.();

export function createDesktopAssistantEars(options: () => EarsOptions, heard: (text: string) => void, changed: (on: boolean) => void) {
  let running: AbortController | undefined;
  /** Resolves once the last round has let go of the microphone. */
  let over = Promise.resolve();

  /** One utterance, or undefined when there was only silence. The next one is recorded while this one is transcribed. */
  async function record(signal: AbortSignal): Promise<Blob | undefined> {
    const { microphoneId, strongNoiseReduction } = options();
    let recorder: RecorderSession | undefined;
    let voiced = 0;
    let last = 0;
    let began = 0;
    let finish: () => void = () => {};
    const finished = new Promise<void>(resolve => { finish = resolve; });
    signal.addEventListener('abort', finish, { once: true });
    const check = setInterval(() => {
      const now = performance.now();
      if (voiced >= MIN_VOICED_FRAMES && (now - last > PAUSE_MS || now - began > MAX_UTTERANCE_MS)) finish();
    }, 50);
    try {
      recorder = await startAudioRecording(microphoneId === 'default' ? undefined : microphoneId, () => {}, {
        strongNoiseReduction, signal, maxQuietLeadInMs: PAUSE_MS * 2,
        onSpeechFrame: isVoice => {
          if (!isVoice) return;
          const now = performance.now();
          if (voiced < MIN_VOICED_FRAMES && now - last > 250) voiced = 0;
          if (voiced++ === 0) began = now;
          last = now;
        },
      });
      await finished;
      if (signal.aborted) return undefined;
      const { blob, heardSpeech } = await recorder.stop();
      recorder = undefined;
      return blob.size && heardSpeech !== false ? blob : undefined;
    } finally {
      clearInterval(check);
      signal.removeEventListener('abort', finish);
      recorder?.cancel();
    }
  }

  async function listen(signal: AbortSignal) {
    let failures = 0;
    /** Transcripts arrive in the order they were spoken. */
    let order = Promise.resolve();
    while (!signal.aborted) {
      try {
        const blob = await record(signal);
        failures = 0;
        const { provider, spokenLanguages, languageVariants, dictionaryWords } = options();
        if (!blob || !provider) continue;
        const text = transcribeRecording(undefined, blob, provider, { spokenLanguages, languageVariants, dictionaryWords }, signal)
          .then(result => result.text.trim(), () => '');
        order = order.then(() => text).then(words => { if (words && !signal.aborted) heard(words); });
      } catch {
        // The microphone is busy or gone. The task goes on without it.
        if (signal.aborted || ++failures > MAX_TRIES) return;
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, RETRY_MS);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    }
  }

  /** Resolves once the microphone is free. */
  function stop(): Promise<void> {
    if (running) {
      running.abort();
      running = undefined;
      quiet = undefined;
      changed(false);
    }
    return over;
  }

  return {
    /** Does nothing when it already listens. */
    start() {
      if (running) return;
      const own = running = new AbortController();
      quiet = stop;
      changed(true);
      over = over.then(() => listen(own.signal)).then(() => { if (running === own) void stop(); });
    },
    stop,
  };
}
