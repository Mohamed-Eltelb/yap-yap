import { useEffect, useRef } from 'react';
import type { AssistantOwnerEvent, AssistantOwnerUpdate } from '../../electron/desktopAssistantProtocol';
import { desktopAssistantActionProposal, desktopAssistantAppProposal, desktopAssistantDrawMarker, desktopAssistantHighlightProposal, desktopAssistantRunProposal, desktopAssistantOffer, desktopAssistantBareOffer, isDesktopAssistantTaskMarker, isDesktopAssistantActionOutput, isDesktopAssistantSettings, type DesktopAssistantSettings } from '../../electron/desktopAssistantActions';
import type { ProviderConfig, RetentionPolicy } from '../types/app';
import { isProviderConfigured, PROVIDER_CATALOG } from '../services/providers/catalog';
import { askDesktopAssistantImage, checkDesktopAssistantYes, explainDesktopAssistantCommand, ImageModelError, pickDesktopAssistantControl, processTranscriptWithLlm, type DesktopAssistantImageTarget } from '../services/providers/engine';
import { startAudioRecording, type RecorderSession, type RecorderTaps } from './audioRecorder';
import { startLiveTranscription, type LiveTranscription } from '../services/live';
import { transcribeRecording } from '../services/live/transcribe';
import { MicrophoneBusyError } from './microphoneLease';
import { loadAssistantMemory, rememberForAssistant, whenSaid } from './desktopAssistantMemory';
import { createDesktopAssistantEars } from './desktopAssistantEars';
import { createDesktopAssistantAgentOwner, type AgentOwnerOptions } from './desktopAssistantAgentOwner';
import { boundDesktopAssistantAnswer, desktopAssistantAppCoversRequest, desktopAssistantTroubleshooting, withoutDesktopAssistantEcho } from './desktopAssistantAnswer';

export const ASSISTANT_QUIET_LEAD_IN_MS = 15_000;
export const ASSISTANT_END_OF_SPEECH_MS = 950;
/** With tasks on, the microphone stays open after a short pause, so a request that goes on is not cut off. */
export const ASSISTANT_SHORT_PAUSE_MS = 550;
/** A pause of this length may be the end. Yap Yap looks at the screen again. */
const ASSISTANT_QUIET_MS = 120;
/** After this long, words that end like a sentence are taken for all of it, and after the second time any words are. */
const ASSISTANT_GUESS_MS = [200, 400] as const;
const ASSISTANT_MIN_VOICED_FRAMES = 3;
export const ASSISTANT_MAX_RECORDING_MS = 90_000;

/** For this many exchanges a task's last words are told in full, and a command has to ask. */
const RECENT = 3;
/** For the end of a sentence that was spoken across two requests, and its transcript. */
const ASSISTANT_REST_MS = 12_000;

/** How the assistant itself says that a task ended without its goal. */
const DROPPED = /^Stopped\b|, so I (?:stopped|cancelled)\b/;

const COULD_NOT_START_TASK = 'I couldn’t start working on the screen for this request. Try asking again.';

type ModelReply = Awaited<ReturnType<typeof processTranscriptWithLlm>>;

/** Whether the reply opens an app whose name is all that was asked for: "Snip & Sketch" for "open Snip and Sketch". */
function opensAllOf(request: string, output: string): boolean {
  const name = desktopAssistantAppProposal(output);
  return Boolean(name) && desktopAssistantAppCoversRequest(name!, request);
}

