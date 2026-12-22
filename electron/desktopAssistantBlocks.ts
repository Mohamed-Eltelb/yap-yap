// The one window that holds the assistant's blocks of text and frames. It covers the work area, never takes the focus,
// and lets the mouse through everywhere but on a block, an X and a frame that can be chosen.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type IpcMainInvokeEvent, type Rectangle } from 'electron';
import { cursorOverHud, type HudHitRect } from './hudBounds';
import type { ScreenScene } from './desktopAssistantBlocksLayout';

/** Rectangles are screen DIP. */
export type ScreenContent = {
  blocks: { title?: string; code?: string; text: string; near?: Rectangle; onDismiss?(): void }[];
  marks: { box: Rectangle; pick?: { name: string; choose(): void } }[];
  avoid: Rectangle[];
  /** Whether what the frames are around is still there. `away`: another window is in front, so they only hide. */
  marked?(): 'here' | 'away' | 'gone';
  /** Everything goes by itself after this long. */
  forMs?: number;
};

const PRESENT_MS = 8_000;
const MOUSE_MS = 30;
const MARKED_MS = 120;
const FRAME_PAD = 6;
const MAX_REGIONS = 40;

export function createDesktopAssistantBlocks(isDev: boolean) {
  let window: BrowserWindow | undefined;
  let content: ScreenContent | undefined;
  let scene: ScreenScene | undefined;
  let turn = 0;
  let ready = false;
  let hidden = false;
  let checkedAt = 0;
  let regions: HudHitRect[] = [];
  let ignored = true;
  let polling: NodeJS.Timeout | undefined;
  let timer: NodeJS.Timeout | undefined;
  let pending: ((shown: boolean) => void) | undefined;
  /** By id, what an X or a click on a frame does. */
  const acts = new Map<string, () => void>();

  function settle(shown: boolean) {
    const done = pending;
    pending = undefined;
    done?.(shown);
  }

  /**
   * Takes everything off the screen. The window stays open, empty and letting the mouse through: a window without focus
   * that was clicked once gets no more presses after it is hidden and shown again.
   */
  function clear() {
    if (!content) return;
    content = undefined;
    scene = undefined;
    regions = [];
    acts.clear();
    clearTimeout(timer);
    clearInterval(polling);
    polling = undefined;
    if (window && !window.isDestroyed()) {
      setIgnored(true);
      if (ready) window.webContents.send('assistant-blocks:scene', null);
    }
    settle(false);
  }

  function close() {
    clear();
    const old = window;
    window = undefined;
    ready = false;
    if (old && !old.isDestroyed()) old.destroy();
  }

  function setIgnored(next: boolean) {
    if (!window || window.isDestroyed() || next === ignored) return;
    ignored = next;
    // Forwarded moves let the page show an X on a frame that itself lets clicks through.
    window.setIgnoreMouseEvents(next, { forward: true });
  }

  /** The scene as the page should draw it now. */
  const visible = (): ScreenScene | null => (scene ? { ...scene, marks: hidden ? [] : scene.marks } : null);
  function draw() {
    if (window && !window.isDestroyed() && ready && scene) window.webContents.send('assistant-blocks:scene', visible());
  }

  /** While the assistant's own mouse is at work, the blocks catch nothing. */
  let through = false;
  function letThrough(on: boolean) {
    through = on;
    if (on) setIgnored(true);
  }

  function poll() {
    if (!window || window.isDestroyed() || !scene) return;
    setIgnored(through || !cursorOverHud(screen.getCursorScreenPoint(), window.getContentBounds(), regions, 0));
    if (!content?.marked || !scene.marks.length || Date.now() - checkedAt < MARKED_MS) return;
    checkedAt = Date.now();
    const marked = content.marked();
    if (marked === 'gone') {
      scene.marks = [];
      if (scene.blocks.length) draw(); else clear();
    } else if (hidden !== (marked === 'away')) {
      hidden = marked === 'away';
      draw();
    }
  }

  function remove(id: string) {
    if (!scene) return;
    scene.blocks = scene.blocks.filter(block => block.id !== id);
    scene.marks = scene.marks.filter(mark => mark.id !== id);
    if (!scene.blocks.length && !scene.marks.length) clear();
    else draw();
  }

  function open(area: Rectangle): boolean {
    if (window && !window.isDestroyed()) {
      const now = window.getBounds();
      if (Math.abs(now.x - area.x) <= 1 && Math.abs(now.y - area.y) <= 1 && Math.abs(now.width - area.width) <= 16 && Math.abs(now.height - area.height) <= 16) return true;
      close();
    }
    const next = new BrowserWindow({
      ...area, show: false, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false,
      focusable: false, movable: false, title: 'Yap Yap On Screen',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false,
        additionalArguments: ['--yapyap-assistant-blocks'], backgroundThrottling: false,
      },
    });
    window = next;
    ignored = true;
    next.setIgnoreMouseEvents(true, { forward: true });
    next.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    next.webContents.on('will-frame-navigate', event => event.preventDefault());
    const lost = () => { if (window === next) close(); };
    next.webContents.on('render-process-gone', lost);
    next.on('closed', lost);
    // Frames are placed from the window's corner, so a window that Windows put elsewhere would point at the wrong control.
    const actual = next.getBounds();
    if (Math.abs(actual.x - area.x) > 1 || Math.abs(actual.y - area.y) > 1) return false;
    const load = isDev ? next.loadURL('http://localhost:5173/#/assistant-blocks')
      : next.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/assistant-blocks' });
    void load.catch(lost);
    return true;
  }

  /** Replaces what is on the screen. Resolves true once it can be seen, and false when it can't be. */
  function show(next: ScreenContent): Promise<boolean> {
    clear();
    const about = next.marks[0]?.box ?? next.blocks.find(block => block.near)?.near ?? next.avoid[0];
    if (!about || (next.marks.length && next.marked?.() !== 'here' && next.marked)) return Promise.resolve(false);
    const area = screen.getDisplayMatching(about).workArea;
    const local = (box: Rectangle, pad = 0): HudHitRect => ({
      left: Math.max(0, Math.floor(box.x - area.x - pad)), top: Math.max(0, Math.floor(box.y - area.y - pad)),
      right: Math.min(area.width, Math.ceil(box.x + box.width - area.x + pad)), bottom: Math.min(area.height, Math.ceil(box.y + box.height - area.y + pad)),
    });
    try {
      if (!open(area)) { close(); return Promise.resolve(false); }
    } catch {
      close();
      return Promise.resolve(false);
    }
    content = next;
    hidden = false;
    scene = {
      turn: ++turn,
      blocks: next.blocks.map(({ title, code, text, near, onDismiss }) => {
        const id = randomUUID();
        if (onDismiss) acts.set(id, onDismiss);
        return { id, text, ...(title ? { title } : {}), ...(code ? { code } : {}), ...(near ? { near: local(near, FRAME_PAD) } : {}) };
      }),
      marks: next.marks.map(({ box, pick }) => {
        const id = randomUUID();
        if (pick) acts.set(id, pick.choose);
        return { id, box: local(box, FRAME_PAD), ...(pick ? { pick: pick.name } : {}) };
      }).filter(({ box }) => box.right > box.left && box.bottom > box.top),
      avoid: next.avoid.map(box => local(box)),
    };
    if (!scene.blocks.length && !scene.marks.length) { clear(); return Promise.resolve(false); }
    return new Promise(resolve => {
      pending = resolve;
      timer = setTimeout(() => { if (content === next) close(); }, PRESENT_MS);
      polling = setInterval(poll, MOUSE_MS);
      if (ready) {
        window!.showInactive();
        // Something else may have come to lie over it meanwhile.
        window!.moveTop();
        draw();
      }
    });
  }

  function install() {
    const own = (event: IpcMainEvent | IpcMainInvokeEvent) => Boolean(window && !window.isDestroyed()
      && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame);
    ipcMain.handle('assistant-blocks:ready', event => {
      if (!own(event)) return null;
      ready = true;
      // A page only paints while its window is shown.
      if (scene) window!.showInactive();
      return visible();
    });
    ipcMain.on('assistant-blocks:presented', (event, shown: unknown) => {
      if (!own(event) || !scene || shown !== scene.turn || !pending) return;
      if (!window!.isVisible() || (scene.marks.length && content?.marked && content.marked() !== 'here')) { clear(); return; }
      clearTimeout(timer);
      if (content?.forMs) timer = setTimeout(clear, content.forMs);
      settle(true);
    });
    ipcMain.on('assistant-blocks:hit-regions', (event, value: unknown) => {
      if (!own(event) || !Array.isArray(value)) return;
      regions = value.slice(0, MAX_REGIONS).filter((rect): rect is HudHitRect => rect && typeof rect === 'object'
        && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite));
    });
    ipcMain.on('assistant-blocks:dismiss', (event, id: unknown) => {
      if (!own(event) || typeof id !== 'string') return;
      const block = scene?.blocks.some(candidate => candidate.id === id);
      const act = acts.get(id);
      remove(id);
      if (block) act?.();
    });
    ipcMain.on('assistant-blocks:pick', (event, id: unknown) => {
      if (!own(event) || typeof id !== 'string' || hidden || !scene?.marks.some(mark => mark.id === id && mark.pick)) return;
      acts.get(id)?.();
    });
    screen.on('display-removed', close);
    screen.on('display-metrics-changed', close);
  }

  return { install, show, clear, close, letThrough, visible: () => scene !== undefined };
}
