import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { BrowserWindow, desktopCapturer, ipcMain, screen, type Display, type IpcMainInvokeEvent, type Rectangle } from 'electron';
import { assistantRegionPixelCrop } from './desktopAssistantRegionGeometry';
import { ASSISTANT_REGION_MAX_DATA_URL, ASSISTANT_REGION_MAX_QUESTION, type AssistantRegionPreview } from './desktopAssistantProtocol';

const MAX_SIDE = 1920;
const REGION_TIMEOUT = 90_000;
const settleCompositor = () => new Promise<void>(resolve => setTimeout(resolve, 100));

type Callbacks = {
  dismiss(message?: string): void;
  send(question: string, exactCrop: string): void;
  cancelSession(): void;
};
type Run = {
  window: BrowserWindow;
  display: Display;
  destination: string;
  callbacks: Callbacks;
  timer: NodeJS.Timeout;
  phase: 'select' | 'capturing' | 'preview';
  preview?: AssistantRegionPreview;
};

const equalBounds = (a: Rectangle, b: Rectangle) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function createDesktopAssistantRegion(isDev: boolean) {
  let current: Run | undefined;

  function release(run = current) {
    if (!run || run !== current) return false;
    current = undefined;
    run.preview = undefined;
    clearTimeout(run.timer);
    if (!run.window.isDestroyed()) run.window.destroy();
    return true;
  }

  function dismiss(run: Run, message?: string) {
    if (release(run)) run.callbacks.dismiss(message);
  }

  function show(destination: string, callbacks: Callbacks) {
    release();
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const regionWindow = new BrowserWindow({
      ...display.bounds,
      frame: false, show: false, transparent: true, backgroundColor: '#00000000',
      alwaysOnTop: true, skipTaskbar: true, movable: false, resizable: false, maximizable: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, additionalArguments: ['--yapyap-assistant-region'],
      },
    });
    const run: Run = {
      window: regionWindow, display, destination, callbacks, phase: 'select',
      timer: setTimeout(() => dismiss(run, 'Screen selection expired. Nothing was sent.'), REGION_TIMEOUT),
    };
    current = run;
    regionWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    regionWindow.webContents.on('will-frame-navigate', event => event.preventDefault());
    const gone = () => dismiss(run, 'Could not open screen selection. Nothing was sent.');
    regionWindow.webContents.on('render-process-gone', gone);
    regionWindow.on('closed', gone);
    const load = isDev ? regionWindow.loadURL('http://localhost:5173/#/assistant-region')
      : regionWindow.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/assistant-region' });
    void load.catch(gone);
  }

  const own = (event: IpcMainInvokeEvent) => current && !current.window.isDestroyed()
    && event.sender === current.window.webContents && event.senderFrame === event.sender.mainFrame
    ? current : undefined;

  async function capture(run: Run, selection: unknown): Promise<AssistantRegionPreview | null> {
    if (run.phase !== 'select' || !run.window.isVisible()) return null;
    const view = run.window.getContentBounds();
    if (!equalBounds(view, run.display.bounds) || !assistantRegionPixelCrop(selection, view, view)) return null;
    run.phase = 'capturing';
    run.window.hide();
    try {
      // The selection overlay must not become part of the pixels to be approved.
      await settleCompositor();
      const displayIsCurrent = () => screen.getAllDisplays().some(display => display.id === run.display.id
        && display.scaleFactor === run.display.scaleFactor && equalBounds(display.bounds, run.display.bounds));
      if (current !== run || run.window.isDestroyed() || run.window.isVisible() || !displayIsCurrent()) return null;
      const scale = Math.min(run.display.scaleFactor, MAX_SIDE / Math.max(view.width, view.height));
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: Math.round(view.width * scale), height: Math.round(view.height * scale) },
        fetchWindowIcons: false,
      });
      if (current !== run || run.window.isDestroyed() || !displayIsCurrent()) return null;
      const exact = sources.filter(source => source.display_id === String(run.display.id));
      if (exact.length !== 1 || exact[0].thumbnail.isEmpty()) return null;
      const bitmap = exact[0].thumbnail;
      const rect = assistantRegionPixelCrop(selection, view, bitmap.getSize());
      if (!rect) return null;
      const crop = bitmap.crop(rect);
      if (crop.isEmpty()) return null;
      const { width, height } = crop.getSize();
      const dataUrl = 'data:image/png;base64,' + crop.toPNG().toString('base64');
      if (dataUrl.length > ASSISTANT_REGION_MAX_DATA_URL) return null;
      const preview = { token: randomUUID(), dataUrl, width, height };
      run.preview = preview;
      run.phase = 'preview';
      return preview;
    } catch {
      return null;
    } finally {
      if (current === run && !run.window.isDestroyed()) {
        if (run.phase === 'capturing') run.phase = 'select';
        run.window.show();
      }
    }
  }

  function install() {
    ipcMain.handle('assistant-region:ready', event => {
      const run = own(event);
      if (!run || run.phase !== 'select') return null;
      if (!run.window.isVisible()) run.window.show();
      return { destination: run.destination };
    });
    ipcMain.handle('assistant-region:capture', (event, selection: unknown) => {
      const run = own(event);
      return run ? capture(run, selection) : null;
    });
    ipcMain.handle('assistant-region:send', (event, token: unknown, value: unknown) => {
      const run = own(event);
      if (!run || run.phase !== 'preview' || !run.window.isVisible() || !run.preview || token !== run.preview.token
        || typeof value !== 'string' || value.length > ASSISTANT_REGION_MAX_QUESTION) return false;
      const question = value.trim();
      if (!question || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(question)) return false;
      const crop = run.preview.dataUrl;
      if (!release(run)) return false;
      run.callbacks.send(question, crop);
      return true;
    });
    ipcMain.handle('assistant-region:cancel', (event, session: boolean) => {
      const run = own(event);
      if (!run) return;
      if (session === true) {
        if (release(run)) run.callbacks.cancelSession();
      } else dismiss(run);
    });
    const clear = () => { if (current) dismiss(current, 'Display changed. Nothing was sent.'); };
    screen.on('display-removed', clear);
    screen.on('display-metrics-changed', clear);
  }

  return { install, show, close: release };
}
