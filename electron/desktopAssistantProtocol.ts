import type { DesktopAssistantDiagnostic, DesktopAssistantSettings } from './desktopAssistantActions';
import type { HudHitRect } from './hudBounds';
import type { HighlightLayout } from './desktopAssistantHighlightGeometry';

export const ASSISTANT_REGION_MAX_QUESTION = 500;
export const ASSISTANT_REGION_MAX_DATA_URL = 4_000_000;

export type AssistantRegionRect = { x: number; y: number; width: number; height: number };
export type AssistantRegionPreview = { token: string; dataUrl: string; width: number; height: number };
export interface AssistantRegionBridge {
  ready(): Promise<{ destination: string } | null>;
  capture(rect: HudHitRect): Promise<AssistantRegionPreview | null>;
  send(token: string, question: string): Promise<boolean>;
  cancel(session?: boolean): Promise<void>;
}

export const DESKTOP_ASSISTANT_SHORTCUTS = ['off', 'Control+Shift+F10', 'Control+Shift+F11'] as const;
export type DesktopAssistantShortcut = (typeof DESKTOP_ASSISTANT_SHORTCUTS)[number];

export function isDesktopAssistantShortcut(value: unknown): value is DesktopAssistantShortcut {
  return typeof value === 'string' && (DESKTOP_ASSISTANT_SHORTCUTS as readonly string[]).includes(value);
}

export type AssistantPanelState =
  | { phase: 'starting' | 'listening'; id: string; message?: string; offer?: { title: string; token: string } }
  | { phase: 'thinking'; id: string; activity?: 'searching' | 'opening' | 'answering' | 'running'; targetLabel?: string; message?: string }
  | { phase: 'error' | 'ended'; id: string; message: string }
  | { phase: 'marking'; id: string }
  | { phase: 'selecting-region'; id: string }
  | { phase: 'region-pausing'; id: string }
  | { phase: 'preview'; id: string; token: string; title: string; command: string; opening?: boolean; click?: boolean };

export type AssistantOwnerEvent =
  | { kind: 'start' | 'cancel'; id: string; session: string }
  | { kind: 'pause'; id: string }
  | { kind: 'pause-for-region'; id: string; session: string }
  | { kind: 'ask-region'; id: string; session: string; question: string; pngDataUrl: string }
  | { kind: 'ask'; id: string; appNotFound?: true }
  | { kind: 'discard-speech'; id: string };
export type AssistantMicLevel = { id: string; level: number };
export type AssistantOwnerUpdate =
  | { phase: 'listening' | 'thinking' | 'searching'; id: string }
  | ({ phase: 'level' } & AssistantMicLevel)
  | { phase: 'answered' | 'answer-preview' | 'region-answered'; id: string; text: string }
  | { phase: 'region-paused'; id: string; destination?: string; reason?: string }
  | { phase: 'offer'; id: string; action: DesktopAssistantSettings; text: string }
  | { phase: 'propose-action'; id: string; action: DesktopAssistantDiagnostic }
  | { phase: 'propose-app'; id: string; name: string }
  | { phase: 'highlight'; id: string; label: string }
  | { phase: 'mark-screen'; id: string }
  | { phase: 'empty-turn' | 'too-long'; id: string }
  | { phase: 'error'; id: string; code: 'busy' | 'permission' | 'provider' | 'failed' }
  | { phase: 'transcribed'; id: string; text: string };

export type AssistantPanelAction = 'stop' | 'cancel' | 'approve' | 'reject' | 'accept-offer' | 'mark-screen' | 'select-screen-region';

export interface AssistantMarkupBridge {
  ready(): Promise<'draw' | 'highlight' | null>;
  layout(): Promise<HighlightLayout | null>;
  highlightPresented(): void;
  pin(toolbar: HudHitRect | null): void;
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
