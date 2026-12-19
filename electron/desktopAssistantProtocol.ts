import type { DesktopAssistantDiagnostic, DesktopAssistantSettings } from './desktopAssistantActions';
import type { AgentStep } from './desktopAssistantAgent';
import type { ModelObservation } from './desktopAssistantAgentActions';
import type { HudHitRect } from './hudBounds';
import type { HighlightLayout } from './desktopAssistantHighlightGeometry';

export const ASSISTANT_REGION_MAX_DATA_URL = 4_000_000;

/** A screen area waiting to go with the next spoken question. Only its thumbnail reaches the panel. */
export type AssistantAttachment = { thumb: string; destination?: string };

/** Where a task's requests go, as the user reads it. Frozen when the task starts. */
export type AgentDestinations = { text: string; image?: string };

/** A card from agent mode. Everything in it is shown as plain text: much of it comes from the screen or the model. */
export type AgentCard = {
  kind: 'offer' | 'step';
  /** What the model says this step does. */
  says?: string;
  /** The whole text that will be typed, with line breaks and hidden characters made visible. */
  text?: string;
  /** What is in the field that Enter acts on, written out the same way. */
  field?: string;
  notes: string[];
  /** On the offer: where the task would send things. The panel writes out what is sent. */
  destinations?: AgentDestinations;
};

export const DESKTOP_ASSISTANT_SHORTCUTS = ['off', 'Control+Shift+F10', 'Control+Shift+F11'] as const;
export type DesktopAssistantShortcut = (typeof DESKTOP_ASSISTANT_SHORTCUTS)[number];

export function isDesktopAssistantShortcut(value: unknown): value is DesktopAssistantShortcut {
  return typeof value === 'string' && (DESKTOP_ASSISTANT_SHORTCUTS as readonly string[]).includes(value);
}

/** `plain`: the message is the model's or the screen's words during a task, so it is never rendered as Markdown. */
export type AssistantPanelState =
  | { phase: 'starting' | 'listening'; id: string; message?: string; plain?: true;
      /** A task is waiting for the user's spoken answer. */
      task?: true; offer?: { title: string; token: string }; attachment?: AssistantAttachment }
  | { phase: 'thinking'; id: string; activity?: 'searching' | 'opening' | 'answering' | 'running' | 'acting'; targetLabel?: string; message?: string; plain?: true;
      /** Where the running task's requests go. */
      destinations?: AgentDestinations; attachment?: AssistantAttachment }
  | { phase: 'error' | 'ended'; id: string; message: string }
  | { phase: 'marking'; id: string }
  | { phase: 'preview'; id: string; token: string; title: string; command: string; opening?: boolean; click?: boolean; run?: true;
      /** The command is not on the read-only allowlist, so it may change the PC. */
      changes?: true; agent?: AgentCard };

export type AssistantOwnerEvent =
  | { kind: 'start'; id: string; session: string; image?: true }
  | { kind: 'cancel'; id: string; session: string }
  | { kind: 'pause'; id: string }
  | { kind: 'ask-region'; id: string; session: string; question: string; pngDataUrl: string }
  /** `several`: the words hold a second thing to do, so opening an app or pointing at a control is not all of it. */
  | { kind: 'ask'; id: string; appNotFound?: true; several?: true }
  /** Ask the model which of a window's visible control names the user described. */
  /** Answer the user's question from the output of a command they approved. `fallback` is shown if that fails. */
  | { kind: 'explain-command'; id: string; session: string; request: string; steps: { command: string; output: string }[]; fallback: string; more: boolean }
  | { kind: 'pick-control'; id: string; session: string; request: string; window: string; names: string[]; kinds: string[] }
  | { kind: 'discard-speech'; id: string }
  /** How a turn ended (an answer, a highlight, a command's result), so a follow-up ("highlight it again") has the context. */
  | { kind: 'remember'; session: string; question: string; answer: string;
      /** A task's last words, which can hold text from the screen. A command proposed with it in view has to ask first. */
      fromScreen?: true }
  /** The user pressed "Turn on". The owner answers with an agent-setting that carries the nonce, once the setting is saved. */
  | { kind: 'enable-agent'; id: string; session: string; task: string; nonce: string }
  /** Ask the task's frozen provider for the next action. `step` comes back with the reply. */
  | { kind: 'agent-step'; id: string; session: string; task: string; step: string; request: string; steps: AgentStep[]; observation: ModelObservation; pngDataUrl?: string }
  /** The task is over, however it ended: stop its request and forget its frozen provider. */
  | { kind: 'agent-end'; task: string;
      /** The user said "Not now" to the offer, so it is not made again in this session. */
      declined?: true };
export type AssistantMicLevel = { id: string; level: number };
export type AssistantOwnerUpdate =
  | { phase: 'listening' | 'thinking' | 'searching'; id: string }
  /** The user really began to speak, not only a click or a cough. Sent only where tasks are possible. */
  | { phase: 'speech'; id: string }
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
