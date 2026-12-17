import type { DesktopAssistantDiagnostic } from './desktopAssistantActions';
import type { HudHitRect } from './hudBounds';

export const DESKTOP_ASSISTANT_SHORTCUTS = ['off', 'Control+Shift+F10', 'Control+Shift+F11'] as const;
export type DesktopAssistantShortcut = (typeof DESKTOP_ASSISTANT_SHORTCUTS)[number];

export function isDesktopAssistantShortcut(value: unknown): value is DesktopAssistantShortcut {
  return typeof value === 'string' && (DESKTOP_ASSISTANT_SHORTCUTS as readonly string[]).includes(value);
}

export type AssistantPanelState =
  | { phase: 'starting' | 'listening'; id: string; message?: string }
  | { phase: 'thinking'; id: string; activity?: 'searching' | 'opening' | 'answering' | 'running'; targetLabel?: string; message?: string }
  | { phase: 'error' | 'ended'; id: string; message: string }
  | { phase: 'preview'; id: string; token: string; title: string; command: string; opening?: boolean };

export type AssistantOwnerEvent =
  | { kind: 'start' | 'cancel'; id: string; session: string }
  | { kind: 'ask'; id: string; appNotFound?: true }
  | { kind: 'discard-speech'; id: string };
export type AssistantMicLevel = { id: string; level: number };
export type AssistantOwnerUpdate =
  | { phase: 'listening' | 'thinking' | 'searching'; id: string }
  | ({ phase: 'level' } & AssistantMicLevel)
  | { phase: 'answered' | 'answer-preview'; id: string; text: string }
  | { phase: 'propose-action'; id: string; action: DesktopAssistantDiagnostic }
  | { phase: 'propose-app'; id: string; name: string }
  | { phase: 'empty-turn' | 'too-long'; id: string }
  | { phase: 'error'; id: string; code: 'busy' | 'permission' | 'provider' | 'failed' }
  | { phase: 'transcribed'; id: string; text: string };

export type AssistantPanelAction = 'stop' | 'cancel' | 'approve' | 'reject';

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
