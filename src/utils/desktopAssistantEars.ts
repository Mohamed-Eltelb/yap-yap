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

/** Speech recognition writes music and noise down as “[music]”, “(coughs)” or “♪”. When that is all, nobody said anything. */
export const isNoise = (words: string) => !/[\p{L}\p{N}]/u.test(words.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ''));

export function createDesktopAssistantEars(options: () => EarsOptions, heard: (text: string) => void, changed: (on: boolean) => void) {
  type Round = {
    /** Ends everything at once. */
    all: AbortController;
    /** Ends only the recording: what was said is still transcribed. */
    mic: AbortController;
    /** No utterance after the one that is being spoken. */
    last?: true;
    voiced: number;
    lastVoice: number;
    /** Utterances that are not text yet. */
    waiting: number;
    /** Takes the words instead of `heard`. */
    rest?: string[];
  };
  let running: Round | undefined;
  /** Resolves once the last round has let go of the microphone. */
  let over = Promise.resolve();

  /** One utterance, or undefined when there was only silence. The next one is recorded while this one is transcribed. */
  async function record(round: Round): Promise<Blob | undefined> {
    const signal = AbortSignal.any([round.all.signal, round.mic.signal]);
    const { microphoneId, strongNoiseReduction } = options();
    let recorder: RecorderSession | undefined;
    round.voiced = 0;
    round.lastVoice = 0;
    let began = 0;
    let finish: () => void = () => {};
    const finished = new Promise<void>(resolve => { finish = resolve; });
    signal.addEventListener('abort', finish, { once: true });
    const check = setInterval(() => {
      const now = performance.now();
      if ((round.voiced >= MIN_VOICED_FRAMES || round.last) && (now - round.lastVoice > PAUSE_MS || now - began > MAX_UTTERANCE_MS)) finish();
    }, 50);
    try {
      recorder = await startAudioRecording(microphoneId === 'default' ? undefined : microphoneId, () => {}, {
        strongNoiseReduction, signal, maxQuietLeadInMs: PAUSE_MS * 2,
        onSpeechFrame: isVoice => {
          if (!isVoice) return;
          const now = performance.now();
          if (round.voiced < MIN_VOICED_FRAMES && now - round.lastVoice > 250) round.voiced = 0;
          if (round.voiced++ === 0) began = now;
          round.lastVoice = now;
        },
      });
      await finished;
      if (signal.aborted) return undefined;
      const { blob, heardSpeech } = await recorder.stop();
      recorder = undefined;
      return blob.size && heardSpeech !== false && round.voiced >= MIN_VOICED_FRAMES ? blob : undefined;
    } finally {
      round.voiced = 0;
      clearInterval(check);
      signal.removeEventListener('abort', finish);
      recorder?.cancel();
    }
  }

  async function listen(round: Round) {
    const { signal } = round.all;
    let failures = 0;
    /** Transcripts arrive in the order they were spoken. */
    let order = Promise.resolve();
    for (let first = true; !signal.aborted && !round.mic.signal.aborted && (first || !round.last); first = false) {
      try {
        const blob = await record(round);
        failures = 0;
        const { provider, spokenLanguages, languageVariants, dictionaryWords } = options();
        if (!blob || !provider) continue;
        const text = transcribeRecording(undefined, blob, provider, { spokenLanguages, languageVariants, dictionaryWords }, signal)
          .then(result => result.text.trim(), () => '');
        round.waiting++;
        order = order.then(() => text).then(words => {
          round.waiting--;
          if (isNoise(words) || signal.aborted) return;
          if (round.rest) round.rest.push(words); else heard(words);
        });
      } catch {
        // The microphone is busy or gone. The task goes on without it.
        if (signal.aborted || round.mic.signal.aborted || round.last || ++failures > MAX_TRIES) break;
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, RETRY_MS);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    }
    if (!signal.aborted) await order;
  }

  function closed() {
    running = undefined;
    quiet = undefined;
    changed(false);
  }

  /** Resolves once the microphone is free. */
  function stop(): Promise<void> {
    if (running) {
      running.all.abort();
      closed();
    }
    return over;
  }

  /** Lets the user finish the sentence they are in the middle of, and stops at once when they are not. */
  function finish(): void {
    const round = running;
    if (!round) return;
    const speaking = round.voiced > 0 && performance.now() - round.lastVoice < PAUSE_MS;
    if (!speaking && !round.waiting) { void stop(); return; }
    if (speaking) round.last = true;
    else round.mic.abort();
  }

  return {
    finish,
    /** Finishes, and gives the words that are still on their way to the caller. Undefined when there are none. */
    rest(): Promise<string> | undefined {
      finish();
      const round = running;
      if (!round) return undefined;
      const words = round.rest = [] as string[];
      return over.then(() => (round.all.signal.aborted ? '' : words.join(' ')));
    },
    /** Does nothing when it already listens. */
    start() {
      if (running) return;
      const own: Round = running = { all: new AbortController(), mic: new AbortController(), voiced: 0, lastVoice: 0, waiting: 0 };
      quiet = stop;
      changed(true);
      over = over.then(() => listen(own)).then(() => { if (running === own) closed(); });
    },
    stop,
  };
}
