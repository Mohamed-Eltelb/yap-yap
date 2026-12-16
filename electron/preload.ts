import type { SelectedText } from './dictationContext';
import type { HudAction, ShortcutPhase } from './hudActions';
import type { LiveSocketEvent } from './liveSocket';
import type { ShortcutGroup, TransformShortcut } from './shortcutBindings';
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('yapyap', {
  isElectron: true,
  platform: process.platform,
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
  /** macOS only: what the Mac lets Yap Yap do, and the System Settings page to change it. */
  macAccess: {
    get: () => ipcRenderer.invoke('mac-access:get') as Promise<{ accessibility: boolean; keyHookFailed: boolean; globeKey: 'nothing' | 'other' } | null>,
    open: (pane: 'accessibility' | 'keyboard' | 'microphone') => ipcRenderer.invoke('mac-access:open', pane),
    restart: () => ipcRenderer.invoke('mac-access:restart'),
  },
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
  /** Fn on a Mac, which only Yap Yap's own hook sees, while the shortcut editor records keys. */
  onFullScreen: (cb: (fullScreen: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, fullScreen: boolean) => cb(fullScreen === true);
    ipcRenderer.on('window:full-screen', handler);
    return () => ipcRenderer.removeListener('window:full-screen', handler);
  },
  onShortcutFnKey: (cb: (down: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, down: boolean) => cb(down === true);
    ipcRenderer.on('shortcut:fn-key', handler);
    return () => ipcRenderer.removeListener('shortcut:fn-key', handler);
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
  }) => ipcRenderer.invoke('api:request', req),
  cancelApiRequest: (requestId: string) => ipcRenderer.send('api:request-cancel', requestId),
  /** Sends a request whose reply arrives in pieces, passing each piece to `onChunk` as it comes. */
  apiStream: (
    req: { url: string; method: string; headers: Record<string, string>; bodyText?: string },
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
