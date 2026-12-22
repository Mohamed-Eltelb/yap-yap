import type { DesktopAssistantDiagnostic, DesktopAssistantSettings } from './desktopAssistantActions';
import type { AgentStep } from './desktopAssistantAgent';
import type { AskedQuestion } from './desktopAssistantAgentAsked';
import type { ModelObservation } from './desktopAssistantAgentActions';
import type { HudHitRect } from './hudBounds';
import type { HighlightLayout } from './desktopAssistantHighlightGeometry';

export const ASSISTANT_REGION_MAX_DATA_URL = 4_000_000;

/** A screen area waiting to go with the next spoken question. Only its thumbnail reaches the panel. */
export type AssistantAttachment = { thumb: string; destination?: string };

/** Where a task's requests go, as the user reads it. Frozen when the task starts. */
export type AgentDestinations = { text: string; image?: string;
  /** The model that decides reads pictures itself, so it gets one with every step. Otherwise only when a window tells little. */
  sees?: true };

/** The offer to turn tasks on. The panel writes out what is sent. Steps never show a card. */
export type AgentCard = { kind: 'offer'; destinations: AgentDestinations };

export const DESKTOP_ASSISTANT_SHORTCUTS = ['off', 'Control+Shift+F10', 'Control+Shift+F11'] as const;
export type DesktopAssistantShortcut = (typeof DESKTOP_ASSISTANT_SHORTCUTS)[number];

export function isDesktopAssistantShortcut(value: unknown): value is DesktopAssistantShortcut {
  return typeof value === 'string' && (DESKTOP_ASSISTANT_SHORTCUTS as readonly string[]).includes(value);
}

/** `plain`: the message is the model's or the screen's words during a task, so it is never rendered as Markdown. */
export type AssistantPanelState =
  | { phase: 'starting' | 'listening'; id: string; message?: string; plain?: true;
      /** A task is waiting for the user's spoken answer. */
      task?: true;
      /** The task in a few words. */
      goal?: string;
      /** The question is written on the screen, so the panel doesn't repeat it. */
      onScreen?: true; offer?: { title: string; token: string }; attachment?: AssistantAttachment }
  | { phase: 'thinking'; id: string; activity?: 'searching' | 'opening' | 'answering' | 'running' | 'acting'; targetLabel?: string; message?: string; plain?: true;
      /** Where the running task's requests go. */
      destinations?: AgentDestinations; attachment?: AssistantAttachment;
      goal?: string;
      /** `targetLabel` asks something of the user, so it shows instead of the task. */
      wanted?: true;
      /** The microphone is on while this works. */
      hearing?: boolean }
  | { phase: 'error' | 'ended'; id: string; message: string }
  | { phase: 'marking'; id: string }
  | { phase: 'preview'; id: string; token: string; title: string; command: string; run?: true;
      /** The command is not on the read-only allowlist, so it may change the PC. */
      changes?: true; agent?: AgentCard };

export type AssistantOwnerEvent =
  | { kind: 'start'; id: string; session: string; image?: true }
  | { kind: 'cancel'; id: string; session: string }
  | { kind: 'pause'; id: string }
  | { kind: 'ask-region'; id: string; session: string; question: string; pngDataUrl: string }
  /** `several`: the words hold a second thing to do, so opening an app or pointing at a control is not all of it. */
  | { kind: 'ask'; id: string; appNotFound?: true; several?: true;
      /** Begin with a look at the screen, whatever the request is. */
      sees?: true;
      /** That look showed that the request has nothing to do with the screen. These are its words again. */
      handed?: string }
  /** Ask the model which of a window's visible control names the user described. */
  /** Answer the user's question from the output of a command they approved. `fallback` is shown if that fails. */
  | { kind: 'explain-command'; id: string; session: string; request: string; steps: { command: string; output: string }[]; fallback: string; more: boolean }
  | { kind: 'pick-control'; id: string; session: string; request: string; window: string; names: string[]; kinds: string[] }
  | { kind: 'discard-speech'; id: string }
  /** The user said more than a plain yes or no to a command on the screen. The answer is an `answer-checked`. */
  | { kind: 'check-answer'; id: string; request: string; question: string; reply: string }
  /** How a turn ended (an answer, a highlight, a command's result), so a follow-up ("highlight it again") has the context. */
  | { kind: 'remember'; session: string; question: string; answer: string;
      /** A task's last words, which can hold text from the screen. A command proposed with it in view has to ask first. */
      fromScreen?: true }
  /** The user pressed "Turn on". The owner answers with an agent-setting that carries the nonce, once the setting is saved. */
  | { kind: 'enable-agent'; id: string; session: string; task: string; nonce: string }
  /** Ask the task's frozen provider for the next action. `step` comes back with the reply. */
  | { kind: 'agent-step'; id: string; session: string; task: string; step: string; request: string; steps: AgentStep[]; observation: ModelObservation; pngDataUrl?: string;
      /** A sharper picture of the part that the model wanted to see closer. */
      closerPngDataUrl?: string;
      /** Picked up by the microphone while the task works. */
      heard?: string[];
      /** A think-ahead was about this window, which has not changed in a way that matters to a press. `exact`: nor in any other. */
      ahead?: { look: string; exact: boolean } }
  /** The user has gone quiet and may be done: work out the first step for these words. It counts only when they were all of them. */
  | { kind: 'think-ahead'; id: string; session: string; look: string; request: string; observation: ModelObservation; pngDataUrl?: string }
  /** Ask the same provider whether the user's words asked for a step. The answer is an agent-reply too. */
  | { kind: 'agent-check'; id: string; session: string; task: string; step: string; question: AskedQuestion }
  /** The task is over, however it ended: stop its request and forget its frozen provider. */
  | { kind: 'agent-end'; task: string;
      /** The user said "Not now" to the offer, so it is not made again in this session. */
      declined?: true };
