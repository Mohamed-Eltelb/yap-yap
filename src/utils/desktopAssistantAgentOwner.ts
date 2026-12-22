// The renderer's half of agent mode. Main drives the mouse and keyboard; this page holds the AI providers. It keeps a
// frozen copy of them for each task, so changing the settings never redirects a task that has started.
import type { AgentDestinations, AssistantOwnerEvent, AssistantOwnerUpdate, DesktopAssistantPointerSpeed } from '../../electron/desktopAssistantProtocol';
import { isProviderConfigured, PROVIDER_CATALOG } from '../services/providers/catalog';
import { answerDesktopAssistantAside, checkDesktopAssistantAsked, ImageModelError, nextDesktopAssistantAgentStep, translateDesktopAssistantLabel, whichDesktopAssistantMeant, resolveDesktopAssistantImageModel, type DesktopAssistantImageTarget, type FoundOut, type StepAhead } from '../services/providers/engine';
import type { ProviderConfig, ProviderId, SettingsState } from '../types/app';
import { quietAssistantEars } from './desktopAssistantEars';
import { takeMicrophoneLease } from './microphoneLease';

type ImageModel = { target: DesktopAssistantImageTarget } | { reason: string };
type Previous = readonly { said?: string; question: string; answer: string; task?: 'done' | 'dropped' }[];

export type AgentOwnerOptions = {
  /** Tasks are possible here. Undefined off Windows, and then nothing here says a word. */
  agent?: true;
  answerProvider?: ProviderConfig;
  imageModel?: ImageModel;
  /** What the user wrote in Settings about how they like things done. It never counts as asking for a step. */
  wishes?: string;
  pointerSpeed?: DesktopAssistantPointerSpeed;
};

/** Tasks exist on Windows only. */
export const desktopAssistantAgentAvailable = () => window.yapyap?.platform === 'win32' && Boolean(window.yapyap.desktopAssistant);

/** The models the assistant answers with. The app and the text in Settings both use this, so they cannot disagree. */
export function desktopAssistantModels(providers: Record<ProviderId, ProviderConfig>, settings: Pick<SettingsState, 'activeLlmProvider' | 'imageProvider'>) {
  return {
    answerProvider: settings.activeLlmProvider === 'none' ? undefined : providers[settings.activeLlmProvider],
    imageModel: resolveDesktopAssistantImageModel(providers, settings.activeLlmProvider, settings.imageProvider),
  };
}

/** Where a task's requests would go, in the words the user reads. Undefined when no AI provider can take them. */
export function desktopAssistantAgentDestinations(provider: ProviderConfig | undefined, imageModel: ImageModel | undefined): AgentDestinations | undefined {
  if (!provider || !PROVIDER_CATALOG[provider.id]?.supportsLlm || !isProviderConfigured(provider)) return undefined;
  const meta = PROVIDER_CATALOG[provider.id];
  const usual = (meta.defaultBaseUrl ?? '').replace(/\/+$/, '');
  const base = (provider.baseUrl?.trim() || usual).replace(/\/+$/, '');
  let host = '';
  try { host = new URL(base).host; } catch { /* the request itself reports a bad address */ }
  const where = host && (provider.id === 'custom' || base !== usual) ? `${provider.name} (${host})` : provider.name;
  const model = provider.llmModel?.trim() || meta.llmModels[0]?.id || '';
  return {
    text: `${where} · ${model}`.slice(0, 120),
    ...(imageModel && 'target' in imageModel ? {
      image: imageModel.target.destination,
      ...(imageModel.target.provider.id === provider.id && imageModel.target.model === model ? { sees: true as const } : {}),
    } : {}),
  };
}

/** The tasks main has not ended yet. */
const unfinished = new Set<string>();
const MICROPHONE_WAIT_MS = 1_000;
/**
 * Ends a task because the user starts a dictation. Resolves once nothing of it is left and the microphone is free, as a
 * task may be listening for an answer. Undefined when no task runs, so that an ordinary dictation waits for nothing.
 */
export function stopDesktopAssistantTask(): Promise<void> | undefined {
  // It may only be listening for the rest of a request.
  if (!unfinished.size) return quietAssistantEars();
  return (async () => {
    await window.yapyap?.desktopAssistant?.stopTaskForDictation().catch(() => false);
    for (let waited = 0; takeMicrophoneLease.isInUse() && waited < MICROPHONE_WAIT_MS; waited += 20) await new Promise(resolve => setTimeout(resolve, 20));
  })();
}

type Frozen = {
  provider: ProviderConfig;
  image?: DesktopAssistantImageTarget;
  destinations: AgentDestinations;
  previous: Previous;
  wishes: string;
  /** What was looked up for this task. */
  found?: FoundOut[];
  request?: AbortController;
};