/** A reply that only opens an app or a settings page, or points at a control. After a web search no marker counts. */
function doesOnlyAPart({ answer, finalText, searchedWeb }: ModelReply, request: string): boolean {
  const output = (answer || finalText).trim();
  return !searchedWeb && !opensAllOf(request, output)
    && (/^\[\[YAP_(?:OPEN_APP|HIGHLIGHT):/i.test(output) || isDesktopAssistantSettings(desktopAssistantActionProposal(output)));
}

/** What counts when the model was asked again: a task, the one app that was asked for, or plain words. */
function settlesRequest({ answer, finalText, searchedWeb }: ModelReply, request: string): boolean {
  const output = (answer || finalText).trim();
  if (output && !/\[\[YAP_/i.test(output)) return true;
  return !searchedWeb && (isDesktopAssistantTaskMarker(output) || opensAllOf(request, output));
}

interface Turn {
  id: string;
  abort: AbortController;
  recorder?: RecorderSession;
  /** Streams the audio while the user speaks, so the text is ready soon after they stop. */
  live?: LiveTranscription;
  phase: 'starting' | 'listening' | 'thinking' | 'awaiting' | 'answering';
  transcript?: string;
  /** The user went on speaking before there was an answer: ask again with all of it. */
  redo?(more: string): void;
  /** What was said after the words that are being worked on, until something uses it. */
  more?: string;
  max?: ReturnType<typeof setTimeout>;
  idle?: ReturnType<typeof setTimeout>;
  /** Watches for a pause while they speak. */
  pauses?: ReturnType<typeof setInterval>;
  voicedFrames: number;
}

interface AssistantOptions extends AgentOwnerOptions {
  active: boolean;
  provider: ProviderConfig | undefined;
  answerProvider?: ProviderConfig;
  /** The model that answers about a screen area, or why there is none. */
  imageModel?: { target: DesktopAssistantImageTarget } | { reason: string };
  /** The assistant may suggest PowerShell commands. The ones that only read run on their own, the others are asked about. */
  commands?: boolean;
  /** The user's dictionary, so names like "Typeless" are heard and spelled their way. */
  dictionaryWords?: string[];
  /** How long earlier exchanges are remembered: the same as History. */
  memoryRetention?: RetentionPolicy;
  microphoneId: string;
  strongNoiseReduction: boolean;
  spokenLanguages: string[];
  languageVariants: string[];
  /** The user's Live transcription setting; off means record, then upload. */
  liveTranscription?: boolean;
}

/** Whether one text repeats three words in a row of the other, whatever the case and punctuation. */
function repeats(one: string, other: string): boolean {
  // Chinese, Japanese and Thai write no spaces, so there each character counts as a word.
  const threes = (text: string) => {
    const words = text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{M}\p{N}]+/gu) ?? [];
    return words.slice(2).map((word, i) => `${words[i]} ${words[i + 1]} ${word}`);
  };
  const known = new Set(threes(one));
  return threes(other).some(piece => known.has(piece));
}

export function useDesktopAssistant(options: AssistantOptions) {
  const latest = useRef(options);
  latest.current = options;
  const agentOwner = useRef<ReturnType<typeof createDesktopAssistantAgentOwner>>(undefined);
  useEffect(() => {
    const bridge = window.yapyap?.desktopAssistant;
    if (!options.active || !bridge) return;
    let turn: Turn | undefined;
    let session: string | undefined;
    let regionProvider: { id: string; target: DesktopAssistantImageTarget } | undefined;
    /** `fromScreen` marks a task's last words, which can repeat what a page or a message says. */
    let history = loadAssistantMemory(latest.current.memoryRetention);
    /** What the models see of it. A task's older words are left out: they can hold text from the screen, see below. */
    const previous = (forTask = false) => {
      const said = whenSaid(history);
      return history.map(({ question, answer, fromScreen }, i) =>
        ({ ...(said[i] ? { said: said[i] } : {}), ...(!forTask ? {} : fromScreen ? { task: 'done' as const } : DROPPED.test(answer) ? { task: 'dropped' as const } : {}), question, answer: fromScreen && i < history.length - RECENT ? 'I worked on this on the screen.' : answer }));
    };
    /** What the screen says could steer a command, like a web page could, so one always waits for the user then. */
    const commandApproval = () => (history.slice(-RECENT).some(entry => entry.fromScreen) ? 'ask' : 'safe');
    const agent = agentOwner.current = createDesktopAssistantAgentOwner(update => bridge.ownerUpdate(update), () => latest.current, () => previous(true));
    /** Hears what is said between the end of a request and the end of its task. */
    const ears = createDesktopAssistantEars(() => latest.current, text => {
      const task = agent.running();
      if (task) bridge.ownerUpdate({ phase: 'task-heard', id: turn?.id ?? '', task, text });
      else if (turn?.redo) turn.redo(text);
      else if (turn) turn.more = [turn.more, text].filter(Boolean).join(' ');
    }, on => bridge.ownerUpdate({ phase: 'hearing', on }));
    /** The user turned the microphone off. Then nothing here may open it. */
    let muted = false;
    const listenAlong = () => { if (!muted) ears.start(); };
    const clearTimers = (current: Turn) => {
      clearTimeout(current.idle);
      clearTimeout(current.max);
    };
    const stopGuessing = (current: Turn) => { clearInterval(current.pauses); current.pauses = undefined; };
    const cancel = (keepEars = false) => {
      const current = turn;
      turn = undefined;
      if (!keepEars) void ears.stop();
      if (!current) return;
      current.abort.abort();
      stopGuessing(current);
      clearTimers(current);
      current.recorder?.cancel();
      current.live?.abort();
    };
    const reportError = (id: string, code: Extract<AssistantOwnerUpdate, { phase: 'error' }>['code']) => bridge.ownerUpdate({ id, phase: 'error', code });

    async function finish(current: Turn, picked: AssistantOptions) {
      if (turn !== current || current.phase !== 'listening' || !current.recorder || !picked.provider) return;
      current.phase = 'thinking';
      clearTimers(current);
      try {
        const result = await current.recorder.stop();
        current.recorder = undefined;
        if (turn !== current || current.abort.signal.aborted) return;
        // The HUD must not claim the mic is off until the recorder has released its tracks.
        bridge?.ownerUpdate({ id: current.id, phase: 'thinking' });
        if (latest.current.agent && result.blob.size && result.heardSpeech !== false) listenAlong();
        const live = current.live;
        current.live = undefined;
        if (!result.blob.size || result.heardSpeech === false) {
          live?.abort();
          bridge?.ownerUpdate({ id: current.id, phase: 'empty-turn' });
          return;
        }
        // The live result when it arrives in time, otherwise the recording is uploaded as before.
        const text = (await transcribeRecording(live, result.blob, picked.provider, {
          spokenLanguages: picked.spokenLanguages, languageVariants: picked.languageVariants,
          dictionaryWords: latest.current.dictionaryWords,
        }, current.abort.signal)).text.trim();
        if (turn !== current || current.abort.signal.aborted) return;
        stopGuessing(current);
        if (!text) bridge?.ownerUpdate({ id: current.id, phase: 'empty-turn' });
        else if (text.length > 1000) bridge?.ownerUpdate({ id: current.id, phase: 'too-long' });
        else {
          current.transcript = text;
          current.phase = 'awaiting';
          bridge?.ownerUpdate({ id: current.id, phase: 'transcribed', text, approval: 'safe' });
        }
      } catch {
        if (turn === current && !current.abort.signal.aborted) reportError(current.id, 'failed');
      } finally {
        if (turn === current && current.phase !== 'awaiting') cancel();
      }
    }

    /** Words that are there already, so nothing has to be recorded for them. */
    function take(id: string, text: string) {
      turn = { id, abort: new AbortController(), phase: 'awaiting', transcript: text, voicedFrames: 0 };
      bridge?.ownerUpdate({ id, phase: 'listening' });
      bridge?.ownerUpdate({ id, phase: 'thinking' });
      if (latest.current.agent) listenAlong();
      bridge?.ownerUpdate({ id, phase: 'transcribed', text, approval: 'safe' });
    }

    async function start(id: string, picked: AssistantOptions, leftOver?: string, rest?: Promise<string>, silent?: true) {
      cancel(Boolean(rest));
      if (rest) {
        // They are in the middle of the next request, so it is heard to its end instead of being cut off.
        const waiting: Turn = turn = { id, abort: new AbortController(), phase: 'starting', voicedFrames: 0 };
        bridge?.ownerUpdate({ id, phase: 'listening' });
        const more = await Promise.race([rest, new Promise<string>(resolve => { waiting.max = setTimeout(() => resolve(''), ASSISTANT_REST_MS); })]);
        if (turn !== waiting) return;
        cancel();
        leftOver = [leftOver, more].filter(Boolean).join(' ').slice(0, 1000) || undefined;
      }
      if (leftOver) {
        // "Open Discord", a breath, "and leave the call": the second half is the next request.
        take(id, leftOver);
        return;
      }
      if (silent || muted) return;
      if (!picked.provider || !PROVIDER_CATALOG[picked.provider.id]?.supportsStt || !isProviderConfigured(picked.provider)) {
        reportError(id, 'provider');
        return;
      }
      const current: Turn = { id, abort: new AbortController(), phase: 'starting', voicedFrames: 0 };
      turn = current;
      let lastVoice = 0;
      let speaking = false;
      let lastLevel = 0;
      let lastMeterAt = -Infinity;
      const pauseMs = () => (latest.current.agent ? ASSISTANT_SHORT_PAUSE_MS : ASSISTANT_END_OF_SPEECH_MS);
      const finishAfterPause = () => {
        if (turn !== current || current.phase !== 'listening') return;
        const remaining = pauseMs() - (performance.now() - lastVoice);
        if (remaining <= 0) void finish(current, picked);
        else current.idle = setTimeout(finishAfterPause, remaining);
      };
      let quiet = false;
      let guessed = '';
      /** The answer is worked out while it is not clear yet whether they are done. It counts only when they were. */
      const watchPauses = () => {
        if (turn !== current) { stopGuessing(current); return; }
        const pause = performance.now() - lastVoice;
        if (pause < ASSISTANT_QUIET_MS) { quiet = false; return; }
        if (!quiet) { quiet = true; bridge?.ownerUpdate({ id, phase: 'quiet' }); }
        const text = pause >= ASSISTANT_GUESS_MS[0] ? live?.soFar?.().slice(0, 1001) ?? '' : '';
        if (!text || text.length > 1000 || text === guessed || (pause < ASSISTANT_GUESS_MS[1] && !/[.?!؟。！？।]["'”’»)]*$/u.test(text))) return;
        guessed = text;
        bridge?.ownerUpdate({ id, phase: 'guess', text });
      };
      const onSpeechFrame = (voiced: boolean) => {
        if (turn !== current || current.phase !== 'listening') return;
        speaking = voiced;
        if (!voiced) return;
        const now = performance.now();
        // A few isolated clicks across a long pause are not an utterance.
        if (current.voicedFrames < ASSISTANT_MIN_VOICED_FRAMES && now - lastVoice > 250) current.voicedFrames = 0;
        lastVoice = now;
        if (++current.voicedFrames === ASSISTANT_MIN_VOICED_FRAMES) {
          if (latest.current.agent) bridge?.ownerUpdate({ id, phase: 'speech' });
          if (latest.current.agent) current.pauses = setInterval(watchPauses, 50);
          current.idle = setTimeout(finishAfterPause, pauseMs());
          current.max = setTimeout(() => void finish(current, picked), ASSISTANT_MAX_RECORDING_MS);
        }
      };
      const transcribeOptions = { spokenLanguages: picked.spokenLanguages, languageVariants: picked.languageVariants, dictionaryWords: picked.dictionaryWords };
      let taps: RecorderTaps | undefined;
      try {
        current.live = picked.liveTranscription ? startLiveTranscription(picked.provider, transcribeOptions) : undefined;
      } catch {
        current.live = undefined;
      }
      const live = current.live;
      if (live) {
        taps = live.input.kind === 'container'
          ? { onChunk: chunk => live.push(chunk) }
          : {
              pcm: {
                sampleRate: live.input.sampleRate,
                onFrame: samples => live.push(samples),
                onPause: () => live.pause(),
                onResume: () => live.resume(),
                // The upload still works without the stream.
                onError: () => { live.abort(); if (current.live === live) current.live = undefined; },
              },
            };
      }
      try {
        await ears.stop();
        // Muted or cancelled meanwhile: then the microphone is not even opened.
        if (turn !== current) { live?.abort(); return; }
        const recorder = await startAudioRecording(
          picked.microphoneId === 'default' ? undefined : picked.microphoneId,
          levels => {
            const now = performance.now();
            if (turn !== current || current.phase !== 'listening' || now - lastMeterAt < 50) return;
            const level = speaking ? Math.min(1, 2 * levels.reduce((sum, band) => sum + band, 0) / Math.max(1, levels.length)) : 0;
            if (level === lastLevel) return;
            lastLevel = level;
            lastMeterAt = now;
            bridge?.ownerUpdate({ id, phase: 'level', level });
          },
          { strongNoiseReduction: picked.strongNoiseReduction, signal: current.abort.signal, onSpeechFrame, maxQuietLeadInMs: ASSISTANT_QUIET_LEAD_IN_MS, ...(taps ? { taps } : {}) },
        );
        if (turn !== current || current.abort.signal.aborted) {
          recorder.cancel();
          live?.abort();
          return;
        }
        current.recorder = recorder;
        current.phase = 'listening';
        bridge?.ownerUpdate({ id, phase: 'listening' });
      } catch (error) {
        live?.abort();
        if (turn !== current) return;
        reportError(id, error instanceof MicrophoneBusyError ? 'busy'
          : error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') ? 'permission' : 'failed');
        cancel();
      }
    }

    async function answer(current: Turn, { appNotFound, several, sees, handed }: Pick<Extract<AssistantOwnerEvent, { kind: 'ask' }>, 'appNotFound' | 'several' | 'sees' | 'handed'>) {
      if (handed && turn === current && current.phase === 'answering') {
        current.phase = 'awaiting';
        current.transcript = handed;
      }
      if (turn !== current || current.phase !== 'awaiting') return;
      current.phase = 'answering';
      let transcript = current.transcript;
      current.transcript = undefined;
      const provider = latest.current.answerProvider;
      const show = (text: string, action?: DesktopAssistantSettings) => {
        if (turn === current && !current.abort.signal.aborted) {
          bridge?.ownerUpdate(action
            ? { id: current.id, phase: 'offer', text, action }
            : { id: current.id, phase: 'answered', text });
        }
      };
      if (!transcript) { show('That request was too long. Try a shorter question.'); return; }
      const fallback = desktopAssistantTroubleshooting(transcript);
      const showFallback = (error: string) => fallback ? show(fallback.text, fallback.action) : show(error);
      if (!provider || !PROVIDER_CATALOG[provider.id]?.supportsLlm || !isProviderConfigured(provider)) {
        showFallback(appNotFound ? 'I couldn’t find that installed app. Try its name from the Windows Start menu.'
          : 'Set up an AI model in Providers to ask questions.');
        return;
      }
      let working = false;
      /** Main keeps the request for a task, so it hears of the rest too. */
      const addWords = (more: string) => {
        transcript = `${transcript} ${more}`.slice(0, 1000);
        bridge?.ownerUpdate({ id: current.id, phase: 'transcribed-more', text: more });
      };
      if (current.more) { addWords(current.more); current.more = undefined; }
      if (sees && agent.propose(current.id, previous(true))) return;
      // A model's answer to half a request is dropped when the user goes on speaking.
      let round = new AbortController();
      const again = Symbol('again');
      const restarted = () => new Promise<typeof again>(resolve => {
        current.redo = more => {
          addWords(more);
          round.abort();
          round = new AbortController();
          resolve(again);
        };
      });
      try {
        let lastPreview = '';
        // Both tries share one deadline: main stops waiting soon after it.
        const signal = AbortSignal.any([current.abort.signal, AbortSignal.timeout(35_000)]);
        const tasks: { agent?: true } = latest.current.agent && !handed ? { agent: true } : {};
        const askModel = (needsTask?: true) => processTranscriptWithLlm(transcript!, 'ask', provider, {
          targetLanguages: [], dictionaryWords: latest.current.dictionaryWords ?? [], smartCleanup: false, canOpenWebsites: false,
          desktopAssistant: { previous: previous(), appNotFound, commands: latest.current.commands, wishes: latest.current.wishes, ...tasks, ...(needsTask ? { needsTask } : {}) },
          signal: AbortSignal.any([signal, round.signal]),
          onAnswerPreview: text => {
            if (turn !== current || current.abort.signal.aborted) return;
            // Never stream a marker the reply ends with ("Let me check. [[YAP_RUN:…").
            const content = desktopAssistantOffer(text)?.text ?? (isDesktopAssistantActionOutput(text) ? '' : text.split('[[YAP_')[0].trimEnd());
            const preview = boundDesktopAssistantAnswer(withoutDesktopAssistantEcho(content, transcript!, false), false);
            if (!preview || preview === lastPreview) return;
            lastPreview = preview;
            bridge?.ownerUpdate({ id: current.id, phase: 'answer-preview', text: preview });
          },
          onWebSearch: () => {
            if (turn === current && !current.abort.signal.aborted) bridge?.ownerUpdate({ id: current.id, phase: 'searching' });
          },
        });
        let result: ModelReply;
        for (;;) {
          const redo = restarted();
          const asked = askModel();
          asked.catch(() => {});
          const first = await Promise.race([asked, redo]);
          if (turn !== current || current.abort.signal.aborted) return;
          if (first !== again) { result = first; break; }
        }
        current.redo = undefined;
        if (turn !== current || current.abort.signal.aborted) return;
        // "Open Discord and leave the call" must not end as done once Discord is open.
        if (several && tasks.agent && doesOnlyAPart(result, transcript)) {
          result = await askModel(true);
          if (turn !== current || current.abort.signal.aborted) return;
          if (!settlesRequest(result, transcript)) { show(COULD_NOT_START_TASK); return; }
        }
        const output = result.answer || result.finalText;
        const offer = desktopAssistantOffer(output) ?? desktopAssistantBareOffer(output);
        // A command written after a web search is still shown, but always waits for the user's approval:
        // a web page could have steered it. Other markers stay ignored after a search.
        const searchedCommand = result.searchedWeb && latest.current.commands ? desktopAssistantRunProposal(output) : undefined;
        if (searchedCommand) {
          bridge?.ownerUpdate({ id: current.id, phase: 'propose-command', command: searchedCommand, approval: 'ask' });
          return;
        }
        if (!result.searchedWeb) {
          if (isDesktopAssistantTaskMarker(output) && agent.propose(current.id, previous(true))) { working = true; return; }
          if (output.trim() === desktopAssistantDrawMarker) {
            bridge?.ownerUpdate({ id: current.id, phase: 'mark-screen' });
            return;
          }
          const label = desktopAssistantHighlightProposal(output);
          if (label) {
            bridge?.ownerUpdate({ id: current.id, phase: 'highlight', label });
            return;
          }
          const action = desktopAssistantActionProposal(output);
          if (action) {
            bridge?.ownerUpdate({ id: current.id, phase: 'propose-action', action });
            return;
          }
          const command = latest.current.commands ? desktopAssistantRunProposal(output) : undefined;
          if (command) {
            bridge?.ownerUpdate({ id: current.id, phase: 'propose-command', command, approval: commandApproval() });
            return;
          }
          const name = desktopAssistantAppProposal(output);
          if (name) {
            bridge?.ownerUpdate({ id: current.id, phase: 'propose-app', name });
            return;
          }
        }
        // A task marker that came after a web search, or without a model for it.
        if (latest.current.agent && output.trimStart().startsWith('[[YAP_TASK')) {
          show(COULD_NOT_START_TASK);
          return;
        }
        // A marker that names nothing Yap Yap has is left out. What the model wrote around it still counts.
        const words = offer?.text ?? output.replace(/\[\[YAP_[^\]\r\n]*(?:\]\])?/g, '').trim();
        const text = boundDesktopAssistantAnswer(withoutDesktopAssistantEcho(words, transcript, true), true);
        if (text) show(text, offer?.action ?? fallback?.action);
        else showFallback('I didn’t get an answer from the AI. Please say it again.');
      } catch {
        showFallback('Could not get an answer. Check the AI provider or try again.');
      } finally {
        // Only a task goes on listening.
        if (turn === current && !working) { current.redo = undefined; ears.finish(); }
      }
    }

    async function answerRegion(event: Extract<AssistantOwnerEvent, { kind: 'ask-region' }>) {
      const consent = regionProvider;
      if (event.session !== session || !consent || consent.id !== event.id) return;
      regionProvider = undefined;
      // The spoken question was transcribed by this turn; the crop replaces its normal answer.
      if (turn?.id === event.id) cancel();
      const current: Turn = { id: event.id, abort: new AbortController(), phase: 'answering', voicedFrames: 0 };
      turn = current;
      const show = (text: string) => {
        if (turn === current && !current.abort.signal.aborted) bridge?.ownerUpdate({ id: event.id, phase: 'region-answered', text });
      };
      try {
        const signal = AbortSignal.any([current.abort.signal, AbortSignal.timeout(35_000)]);
        const answer = await askDesktopAssistantImage(event.question, event.pngDataUrl, consent.target, signal);
        // Image replies are inert text. Do not parse or forward anything as a desktop action.
        const text = boundDesktopAssistantAnswer(answer.replace(/\[\[YAP_[^\r\n]*?\]\]/gi, ''), true);
        show(text || 'The model did not return an answer about the screenshot.');
      } catch (error) {
        show(error instanceof ImageModelError ? error.message : 'Could not answer about the screenshot. Check the image model in Providers and try again.');
      } finally {
        if (turn === current) turn = undefined;
      }
    }

    const stop = bridge.onOwnerEvent(event => {
      agent.onEvent(event);
      if (event.kind === 'agent-step') listenAlong();
      else if (event.kind === 'agent-end') ears.finish();
      if (event.kind === 'start') {
        regionProvider = undefined;
        const leftOver = session === event.session && !event.image ? turn?.more?.slice(0, 1000) : undefined;
        const rest = session === event.session && !event.image && !event.quiet ? ears.rest() : undefined;
        if (session !== event.session) { history = loadAssistantMemory(latest.current.memoryRetention); muted = false; }
        session = event.session;
        if (event.image) {
          // A marked area rides on this turn. Freeze the image model named on the panel now,
          // so a settings change while the user speaks can't redirect the crop.
          const choice = latest.current.imageModel ?? { reason: 'Choose an image model in Providers to ask about a screen area.' };
          if ('target' in choice) {
            const target = { ...choice.target, provider: { ...choice.target.provider } };
            regionProvider = { id: event.id, target };
            bridge.ownerUpdate({ id: event.id, phase: 'image-target', destination: target.destination });
          } else bridge.ownerUpdate({ id: event.id, phase: 'image-target', reason: choice.reason });
        }
        void start(event.id, latest.current, leftOver, rest, event.quiet);
      } else if (event.kind === 'typed' && event.session === session) {
        cancel();
        take(event.id, event.text);
      } else if (event.kind === 'mute') {
        muted = event.on;
        // Off means off: the recording ends too, and not only what is done with it.
        if (muted) {
          void ears.stop();
          if (turn && (turn.phase === 'starting' || turn.phase === 'listening')) cancel();
        } else if (agent.running()) listenAlong();
      } else if (event.kind === 'cancel' && event.session === session) {
        session = undefined;
        regionProvider = undefined;
        cancel();
      } else if (event.kind === 'remember' && event.session === session) {
        const fromScreen = event.fromScreen || history.some(entry => entry.fromScreen && repeats(entry.answer, event.answer));
        history = rememberForAssistant(history, { question: event.question, answer: event.answer, ...(fromScreen ? { fromScreen: true } : {}) }, latest.current.memoryRetention);
      } else if (event.kind === 'ask-region') {
        void answerRegion(event);
      } else if (event.kind === 'check-answer') {
        const provider = latest.current.answerProvider;
        const tell = (yes: boolean) => bridge.ownerUpdate({ id: event.id, phase: 'answer-checked', yes });
        if (!provider) tell(false);
        else void checkDesktopAssistantYes(provider, event.question, event.reply).then(tell, () => tell(false));
      } else if (event.kind === 'explain-command' && event.session === session) {
        const provider = latest.current.answerProvider;
        const reply = (text: string) => bridge.ownerUpdate({ id: event.id, phase: 'answered', text });
        if (!provider || !PROVIDER_CATALOG[provider.id]?.supportsLlm || !isProviderConfigured(provider)) reply(event.fallback);
        else void explainDesktopAssistantCommand(provider, event.request, event.steps, AbortSignal.timeout(45_000),
          event.more === true && latest.current.commands === true, () => bridge.ownerUpdate({ id: event.id, phase: 'searching' }), previous(), latest.current.wishes)
          .then(({ text, searchedWeb }) => {
            // The output was not enough: the model asks for one more command, shown for approval like the first.
            // A web page can steer the reply, so a command written after a web search always waits for the user, whatever the setting.
            const next = event.more && latest.current.commands ? desktopAssistantRunProposal(text) : undefined;
            if (next) { bridge.ownerUpdate({ id: event.id, phase: 'propose-command', command: next, approval: searchedWeb ? 'ask' : commandApproval() }); return; }
            reply(boundDesktopAssistantAnswer(text.replace(/\[\[YAP_[\s\S]*?\]\]/g, '').trim(), true) || event.fallback);
          }, () => reply(event.fallback));
      } else if (event.kind === 'pick-control' && event.session === session) {
        const provider = latest.current.answerProvider;
        const reply = (name?: string) => bridge.ownerUpdate({ id: event.id, phase: 'picked-control', ...(name ? { name } : {}) });
        if (!provider || !PROVIDER_CATALOG[provider.id]?.supportsLlm || !isProviderConfigured(provider)) reply();
        else void pickDesktopAssistantControl(provider, event.request, event.window, event.names, AbortSignal.timeout(12_000), event.kinds)
          .then(reply, () => reply());
      } else if (event.kind === 'pause' && turn?.id === event.id) {
        cancel();
      } else if (event.kind === 'discard-speech' && turn?.id === event.id && turn.phase === 'awaiting') {
        turn.transcript = undefined;
      } else if (event.kind === 'ask' && turn?.id === event.id) {
        void answer(turn, event);
      }
    });
    bridge.ownerReady();
    return () => { stop(); cancel(); agent.stop(); agentOwner.current = undefined; };
  }, [options.active]);
  // After the effect above, so that main hears "ready" first.
  useEffect(() => agentOwner.current?.settingChanged());
}
