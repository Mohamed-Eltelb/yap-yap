// The renderer's half of agent mode. Main drives the mouse and keyboard; this page holds the AI providers. It keeps a
// frozen copy of them for each task, so changing the settings never redirects a task that has started.
import type { AgentDestinations, AssistantOwnerEvent, AssistantOwnerUpdate } from '../../electron/desktopAssistantProtocol';
import { isProviderConfigured, PROVIDER_CATALOG } from '../services/providers/catalog';
import { checkDesktopAssistantAsked, nextDesktopAssistantAgentStep, resolveDesktopAssistantImageModel, type DesktopAssistantImageTarget, type FoundOut, type StepAhead } from '../services/providers/engine';
import type { ProviderConfig, ProviderId, SettingsState } from '../types/app';
import { quietAssistantEars } from './desktopAssistantEars';
import { takeMicrophoneLease } from './microphoneLease';

type ImageModel = { target: DesktopAssistantImageTarget } | { reason: string };
type Previous = readonly { question: string; answer: string }[];

export type AgentOwnerOptions = {
  /** The saved setting. Undefined means this build does not offer tasks, and nothing here says a word. */
  agent?: boolean;
  /** Saves the setting as on. The task waits until `agent` reads true. `stillWanted` turns false when the offer is over. */
  onEnableAgent?(stillWanted: () => boolean): void;
  answerProvider?: ProviderConfig;
  imageModel?: ImageModel;
};

/** Tasks exist on Windows only. */
export const desktopAssistantAgentAvailable = () => window.yapyap?.platform === 'win32' && Boolean(window.yapyap.desktopAssistant);

/** The models the assistant answers with. The app and the setting's disclosure both use this, so they cannot disagree. */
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

const OFF = 'off';

