import type { DesktopAssistantDiagnostic, DesktopAssistantSettings } from './desktopAssistantActions';
import type { HudHitRect } from './hudBounds';
import type { HighlightLayout } from './desktopAssistantHighlightGeometry';

export const ASSISTANT_REGION_MAX_DATA_URL = 4_000_000;

/** A screen area waiting to go with the next spoken question. Only its thumbnail reaches the panel. */
export type AssistantAttachment = { thumb: string; destination?: string };

export const DESKTOP_ASSISTANT_SHORTCUTS = ['off', 'Control+Shift+F10', 'Control+Shift+F11'] as const;
export type DesktopAssistantShortcut = (typeof DESKTOP_ASSISTANT_SHORTCUTS)[number];

export function isDesktopAssistantShortcut(value: unknown): value is DesktopAssistantShortcut {
  return typeof value === 'string' && (DESKTOP_ASSISTANT_SHORTCUTS as readonly string[]).includes(value);
}

export type AssistantPanelState =
  | { phase: 'starting' | 'listening'; id: string; message?: string; offer?: { title: string; token: string }; attachment?: AssistantAttachment }
  | { phase: 'thinking'; id: string; activity?: 'searching' | 'opening' | 'answering' | 'running'; targetLabel?: string; message?: string; attachment?: AssistantAttachment }
  | { phase: 'error' | 'ended'; id: string; message: string }
  | { phase: 'marking'; id: string }
  | { phase: 'preview'; id: string; token: string; title: string; command: string; opening?: boolean; click?: boolean; run?: true;
      /** The command is not on the read-only allowlist, so it may change the PC. */
      changes?: true };

export type AssistantOwnerEvent =
  | { kind: 'start'; id: string; session: string; image?: true }
  | { kind: 'cancel'; id: string; session: string }
  | { kind: 'pause'; id: string }
  | { kind: 'ask-region'; id: string; session: string; question: string; pngDataUrl: string }
  | { kind: 'ask'; id: string; appNotFound?: true }
  /** Ask the model which of a window's visible control names the user described. */
  /** Answer the user's question from the output of a command they approved. `fallback` is shown if that fails. */
  | { kind: 'explain-command'; id: string; session: string; request: string; steps: { command: string; output: string }[]; fallback: string; more: boolean }
  | { kind: 'pick-control'; id: string; session: string; request: string; window: string; names: string[]; kinds: string[] }
  | { kind: 'discard-speech'; id: string }
  /** How a turn ended (an answer, a highlight, a command's result), so a follow-up ("highlight it again") has the context. */
  | { kind: 'remember'; session: string; question: string; answer: string };
export type AssistantMicLevel = { id: string; level: number };
export type AssistantOwnerUpdate =
  | { phase: 'listening' | 'thinking' | 'searching'; id: string }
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
  | { phase: 'transcribed'; id: string; text: string; approval?: 'ask' | 'safe' | 'full' };

export type AssistantPanelAction = 'stop' | 'cancel' | 'approve' | 'reject' | 'accept-offer' | 'mark-screen' | 'drop-attachment';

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
