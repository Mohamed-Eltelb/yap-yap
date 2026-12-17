import path from 'node:path';
import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type IpcMainInvokeEvent, type Rectangle } from 'electron';
import { cursorOverHud, type HudHitRect } from './hudBounds';
import type { HighlightBox, HighlightLayout } from './desktopAssistantHighlightGeometry';

export function createDesktopAssistantMarkup(isDev: boolean, onActiveChange: () => void, cancelSession: () => void) {
  let window: BrowserWindow | undefined;
  let mode: 'draw' | 'highlight' | undefined;
  let timer: NodeJS.Timeout | undefined;
  let polling: NodeJS.Timeout | undefined;
  let toolbar: HudHitRect | undefined;
  let currentTarget: (() => boolean) | undefined;
  let pendingHighlight: ((shown: boolean) => void) | undefined;
  let layout: HighlightLayout | undefined;
  let hold = false;
  let ignored = false;

  function close() {
    const old = window;
    if (!old) return;
    window = undefined;
    mode = undefined;
    currentTarget = undefined;
    layout = undefined;
    pendingHighlight?.(false);
    pendingHighlight = undefined;
    toolbar = undefined;
    clearTimeout(timer);
    clearInterval(polling);
    polling = undefined;
    if (!old.isDestroyed()) old.destroy();
    onActiveChange();
  }

  function syncMouse() {
    if (!window || mode !== 'draw') return;
    const outside = Boolean(toolbar && !cursorOverHud(screen.getCursorScreenPoint(), window.getContentBounds(), [toolbar], 0));
    if (outside !== ignored) {
      ignored = outside;
      window.setIgnoreMouseEvents(outside, { forward: true });
    }
  }

  function show(next: 'draw' | 'highlight', bounds: Rectangle, stillCurrent?: () => boolean, onPresented?: (shown: boolean) => void) {
    close();
    const mark = new BrowserWindow({
      ...bounds, show: false, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
      resizable: false, focusable: next === 'draw', movable: false, title: 'Yap Yap Screen Markup',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false,
        additionalArguments: ['--yapyap-assistant-markup'],
        backgroundThrottling: next !== 'highlight',
      },
    });
    window = mark;
    mode = next;
    currentTarget = stillCurrent;
    pendingHighlight = onPresented;
    ignored = next === 'highlight';
    mark.setIgnoreMouseEvents(ignored);
    mark.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mark.webContents.on('will-frame-navigate', event => event.preventDefault());
    mark.webContents.on('render-process-gone', () => { if (window === mark) close(); });
    mark.on('closed', () => { if (window === mark) close(); });
    // Windows may refuse or move bounds (fractions fall back to a centred 600px window). The layout is
    // anchored top-left, so the origin must hold exactly; scaled displays can pad the size by a few pixels.
    const actual = mark.getBounds();
    const grow = (got: number, wanted: number) => got - wanted >= -1 && got - wanted <= 16;
    if (next === 'highlight' && (Math.abs(actual.x - bounds.x) > 1 || Math.abs(actual.y - bounds.y) > 1
      || !grow(actual.width, bounds.width) || !grow(actual.height, bounds.height))) {
      close();
      return;
    }
    timer = setTimeout(close, 8_000);
    const load = isDev ? mark.loadURL('http://localhost:5173/#/assistant-markup')
      : mark.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/assistant-markup' });
    void load.catch(() => { if (window === mark) close(); });
    onActiveChange();
  }

  function install() {
    const own = (event: IpcMainEvent | IpcMainInvokeEvent) => window
      && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame;
    ipcMain.handle('assistant-markup:ready', event => {
      if (!own(event) || !window || !mode) return null;
      if (!window.isVisible()) {
        if (currentTarget && !currentTarget()) { close(); return null; }
        if (mode === 'draw') {
          clearTimeout(timer);
          window.show();
        } else {
          window.showInactive();
          if (!window.isVisible()) { close(); return null; }
          // Keep the startup deadline until the renderer presents a live ring.
          polling = setInterval(() => { if (!currentTarget?.()) close(); }, 125);
        }
      }
      return mode;
    });
    ipcMain.handle('assistant-markup:layout', event => own(event) && mode === 'highlight' ? layout ?? null : null);
    ipcMain.on('assistant-markup:highlight-presented', event => {
      if (!own(event) || !window || mode !== 'highlight' || !pendingHighlight) return;
      if (!window.isVisible() || !currentTarget?.()) { close(); return; }
      const resolve = pendingHighlight;
      pendingHighlight = undefined;
      clearTimeout(timer);
      // A held highlight stays while an approval card is open; its owner closes it, with a cap in case it can't.
      timer = setTimeout(close, hold ? 30_000 : 6_000);
      resolve(true);
    });
    ipcMain.on('assistant-markup:close', event => { if (own(event)) close(); });
    ipcMain.on('assistant-markup:cancel-session', event => { if (own(event) && mode === 'draw') cancelSession(); });
    ipcMain.on('assistant-markup:pin', (event, rect: HudHitRect | null) => {
      if (!own(event) || mode !== 'draw') return;
      if (rect && ![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)) return;
      toolbar = rect ?? undefined;
      clearInterval(polling);
      polling = toolbar ? setInterval(syncMouse, 30) : undefined;
      syncMouse();
    });
    screen.on('display-removed', close);
    screen.on('display-metrics-changed', close);
  }

  return {
    install, close, isDrawing: () => mode === 'draw',
    draw: () => show('draw', screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea),
    highlight: (target: { window: HighlightBox; layout: HighlightLayout }, stillCurrent: () => boolean, keep = false) => new Promise<boolean>(resolve => {
      if (!stillCurrent()) { resolve(false); return; }
      try {
        show('highlight', target.window, stillCurrent, resolve);
        if (window && mode === 'highlight') { layout = target.layout; hold = keep; }
      } catch {
        close();
        resolve(false);
      }
    }),
  };
}