/** The tasks main has not ended yet, from the offer on. */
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
  const dropGuess = () => { guess?.abort.abort(); guess = undefined; };
  /** What main was told last: OFF, or the destinations. */
  let said: string | undefined;
  let confirming: { task: string; nonce: string } | undefined;

  function forget(task: string) {
    tasks.get(task)?.request?.abort();
    tasks.delete(task);
    unfinished.delete(task);
    if (confirming?.task === task) confirming = undefined;
  }
  const forgetAll = () => { for (const task of [...tasks.keys()]) forget(task); };

  function thinkAhead(event: Extract<AssistantOwnerEvent, { kind: 'think-ahead' }>) {
    dropGuess();
    const { agent, answerProvider, imageModel } = options();
    const destinations = desktopAssistantAgentDestinations(answerProvider, imageModel);
    if (!agent || !answerProvider || !destinations || !imageModel || !('target' in imageModel)) return;
    const { target } = imageModel;
    const abort = new AbortController();
    const made: Guess = guess = { look: event.look, request: event.request, to: JSON.stringify(destinations), abort, reply: Promise.resolve(undefined), found: [] };
    made.reply = nextDesktopAssistantAgentStep(answerProvider, event.request, [], event.observation, abort.signal, previous(),
      event.pngDataUrl ? { target, pngDataUrl: event.pngDataUrl } : undefined, [], target, made, made.found).catch(() => undefined);
  }

  /** The reply that is on its way already, when it is for this request and this screen. */
  async function plannedReply(event: Extract<AssistantOwnerEvent, { kind: 'agent-step' }>, frozen: Frozen, signal: AbortSignal): Promise<string | undefined> {
    const made = guess;
    guess = undefined;
    if (!made) return undefined;
    if (made.look !== event.ahead?.look || made.to !== JSON.stringify(frozen.destinations) || !sameWords(made.request, event.request)) { made.abort.abort(); return undefined; }
    signal.addEventListener('abort', () => made.abort.abort(), { once: true });
    const reply = await made.reply;
    if (reply === undefined || (!event.ahead.exact && speaks(reply))) return undefined;
    made.used?.();
    frozen.found = [...made.found];
    return reply;
  }

  async function answerStep(event: Extract<AssistantOwnerEvent, { kind: 'agent-step' }>) {
    const reply = (text?: string) => send({ phase: 'agent-reply', id: event.id, task: event.task, step: event.step, ...(text !== undefined ? { text } : {}) });
    const frozen = tasks.get(event.task);
    if (!frozen) { reply(); return; }
    frozen.request?.abort();
    const request = frozen.request = new AbortController();
    let text: string | undefined;
    try {
      text = await plannedReply(event, frozen, request.signal);
      request.signal.throwIfAborted();
      text ??= await nextDesktopAssistantAgentStep(frozen.provider, event.request, event.steps, event.observation, request.signal, frozen.previous,
        event.pngDataUrl && frozen.image ? { target: frozen.image, pngDataUrl: event.pngDataUrl, ...(event.closerPngDataUrl ? { closerPngDataUrl: event.closerPngDataUrl } : {}) } : undefined, event.heard, frozen.image, undefined, frozen.found ??= []);
    } catch { /* main says that there was no answer */ }
    if (!request.signal.aborted) reply(text);
  }

  async function answerCheck(event: Extract<AssistantOwnerEvent, { kind: 'agent-check' }>) {
    const frozen = tasks.get(event.task);
    const reply = (text?: string) => send({ phase: 'agent-reply', id: event.id, task: event.task, step: event.step, ...(text !== undefined ? { text } : {}) });
    if (!frozen) { reply(); return; }
    frozen.request?.abort();
    const request = frozen.request = new AbortController();
    let text: string | undefined;
    try { text = await checkDesktopAssistantAsked(frozen.provider, event.question, request.signal); } catch { /* then the user is asked */ }
    if (!request.signal.aborted) reply(text);
  }

  return {
    /** Tells main about the saved setting when it or a destination changed. Call it after every render. */
    settingChanged() {
      const { agent, answerProvider, imageModel } = options();
      if (agent === undefined && said === undefined) return;
      if (agent !== true) {
        // Stops this page's own request at once, without waiting for main.
        if (said !== undefined && said !== OFF) { dropGuess(); forgetAll(); }
        if (said !== OFF) send({ phase: 'agent-setting', on: false });
        said = OFF;
        return;
      }
      const frozen = confirming && tasks.get(confirming.task);
      if (confirming && frozen) {
        send({ phase: 'agent-setting', on: true, destinations: frozen.destinations, confirms: confirming.nonce });
        said = JSON.stringify(frozen.destinations);
      }
      confirming = undefined;
      const destinations = desktopAssistantAgentDestinations(answerProvider, imageModel);
      const now = JSON.stringify(destinations ?? null);
      if (now === said) return;
      said = now;
      send({ phase: 'agent-setting', on: true, ...(destinations ? { destinations } : {}) });
    },
    /** The task that runs now, if any. */
    running: () => [...tasks.keys()].at(-1),
    /** Passes the model's marker on as a task. False when the setting does not allow that marker. */
    propose(id: string, marker: 'task' | 'offer', previous: Previous): boolean {
      const { agent, answerProvider, imageModel } = options();
      if (agent !== (marker === 'task')) return false;
      const destinations = desktopAssistantAgentDestinations(answerProvider, imageModel);
      if (!answerProvider || !destinations) return false;
      const task = crypto.randomUUID();
      unfinished.add(task);
      tasks.set(task, structuredClone({
        provider: answerProvider, destinations, previous: [...previous],
        ...(imageModel && 'target' in imageModel ? { image: imageModel.target } : {}),
      }));
      send({ phase: marker === 'task' ? 'propose-task' : 'task-offer', id, task, destinations });
      return true;
    },
    onEvent(event: AssistantOwnerEvent) {
      // The words it was for went somewhere else, or were none.
      if (['start', 'pause', 'discard-speech'].includes(event.kind) || (event.kind === 'ask' && !event.sees)) dropGuess();
      if (event.kind === 'agent-step') void answerStep(event);
      else if (event.kind === 'think-ahead') thinkAhead(event);
      else if (event.kind === 'agent-check') void answerCheck(event);
      else if (event.kind === 'agent-end') forget(event.task);
      else if (event.kind === 'cancel') { dropGuess(); forgetAll(); }
      else if (event.kind === 'enable-agent' && tasks.has(event.task) && options().agent !== undefined) {
        confirming = { task: event.task, nonce: event.nonce };
        if (options().agent) this.settingChanged();
        else options().onEnableAgent?.(() => confirming?.nonce === event.nonce);
      }
    },
    /** This page no longer owns the assistant. */
    stop() {
      dropGuess();
      forgetAll();
      if (said !== undefined && said !== OFF) send({ phase: 'agent-setting', on: false });
    },
  };
}
