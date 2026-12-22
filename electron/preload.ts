import type { SelectedText } from './dictationContext';
import type { HudAction, ShortcutPhase } from './hudActions';
import type { LiveSocketEvent } from './liveSocket';
import type { ShortcutGroup, TransformShortcut } from './shortcutBindings';
import { contextBridge, ipcRenderer } from 'electron';
import type { AssistantBlocksBridge, ScreenScene } from './desktopAssistantBlocksLayout';
import type { AssistantMarkupBridge, AssistantMicLevel, AssistantOwnerEvent, AssistantPanelState, DesktopAssistantBridge } from './desktopAssistantProtocol';

function subscribeAssistant<T>(channel: string, cb: (state: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, state: T) => cb(state);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const desktopAssistant: DesktopAssistantBridge = {
  configure: shortcut => ipcRenderer.invoke('desktop-assistant:configure', shortcut),
  start: () => ipcRenderer.invoke('desktop-assistant:start'),
  stopTaskForDictation: () => ipcRenderer.invoke('desktop-assistant:stop-for-dictation'),
  ownerReady: () => ipcRenderer.send('desktop-assistant:owner-ready'),
  ownerUpdate: update => ipcRenderer.send('desktop-assistant:owner-update', update),
  onOwnerEvent: cb => subscribeAssistant<AssistantOwnerEvent>('desktop-assistant:owner-event', cb),
  panelReady: () => ipcRenderer.invoke('desktop-assistant:panel-ready'),
  control: (id, action, token) => ipcRenderer.send('desktop-assistant:control', id, action, token),
  copyResponse: id => ipcRenderer.invoke('desktop-assistant:copy-response', id),
  setHitRegions: rects => ipcRenderer.send('desktop-assistant:hit-regions', rects),
  onPanelState: cb => subscribeAssistant<AssistantPanelState>('desktop-assistant:panel-state', cb),
  onLevel: cb => subscribeAssistant<AssistantMicLevel>('desktop-assistant:level', cb),
};

const isAssistantPanel = process.argv.includes('--yapyap-desktop-assistant-ui') || window.location.hash === '#/desktop-assistant';
const isAssistantMarkup = process.argv.includes('--yapyap-assistant-markup');
if (process.platform === 'win32' && isAssistantMarkup) {
  const bridge: AssistantMarkupBridge = {
    ready: () => ipcRenderer.invoke('assistant-markup:ready'),
    layout: () => ipcRenderer.invoke('assistant-markup:layout'),
    highlightPresented: () => ipcRenderer.send('assistant-markup:highlight-presented'),
    pin: rect => ipcRenderer.send('assistant-markup:pin', rect),
    ask: area => ipcRenderer.invoke('assistant-markup:ask', area),
    close: () => ipcRenderer.send('assistant-markup:close'),
    cancelSession: () => ipcRenderer.send('assistant-markup:cancel-session'),
  };
  contextBridge.exposeInMainWorld('yapMarkup', bridge);
} else if (process.platform === 'win32' && process.argv.includes('--yapyap-assistant-blocks')) {
  const bridge: AssistantBlocksBridge = {
    ready: () => ipcRenderer.invoke('assistant-blocks:ready'),
    onScene: cb => subscribeAssistant<ScreenScene | null>('assistant-blocks:scene', cb),
    presented: turn => ipcRenderer.send('assistant-blocks:presented', turn),
    hitRegions: rects => ipcRenderer.send('assistant-blocks:hit-regions', rects),
    dismiss: id => ipcRenderer.send('assistant-blocks:dismiss', id),
    pick: id => ipcRenderer.send('assistant-blocks:pick', id),
    copy: id => ipcRenderer.invoke('assistant-blocks:copy', id),
  };
  contextBridge.exposeInMainWorld('yapBlocks', bridge);
} else if (process.platform === 'win32' && isAssistantPanel) {
  // This renderer does not have access to the main window’s provider/store/paste bridge.
  const { panelReady, control, copyResponse, setHitRegions, onPanelState, onLevel } = desktopAssistant;
  contextBridge.exposeInMainWorld('yapyap', { isElectron: true, platform: process.platform, desktopAssistant: { panelReady, control, copyResponse, setHitRegions, onPanelState, onLevel } });
} else contextBridge.exposeInMainWorld('yapyap', {
  isElectron: true,
  platform: process.platform,
  ...(process.platform === 'win32' ? { desktopAssistant } : {}),
  updates: {
    get: () => ipcRenderer.invoke('update:get'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    dismiss: () => ipcRenderer.invoke('update:dismiss'),
    getReleaseNotes: (version: string) => ipcRenderer.invoke('update:release-notes', version),
    onState: (cb: (state: unknown) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, state: unknown) => cb(state);
      ipcRenderer.on('update:state', handler);
      return () => ipcRenderer.removeListener('update:state', handler);
    },
  },
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  isMainWindowVisible: () => ipcRenderer.invoke('window:is-visible') as Promise<boolean>,
  onMainWindowShown: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('window:shown', handler);
    return () => ipcRenderer.removeListener('window:shown', handler);
  },
  setAppearance: (appearance: 'light' | 'dark' | 'system') =>
    ipcRenderer.send('app:set-appearance', appearance),
  setLaunchAtLogin: (enabled: boolean) => ipcRenderer.invoke('app:set-login-item', enabled),
  setSystemMute: (muted: boolean) => ipcRenderer.invoke('audio:set-mute', muted),
  updateShortcuts: (shortcuts: ShortcutGroup, transforms: TransformShortcut[]) =>
    ipcRenderer.invoke('shortcuts:update', shortcuts, transforms),
  setShortcutEditorOpen: (open: boolean) => ipcRenderer.send('shortcuts:editor', open),
  preparePaste: () => ipcRenderer.send('clipboard:prepare-paste'),
  captureDictationContext: () => ipcRenderer.invoke('dictation:capture-context'),
  captureSelection: (allowCopy?: boolean, retryEditorCopy?: boolean, trackSelectionStart?: boolean) =>
    ipcRenderer.invoke('selection:capture', allowCopy === true, retryEditorCopy === true, trackSelectionStart === true),
  openAskUrl: (url: string) => ipcRenderer.invoke('ask:open-url', url),
  watchPasteCorrections: (text: string) => ipcRenderer.invoke('dictation:watch-corrections', text),
  readOtherApps: () => ipcRenderer.invoke('import:other-apps'),
  pasteText: (text: string, keepOnClipboard?: boolean) =>
    ipcRenderer.invoke('clipboard:paste', text, keepOnClipboard === true),
  pasteHudText: (text: string, keepOnClipboard: boolean) =>
    ipcRenderer.invoke('clipboard:paste-hud-result', text, keepOnClipboard),
  replaceSelection: (selection: SelectedText, text: string, keepOnClipboard: boolean, allowCopy: boolean) =>
    ipcRenderer.invoke('selection:replace', selection, text, keepOnClipboard, allowCopy),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:copy', text),
  toggleHud: (show: boolean, state?: unknown) =>
    ipcRenderer.send('hud:toggle', { show, state }),
  hudReady: () => ipcRenderer.send('hud:ready'),
  setHudIgnoreMouse: (ignore: boolean) => ipcRenderer.send('hud:ignore-mouse', ignore),
  setHudHitRects: (rects: { left: number; top: number; right: number; bottom: number }[], update: boolean) =>
    ipcRenderer.send('hud:hit-rects', rects, update),
  sendHudAction: (action: HudAction) =>
    ipcRenderer.send('hud:action', action),
  onTriggerMode: (cb: (mode: 'dictate' | 'translate' | 'ask') => void) => {
    const handler = (_e: Electron.IpcRendererEvent, mode: 'dictate' | 'translate' | 'ask') =>
      cb(mode);
    ipcRenderer.on('trigger-mode', handler);
    return () => ipcRenderer.removeListener('trigger-mode', handler);
  },
  onTriggerTransform: (cb: (id: string | null) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, id: string | null) => cb(id);
    ipcRenderer.on('trigger-transform', handler);
    return () => ipcRenderer.removeListener('trigger-transform', handler);
  },
  onUnavailableTransformShortcuts: (cb: (ids: (string | null)[]) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, ids: (string | null)[]) => cb(ids);
    ipcRenderer.on('transform-shortcuts:unavailable', handler);
    return () => ipcRenderer.removeListener('transform-shortcuts:unavailable', handler);
  },
  onShortcutPhase: (cb: (phase: ShortcutPhase) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, phase: ShortcutPhase) => cb(phase);
    ipcRenderer.on('shortcut:phase', handler);
    return () => ipcRenderer.removeListener('shortcut:phase', handler);
  },
  onHudShown: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('hud:shown', handler);
    return () => ipcRenderer.removeListener('hud:shown', handler);
  },
  onHudState: (cb: (state: unknown) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('hud:state', handler);
    return () => ipcRenderer.removeListener('hud:state', handler);
  },
  onHudAction: (
    cb: (action: HudAction) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      action: HudAction
    ) => cb(action);
    ipcRenderer.on('hud:action', handler);
    return () => ipcRenderer.removeListener('hud:action', handler);
  },
  loadStore: () => ipcRenderer.invoke('store:load'),
  saveStore: (data: Record<string, unknown>) => ipcRenderer.invoke('store:save', data),
  loadAudio: (id: string) => ipcRenderer.invoke('store:load-audio', id) as Promise<string | null>,
  apiRequest: (req: {
    url: string;
    method: string;
    headers: Record<string, string>;
    bodyBase64?: string;
    bodyText?: string;
    timeoutMs?: number;
    requestId?: string;
    redirect?: 'error';
  }) => ipcRenderer.invoke('api:request', req),
  cancelApiRequest: (requestId: string) => ipcRenderer.send('api:request-cancel', requestId),
  /** Sends a request whose reply arrives in pieces, passing each piece to `onChunk` as it comes. */
  apiStream: (
    req: { url: string; method: string; headers: Record<string, string>; bodyText?: string; requestId?: string },
    onChunk: (text: string) => void
  ) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const handler = (_e: Electron.IpcRendererEvent, chunkId: string, text: string) => {
      if (chunkId === id) onChunk(text);
    };
    ipcRenderer.on('api:stream-chunk', handler);
    return (ipcRenderer.invoke('api:stream', { ...req, id }) as Promise<{ ok: boolean; status: number; text: string }>)
      .finally(() => ipcRenderer.removeListener('api:stream-chunk', handler));
  },
  apiMultipart: (req: {
    url: string;
    headers: Record<string, string>;
    fileBase64: string;
    fileName: string;
    mimeType: string;
    fields: Record<string, string | string[]>;
    requestId?: string;
  }) => ipcRenderer.invoke('api:multipart', req),
  apiWebSocket: (
    req: { url: string; headers?: Record<string, string>; protocols?: string[] },
    onEvent: (event: LiveSocketEvent) => void
  ) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const handler = (_e: Electron.IpcRendererEvent, eventId: string, event: LiveSocketEvent) => {
      if (eventId !== id) return;
      if (event.type === 'close') ipcRenderer.removeListener('api:ws-event', handler);
      onEvent(event);
    };
    ipcRenderer.on('api:ws-event', handler);
    ipcRenderer.send('api:ws-open', { ...req, id });
    return {
      sendText: (text: string) => ipcRenderer.send('api:ws-send-text', { id, text }),
      sendBinary: (data: Uint8Array) => ipcRenderer.send('api:ws-send-binary', { id, data }),
      close: (code?: number, discardPending?: boolean) => ipcRenderer.send('api:ws-close', { id, code, discardPending }),
    };
  },
});
