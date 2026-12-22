// The one window that holds the assistant's blocks of text and frames. It covers the work area, never takes the focus,
// and lets the mouse through everywhere but on a block, an X and a frame that can be chosen.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BrowserWindow, clipboard, ipcMain, screen, type Display, type IpcMainEvent, type IpcMainInvokeEvent, type Rectangle } from 'electron';
import { cursorOverHud, type HudHitRect } from './hudBounds';
import type { ScreenBlock, ScreenMark, ScreenScene } from './desktopAssistantBlocksLayout';
import type { Calm } from './desktopAssistantCalm';

/** Rectangles are screen DIP. */
export type ScreenContent = {
  /** `id`: the same one again changes the text of a block that is on the screen, as while an answer is being written. */
  blocks: { id?: string; title?: string; code?: string; text: string; markdown?: true; near?: Rectangle; onDismiss?(): void }[];
  marks: { box: Rectangle; pick?: { name: string; choose(): void }; loop?: true }[];
  avoid: Rectangle[];
  /** The window that the blocks belong to. */
  within?: Rectangle;
  /** Whether what the frames are around is still there. `away`: another window is in front, so they only hide. */
  marked?(): 'here' | 'away' | 'gone';
  /** Everything goes by itself after this long. */
  forMs?: number;
};

/** What belongs together, and comes and goes without the rest. */
type Layer = { name: string; content: ScreenContent; blocks: ScreenBlock[]; marks: ScreenMark[]; avoid: HudHitRect[]; hidden: boolean; checkedAt: number;
  /** The scene that shows it first. */
  turn: number; timer?: NodeJS.Timeout; settle?(shown: boolean): void };

const PRESENT_MS = 8_000;
const MOUSE_MS = 30;
const MARKED_MS = 120;
const FRAME_PAD = 6;
const MAX_REGIONS = 60;
/** The words must not wait long for a look at what is behind them. */
const CALM_MS = 500;
/** How far around something its background decides on the color of the words beside it. */
const AROUND = 160;