export type AssistantMicLevel = { id: string; level: number };
export type AssistantOwnerUpdate =
  | { phase: 'listening' | 'thinking' | 'searching'; id: string }
  /** The user really began to speak, not only a click or a cough. Sent only where tasks are possible. */
  | { phase: 'speech'; id: string }
  /** The user has paused, and may be done. */
  | { phase: 'quiet'; id: string }
  /** What they seem to have said until this pause. Nothing is done because of it. */
  | { phase: 'guess'; id: string; text: string }
  | ({ phase: 'level' } & AssistantMicLevel)
  | { phase: 'answered' | 'answer-preview' | 'region-answered'; id: string; text: string }
  | { phase: 'image-target'; id: string; destination?: string; reason?: string }
  | { phase: 'offer'; id: string; action: DesktopAssistantSettings; text: string }
  | { phase: 'propose-action'; id: string; action: DesktopAssistantDiagnostic }
  | { phase: 'propose-app'; id: string; name: string }
  | { phase: 'highlight'; id: string; label: string }
  | { phase: 'picked-control'; id: string; name?: string }
  /** `approval` is the user's setting: ask for each command, run read-only ones on their own, or run all. */
  | { phase: 'propose-command'; id: string; command: string; approval?: 'ask' | 'safe' | 'full' }
  | { phase: 'mark-screen'; id: string }
  | { phase: 'empty-turn' | 'too-long'; id: string }
  | { phase: 'error'; id: string; code: 'busy' | 'permission' | 'provider' | 'failed' }
  /** `approval` is the user's setting for what runs without a card: see propose-command. */
  /** Whether the saved setting allows tasks, and where they would go. Main starts nothing without it. */
  | { phase: 'agent-setting'; on: boolean; destinations?: AgentDestinations; confirms?: string }
  /** The model says the request is an on-screen task. `task` is a fresh id; the task itself is always the user's own words. */
  | { phase: 'propose-task' | 'task-offer'; id: string; task: string; destinations: AgentDestinations }
  /** The microphone is on, or off again, while the assistant works. */
  | { phase: 'hearing'; on: boolean }
  /** The rest of a request that went on after a short pause. */
  | { phase: 'transcribed-more'; id: string; text: string }
  /** Words picked up while the task works. */
  | { phase: 'task-heard'; id: string; task: string; text: string }
  | { phase: 'answer-checked'; id: string; text?: string }
  | { phase: 'agent-reply'; id: string; task: string; step: string; text?: string }
  | { phase: 'transcribed'; id: string; text: string; approval?: 'ask' | 'safe' | 'full' };

export type AssistantPanelAction = 'stop' | 'cancel' | 'approve' | 'reject' | 'accept-offer' | 'mark-screen' | 'drop-attachment' | 'stop-task';

export interface AssistantMarkupBridge {
  ready(): Promise<'draw' | 'highlight' | null>;
  layout(): Promise<HighlightLayout | null>;
  highlightPresented(): void;
  pin(toolbar: HudHitRect | null): void;
  /** Capture this area (window pixels), marks included, for the next spoken question. */
  ask(area: HudHitRect): Promise<boolean>;
  close(): void;
  cancelSession(): void;
}

export interface DesktopAssistantBridge {
  configure(shortcut: DesktopAssistantShortcut): Promise<boolean>;
  start(): Promise<boolean>;
  /** Resolves once a running task is over. False when there was none. */
  stopTaskForDictation(): Promise<boolean>;
  ownerReady(): void;
  ownerUpdate(update: AssistantOwnerUpdate): void;
  onOwnerEvent(cb: (event: AssistantOwnerEvent) => void): () => void;
  panelReady(): Promise<AssistantPanelState | null>;
  control(id: string, action: AssistantPanelAction, token?: string): void;
  copyResponse(id: string): Promise<boolean>;
  setHitRegions(rects: HudHitRect[]): void;
  onPanelState(cb: (state: AssistantPanelState) => void): () => void;
  onLevel(cb: (sample: AssistantMicLevel) => void): () => void;
}