/**
 * The same request. Live text and the final one differ in capitals and punctuation, which must not matter. What changes the
 * meaning does: "1.5" and "15", "we're" and "were", and a question, for which nothing may be pressed.
 */
export const sameWords = (one: string, other: string) => {
  const plain = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'")
    .replace(/(?<![\p{L}\p{N}])[^\p{L}\p{M}\p{N}\s]+|[^\p{L}\p{M}\p{N}\s]+(?![\p{L}\p{N}])/gu, ' ').replace(/\s+/g, ' ').trim();
  const asks = (text: string) => /[?؟？]/u.test(text);
  return asks(one) === asks(other) && plain(one) === plain(other);
};
/** A reply that speaks to the user needs a screen that is exactly as it was. What it presses is compared before the press. */
const speaks = (reply: string) => { try { return ['done', 'ask_user', 'hand_over'].includes((JSON.parse(reply) as { action?: string }).action ?? ''); } catch { return true; } };

/** The first step for words that may still go on. It is used only when they were all of the request. */
type Guess = StepAhead & { look: string; request: string; to: string; abort: AbortController; reply: Promise<string | undefined>; found: FoundOut[] };

export function createDesktopAssistantAgentOwner(send: (update: AssistantOwnerUpdate) => void, options: () => AgentOwnerOptions, previous: () => Previous = () => []) {
  const tasks = new Map<string, Frozen>();
  let guess: Guess | undefined;
  /** Ends all answers to questions from the middle of a task. They may outlive the task. */
  let asides = new AbortController();
  const dropGuess = () => { guess?.abort.abort(); guess = undefined; };
  /** The destinations main was told last. */
  let said: string | undefined;

  function forget(task: string) {
    tasks.get(task)?.request?.abort();
    tasks.delete(task);
    unfinished.delete(task);
  }
  const forgetAll = () => { for (const task of [...tasks.keys()]) forget(task); };

  function thinkAhead(event: Extract<AssistantOwnerEvent, { kind: 'think-ahead' }>) {
    dropGuess();
    const { agent, answerProvider, imageModel, wishes = '' } = options();
    const destinations = desktopAssistantAgentDestinations(answerProvider, imageModel);
    if (!agent || !answerProvider || !destinations || !imageModel || !('target' in imageModel)) return;
    const { target } = imageModel;
    const abort = new AbortController();
    const made: Guess = guess = { look: event.look, request: event.request, to: JSON.stringify([destinations, wishes]), abort, reply: Promise.resolve(undefined), found: [] };
    made.reply = nextDesktopAssistantAgentStep(answerProvider, event.request, [], event.observation, abort.signal, previous(),
      event.pngDataUrl ? { target, pngDataUrl: event.pngDataUrl } : undefined, [], target, made, made.found, undefined, wishes).catch(() => undefined);
  }

  /** The reply that is on its way already, when it is for this request and this screen. */
  async function plannedReply(event: Extract<AssistantOwnerEvent, { kind: 'agent-step' }>, frozen: Frozen, signal: AbortSignal): Promise<string | undefined> {
    const made = guess;
    guess = undefined;
    if (!made) return undefined;
    if (made.look !== event.ahead?.look || made.to !== JSON.stringify([frozen.destinations, frozen.wishes]) || !sameWords(made.request, event.request)) { made.abort.abort(); return undefined; }
    signal.addEventListener('abort', () => made.abort.abort(), { once: true });
    const reply = await made.reply;
    if (reply === undefined || (!event.ahead.exact && speaks(reply))) return undefined;
    made.used?.();
    frozen.found = [...made.found];
    return reply;
  }

  async function answerStep(event: Extract<AssistantOwnerEvent, { kind: 'agent-step' }>) {
    const reply = (text?: string, error?: string) => send({ phase: 'agent-reply', id: event.id, task: event.task, step: event.step, ...(text !== undefined ? { text } : {}), ...(error ? { error } : {}) });
    const frozen = tasks.get(event.task);
    if (!frozen) { reply(); return; }
    frozen.request?.abort();
    const request = frozen.request = new AbortController();
    let text: string | undefined;
    let error: string | undefined;
    try {
      text = await plannedReply(event, frozen, request.signal);
      request.signal.throwIfAborted();
      text ??= await nextDesktopAssistantAgentStep(frozen.provider, event.request, event.steps, event.observation, request.signal, frozen.previous,
        event.pngDataUrl && frozen.image ? { target: frozen.image, pngDataUrl: event.pngDataUrl, ...(event.closerPngDataUrl ? { closerPngDataUrl: event.closerPngDataUrl } : {}) } : undefined, event.heard, frozen.image, undefined, frozen.found ??= [], event.asked, frozen.wishes);
    } catch (reason) {
      // Main tries again after any other failure, and says itself that there was no answer.
      if (reason instanceof ImageModelError && reason.final) error = reason.message;
    }
    if (!request.signal.aborted) reply(text, error);
  }

  async function answerCheck(event: Extract<AssistantOwnerEvent, { kind: 'agent-check' | 'agent-meant' | 'agent-label' }>) {
    const frozen = tasks.get(event.task);
    const reply = (text?: string) => send({ phase: 'agent-reply', id: event.id, task: event.task, step: event.step, ...(text !== undefined ? { text } : {}) });
    if (!frozen) { reply(); return; }
    frozen.request?.abort();
    const request = frozen.request = new AbortController();
    let text: string | undefined;
    try {
      text = event.kind === 'agent-label' ? await translateDesktopAssistantLabel(frozen.provider, event.label, request.signal)
        : event.kind === 'agent-meant' ? await whichDesktopAssistantMeant(frozen.provider, event.question, request.signal)
        : await checkDesktopAssistantAsked(frozen.provider, event.question, request.signal);
    } catch { /* then the user is asked */ }
    if (!request.signal.aborted) reply(text);
  }

  /** Has a request of its own, so it never holds up a step or ends with one. */
  async function answerAside({ aside, task, pngDataUrl, ...about }: Extract<AssistantOwnerEvent, { kind: 'agent-aside' }>) {
    const frozen = tasks.get(task);
    let told = false;
    const sorted = (sort: 'question' | 'change' | 'other') => { told = true; send({ phase: 'aside-sorted', aside, sort }); };
    if (!frozen) { sorted('change'); return; }
    const { signal } = asides;
    try {
      const answer = await answerDesktopAssistantAside(frozen.provider, about, previous(), pngDataUrl && frozen.image ? { target: frozen.image, pngDataUrl } : undefined, sorted, signal, frozen.wishes);
      if (answer?.text && !signal.aborted) send({ phase: 'aside-answered', aside, ...answer });
    } catch {
      if (signal.aborted) return;
      if (told) send({ phase: 'aside-answered', aside, text: 'I couldn’t find that out just now.' });
      else sorted('change');
    }
  }
  const dropAsides = () => { asides.abort(); asides = new AbortController(); };

  return {
    /** Tells main where tasks go, when that changed. Call it after every render. */
    settingChanged() {
      const { agent, answerProvider, imageModel, pointerSpeed } = options();
      if (!agent) return;
      const destinations = desktopAssistantAgentDestinations(answerProvider, imageModel);
      const now = JSON.stringify([destinations, pointerSpeed]);
      if (now === said) return;
      said = now;
      send({ phase: 'agent-setting', on: true, ...(destinations ? { destinations } : {}), ...(pointerSpeed ? { pointerSpeed } : {}) });
    },
    /** The task that runs now, if any. */
    running: () => [...tasks.keys()].at(-1),
    /** Starts a task. False when there are none here, or no model for them. */
    propose(id: string, previous: Previous): boolean {
      const { agent, answerProvider, imageModel, wishes = '' } = options();
      const destinations = desktopAssistantAgentDestinations(answerProvider, imageModel);
      if (!agent || !answerProvider || !destinations) return false;
      const task = crypto.randomUUID();
      unfinished.add(task);
      tasks.set(task, structuredClone({
        provider: answerProvider, destinations, previous: [...previous], wishes,
        ...(imageModel && 'target' in imageModel ? { image: imageModel.target } : {}),
      }));
      send({ phase: 'propose-task', id, task, destinations });
      return true;
    },
    onEvent(event: AssistantOwnerEvent) {
      // The words it was for went somewhere else, or were none.
      if (['start', 'pause', 'discard-speech'].includes(event.kind) || (event.kind === 'ask' && !event.sees)) dropGuess();
      if (event.kind === 'agent-step') void answerStep(event);
      else if (event.kind === 'think-ahead') thinkAhead(event);
      else if (event.kind === 'agent-check' || event.kind === 'agent-meant' || event.kind === 'agent-label') void answerCheck(event);
      else if (event.kind === 'agent-aside') void answerAside(event);
      else if (event.kind === 'agent-end') forget(event.task);
      else if (event.kind === 'cancel') { dropGuess(); dropAsides(); forgetAll(); }
    },
    /** This page no longer owns the assistant. */
    stop() {
      dropGuess();
      dropAsides();
      forgetAll();
      if (said !== undefined) send({ phase: 'agent-setting', on: false });
    },
  };
}