export function createDesktopAssistantBlocks(isDev: boolean, look: (display: Display) => Promise<Calm | undefined> = async () => undefined) {
  let window: BrowserWindow | undefined;
  const layers = new Map<string, Layer>();
  let calm: Pick<ScreenScene, 'busy'> = {};
  let looking: Promise<Calm | undefined> | undefined;
  let turn = 0;
  let ready = false;
  let regions: HudHitRect[] = [];
  let ignored = true;
  let polling: NodeJS.Timeout | undefined;
  /** By id, what an X or a click on a frame does. */
  const acts = new Map<string, () => void>();
  /** Blocks the user took away while they were still being written. */
  const dismissed = new Set<string>();

  function drop(layer: Layer) {
    if (layers.get(layer.name) === layer) layers.delete(layer.name);
    clearTimeout(layer.timer);
    for (const { id } of [...layer.blocks, ...layer.marks]) acts.delete(id);
    const { settle } = layer;
    layer.settle = undefined;
    settle?.(false);
  }

  /**
   * Takes one layer off the screen, or everything. The window stays open, empty and letting the mouse through: a window
   * without focus that was clicked once gets no more presses after it is hidden and shown again.
   */
  function clear(name?: string) {
    const gone = [...layers.values()].filter(layer => name === undefined || layer.name === name);
    if (!gone.length) return;
    gone.forEach(drop);
    if (layers.size) { draw(); return; }
    regions = [];
    calm = {};
    clearInterval(polling);
    polling = undefined;
    if (window && !window.isDestroyed()) {
      setIgnored(true);
      if (ready) window.webContents.send('assistant-blocks:scene', null);
    }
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
  const scene = (): ScreenScene | null => {
    const shown = [...layers.values()].filter(layer => layer.turn > 0);
    return shown.length ? {
      turn, ...calm, blocks: shown.flatMap(({ blocks }) => blocks), marks: shown.flatMap(({ marks, hidden }) => (hidden ? [] : marks)),
      avoid: shown.at(-1)!.avoid,
    } : null;
  };
  function draw() {
    const now = scene();
    if (window && !window.isDestroyed() && ready && now) window.webContents.send('assistant-blocks:scene', now);
  }

  /** While the assistant's own mouse is at work, the blocks catch nothing. */
  let through = false;
  function letThrough(on: boolean) {
    through = on;
    if (on) setIgnored(true);
  }

  function poll() {
    if (!window || window.isDestroyed() || !layers.size) return;
    setIgnored(through || !cursorOverHud(screen.getCursorScreenPoint(), window.getContentBounds(), regions, 0));
    for (const layer of [...layers.values()]) {
      if (!layer.content.marked || !layer.marks.length || Date.now() - layer.checkedAt < MARKED_MS) continue;
      layer.checkedAt = Date.now();
      const marked = layer.content.marked();
      if (marked === 'gone') {
        layer.marks = [];
        if (layer.blocks.length) draw(); else clear(layer.name);
      } else if (layer.hidden !== (marked === 'away')) {
        layer.hidden = marked === 'away';
        draw();
      }
    }
  }

  function remove(id: string) {
    const layer = [...layers.values()].find(({ blocks, marks }) => [...blocks, ...marks].some(item => item.id === id));
    if (!layer) return;
    layer.blocks = layer.blocks.filter(block => block.id !== id);
    layer.marks = layer.marks.filter(mark => mark.id !== id);
    if (!layer.blocks.length && !layer.marks.length) clear(layer.name);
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

  /** Replaces what this layer has on the screen. Resolves true once it can be seen, and false when it can't be. */
  function show(next: ScreenContent, name = 'task'): Promise<boolean> {
    const before = layers.get(name);
    const blocks = next.blocks.filter(({ id }) => !id || !dismissed.has(id));
    // The user took it away, and it stays away.
    if (next.blocks.length && !blocks.length && !next.marks.length) return Promise.resolve(true);
    const about = next.marks[0]?.box ?? next.blocks.find(block => block.near)?.near ?? next.within ?? next.avoid[0];
    if (!about || (next.marks.length && next.marked && next.marked() !== 'here')) { clear(name); return Promise.resolve(false); }
    // Words that point at nothing go where others are already, so that those are not lost with the window.
    const others = [...layers.keys()].some(other => other !== name);
    const display = screen.getDisplayMatching(others && !next.marks.length && window && !window.isDestroyed() ? window.getBounds() : about);
    const area = display.workArea;
    try {
      if (!open(area)) { close(); return Promise.resolve(false); }
    } catch {
      close();
      return Promise.resolve(false);
    }
    const local = (box: Rectangle, pad = 0): HudHitRect => ({
      left: Math.max(0, Math.floor(box.x - area.x - pad)), top: Math.max(0, Math.floor(box.y - area.y - pad)),
      right: Math.min(area.width, Math.ceil(box.x + box.width - area.x + pad)), bottom: Math.min(area.height, Math.ceil(box.y + box.height - area.y + pad)),
    });
    // The same text goes on, so it stays in its place while the new one takes over.
    const goesOn = Boolean(before && before.turn > 0 && blocks.some(({ id }) => id && before.blocks.some(block => block.id === id)));
    if (before) drop(before);
    const layer: Layer = {
      name, content: next, hidden: false, checkedAt: 0, turn: 0,
      blocks: blocks.map(({ id = randomUUID(), title, code, text, markdown, near, onDismiss }) => {
        if (onDismiss) acts.set(id, onDismiss);
        return { id, text, ...(before?.blocks.find(block => block.id === id)?.light ? { light: true as const } : {}), ...(title ? { title } : {}), ...(code ? { code } : {}), ...(markdown ? { markdown } : {}),
          ...(near ? { near: local(near, FRAME_PAD) } : {}), ...(next.within ? { within: local(next.within) } : {}) };
      }),
      marks: next.marks.map(({ box, pick, loop }) => {
        const id = randomUUID();
        if (pick) acts.set(id, pick.choose);
        return { id, box: local(box, FRAME_PAD), ...(pick ? { pick: pick.name } : {}), ...(loop ? { loop } : {}) };
      }).filter(({ box }) => box.right > box.left && box.bottom > box.top),
      avoid: next.avoid.map(box => local(box)),
    };
    if (!layer.blocks.length && !layer.marks.length) { if (!layers.size) { layers.set(name, layer); clear(); } else draw(); return Promise.resolve(false); }
    layers.set(name, layer);
    polling ??= setInterval(poll, MOUSE_MS);
    return new Promise(resolve => {
      layer.settle = resolve;
      layer.timer = setTimeout(() => { if (layers.get(name) === layer) close(); }, PRESENT_MS);
      const put = () => {
        if (layers.get(name) !== layer) return;
        layer.turn = ++turn;
        if (!ready || !window || window.isDestroyed()) return;
        window.showInactive();
        // Something else may have come to lie over it meanwhile.
        window.moveTop();
        draw();
      };
      if (goesOn || !layer.blocks.length) { put(); return; }
      // An answer that is still being written comes many times during one look.
      looking ??= Promise.race([look(display).catch(() => undefined), new Promise<undefined>(done => { setTimeout(() => done(undefined), CALM_MS); })]).finally(() => { looking = undefined; });
      void looking.then(seen => {
        if (seen) {
          const [dx, dy] = [area.x - display.bounds.x, area.y - display.bounds.y];
          const light = ({ near, within }: ScreenBlock) => {
            const place = near ? { left: near.left - AROUND, top: near.top - AROUND, right: near.right + AROUND, bottom: near.bottom + AROUND } : within ?? { left: 0, top: 0, right: area.width, bottom: area.height };
            const [left, top, right, bottom] = near && within
              ? [Math.max(place.left, within.left), Math.max(place.top, within.top), Math.min(place.right, within.right), Math.min(place.bottom, within.bottom)]
              : [place.left, place.top, place.right, place.bottom];
            return !seen.dark({ x: left + dx, y: top + dy, width: right - left, height: bottom - top });
          };
          layer.blocks = layer.blocks.map(({ light: _old, ...block }) => (light(block) ? { ...block, light: true } : block));
        }
        if (seen) calm = { busy: seen.busy.map(box => local({ ...box, x: box.x + display.bounds.x, y: box.y + display.bounds.y })).filter(box => box.right > box.left && box.bottom > box.top) };
        put();
      });
    });
  }

  function install() {
    const own = (event: IpcMainEvent | IpcMainInvokeEvent) => Boolean(window && !window.isDestroyed()
      && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame);
    ipcMain.handle('assistant-blocks:ready', event => {
      if (!own(event)) return null;
      ready = true;
      // A page only paints while its window is shown.
      const now = scene();
      if (now) window!.showInactive();
      return now;
    });
    ipcMain.on('assistant-blocks:presented', (event, shown: unknown) => {
      if (!own(event) || typeof shown !== 'number') return;
      for (const layer of [...layers.values()]) {
        const { settle, content, name } = layer;
        if (!settle || !layer.turn || layer.turn > shown) continue;
        if (!window!.isVisible() || (layer.marks.length && content.marked && content.marked() !== 'here')) { clear(name); continue; }
        clearTimeout(layer.timer);
        if (content.forMs) layer.timer = setTimeout(() => { if (layers.get(name) === layer) clear(name); }, content.forMs);
        layer.settle = undefined;
        settle(true);
      }
    });
    ipcMain.on('assistant-blocks:hit-regions', (event, value: unknown) => {
      if (!own(event) || !Array.isArray(value)) return;
      regions = value.slice(0, MAX_REGIONS).filter((rect): rect is HudHitRect => rect && typeof rect === 'object'
        && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite));
    });
    ipcMain.on('assistant-blocks:dismiss', (event, id: unknown) => {
      if (!own(event) || typeof id !== 'string') return;
      const block = [...layers.values()].some(({ blocks }) => blocks.some(candidate => candidate.id === id));
      const act = acts.get(id);
      if (block) { if (dismissed.size > 50) dismissed.clear(); dismissed.add(id); }
      remove(id);
      if (block) act?.();
    });
    ipcMain.on('assistant-blocks:pick', (event, id: unknown) => {
      if (!own(event) || typeof id !== 'string' || ![...layers.values()].some(({ hidden, marks }) => !hidden && marks.some(mark => mark.id === id && mark.pick))) return;
      acts.get(id)?.();
    });
    ipcMain.handle('assistant-blocks:copy', async (event, id: unknown) => {
      const block = own(event) ? [...layers.values()].flatMap(({ blocks }) => blocks).find(candidate => candidate.id === id) : undefined;
      if (!block) return false;
      try { await clipboard.writeText(block.code ?? block.text); return true; } catch { return false; }
    });
    screen.on('display-removed', close);
    screen.on('display-metrics-changed', close);
  }

  return { install, show, clear, close, letThrough, visible: () => layers.size > 0,
    several: () => [...layers.values()].reduce((sum, { blocks, marks }) => sum + blocks.length + marks.length, 0) > 1,
    /** The layers that are on the screen, oldest first. */
    shown: () => [...layers.keys()] };
}
