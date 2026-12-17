import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, powerMonitor, screen, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { desktopAssistantTargetLabel, executeApprovedDesktopAssistantCommand, type DesktopAssistantCommand } from './desktopAssistantCommand';
import { activateRegisteredDesktopAssistantApp } from './desktopAssistantPackagedApp';
import { readRegisteredDesktopAssistantApps } from './desktopAssistantWindowsInventory';
import { appLabelKey, rankDesktopAssistantApp, sortedDesktopAssistantAppLabels, type DesktopAssistantAppQuery } from './desktopAssistantAppQuery';
import { desktopAssistantApproval, DESKTOP_ASSISTANT_APPROVAL_MS } from './desktopAssistantApproval';
import { createDesktopAssistantSessionClock, type AssistantSessionEnd } from './desktopAssistantSessionClock';
import { describeDesktopAssistantDiagnostic, runDesktopAssistantDiagnostic, type DesktopAssistantDiagnostic } from './desktopAssistantDiagnostic';
import { desktopAssistantSettingsPage, isDesktopAssistantDiagnostic, isDesktopAssistantSettings } from './desktopAssistantActions';
import { createDesktopAssistantAppCatalog, parseDesktopAssistantAppName, type DesktopAssistantAppResult } from './desktopAssistantAppCatalog';
import { desktopAssistantRequest } from './desktopAssistantRequest';
import { clearDesktopAssistantGlass, setDesktopAssistantGlass } from './desktopAssistantGlass';
import { isDesktopAssistantShortcut, type AssistantOwnerEvent, type AssistantOwnerUpdate, type AssistantPanelState, type DesktopAssistantShortcut } from './desktopAssistantProtocol';
import { cursorOverHud, hudWindowShape, type HudHitRect } from './hudBounds';

const errors = {
  busy: 'Finish the current dictation or microphone test, then try again.',
  permission: 'Allow microphone access for Yap Yap in Windows Settings, then try again.',
  provider: 'Set up a speech provider in Yap Yap’s Providers settings.',
  failed: 'Could not finish that request. Check the microphone or speech provider and try again.',
} as const;

const isOwnFrame = (event: IpcMainEvent | IpcMainInvokeEvent, win: BrowserWindow | null) =>
  Boolean(win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame);

type ResolvedApp = { label: string; launch(): DesktopAssistantAppResult | Promise<DesktopAssistantAppResult> };
type ReviewedAction = { diagnostic: DesktopAssistantDiagnostic } | { app: ResolvedApp };

export function createDesktopAssistant(deps: {
  owner(): BrowserWindow | null;
  canStart(): boolean;
  isDev: boolean;
  onActiveChange(): void;
}) {
  let overlay: BrowserWindow | null = null;
  let readyOwner: BrowserWindow['webContents'] | undefined;
  let state: AssistantPanelState | null = null;
  let shortcut: DesktopAssistantShortcut = 'off';
  let registeredShortcut: string | undefined;
  let working: 'opening' | 'answering' | 'inventory' | 'diagnostic' | undefined;
  let session: string | undefined;
  let appPages: { labels: string[]; index: number } | undefined;
  const approval = desktopAssistantApproval<ReviewedAction>();
  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let commandAbort: AbortController | undefined;
  let rearming = false;
  let lastResult: string | undefined;
  let hitRegions: HudHitRect[] = [];
  let mouseTimer: NodeJS.Timeout | undefined;
  let ignoreMouse = true;
  let glassBounds: HudHitRect | undefined;
  let glassUnavailable = false;
  const sessionClock = createDesktopAssistantSessionClock(endSession);

  function sendToOwner(event: AssistantOwnerEvent) {
    const owner = deps.owner();
    if (owner && !owner.isDestroyed() && owner.webContents === readyOwner && !readyOwner.isDestroyed()) {
      readyOwner.send('desktop-assistant:owner-event', event);
    }
  }

  function timerFor(ms: number, expire = close) {
    clearTimeout(timer);
    timer = setTimeout(expire, ms);
  }

  function timeWork() {
    timerFor(45_000, () => {
      if (state?.phase !== 'thinking') return;
      commandAbort?.abort();
      commandAbort = undefined;
      nextTurn('That request took too long. Try again.');
    });
  }

  function update(next: AssistantPanelState) {
    const phaseChanged = state?.id !== next.id || state.phase !== next.phase;
    state = next;
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.send('desktop-assistant:panel-state', state);
    }
    if (!phaseChanged) return;
    if (next.phase === 'starting') timerFor(38_000);
    else if (next.phase === 'listening') clearTimeout(timer);
    else if (next.phase === 'thinking') timeWork();
    else if (next.phase === 'error' || next.phase === 'ended') timerFor(12_000);
    else if (next.phase === 'preview') timerFor(DESKTOP_ASSISTANT_APPROVAL_MS, () => {
      nextTurn('Command review expired. Ask again to run it.');
    });
  }

  function stopCapture() {
    sessionClock.stop();
    if (state && session) sendToOwner({ kind: 'cancel', id: state.id, session });
    session = undefined;
    appPages = undefined;
    approval.clear();
    commandAbort?.abort();
    commandAbort = undefined;
    started = false;
    rearming = false;
    working = undefined;
    lastResult = undefined;
    deps.onActiveChange();
  }

  function endSession(reason: AssistantSessionEnd) {
    if (!state || !session) return;
    const id = state.id;
    stopCapture();
    update({ phase: 'ended', id, message: reason === 'idle'
      ? 'Microphone off after 3 minutes without a request. Start again when you’re ready.'
      : 'Microphone off at the 15-minute session limit. Start again to continue.' });
  }

  function close() {
    if (!state && !overlay) return;
    clearTimeout(timer);
    timer = undefined;
    stopCapture();
    state = null;
    const window = overlay;
    overlay = null;
    clearInterval(mouseTimer);
    mouseTimer = undefined;
    hitRegions = [];
    glassBounds = undefined;
    glassUnavailable = false;
    clearDesktopAssistantGlass();
    if (window && !window.isDestroyed()) window.destroy();
  }

  function syncGlass() {
    if (!glassBounds || glassUnavailable || !overlay || overlay.isDestroyed() || !overlay.isVisible()) return;
    glassUnavailable = !setDesktopAssistantGlass(overlay.getNativeWindowHandle(), glassBounds);
  }

  function syncMouse() {
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return;
    const outside = !cursorOverHud(screen.getCursorScreenPoint(), overlay.getContentBounds(), hitRegions, 0);
    if (outside === ignoreMouse) return;
    ignoreMouse = outside;
    overlay.setIgnoreMouseEvents(outside, { forward: true });
  }

  function beginVisibleTurn() {
    if (started || rearming || state?.phase !== 'starting' || !overlay?.isVisible() || !session) return;
    if (!deps.canStart()) {
      stopCapture();
      update({ phase: 'error', id: state.id, message: errors.busy });
      return;
    }
    started = true;
    sendToOwner({ kind: 'start', id: state.id, session });
  }

  function nextTurn(message?: string, defer = false) {
    if (!state || !session || !overlay?.isVisible()) return;
    started = false;
    working = undefined;
    rearming = defer;
    approval.clear();
    if (message !== undefined) lastResult = message;
    const id = randomUUID();
    update({ id, phase: 'starting', message: lastResult });
    if (!defer) beginVisibleTurn();
    else sessionClock.retryAfterEmpty(() => {
      if (state?.id !== id) return;
      rearming = false;
      beginVisibleTurn();
    });
  }

  function start(): boolean {
    if (process.platform !== 'win32') return false;
    if (state) {
      const restart = state.phase === 'ended' || state.phase === 'error';
      close();
      if (!restart) return true;
    }
    const owner = deps.owner();
    if (!owner || owner.isDestroyed() || readyOwner !== owner.webContents) return false;
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(472, workArea.width);
    const height = Math.min(352, Math.max(1, workArea.height - 24));
    const window = new BrowserWindow({
      width, height, x: Math.round(workArea.x + (workArea.width - width) / 2),
      y: Math.max(workArea.y, workArea.y + workArea.height - height - 24),
      title: 'Yap Yap Desktop Assistant', show: false, frame: false, alwaysOnTop: true,
      resizable: false, focusable: true, skipTaskbar: true, minimizable: false,
      maximizable: false, fullscreenable: false, transparent: true, backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, additionalArguments: ['--yapyap-desktop-assistant-ui'] },
    });
    ignoreMouse = true;
    window.setIgnoreMouseEvents(true, { forward: true });
    overlay = window;
    session = randomUUID();
    state = { id: randomUUID(), phase: 'starting' };
    deps.onActiveChange();
    timerFor(38_000);
    sessionClock.start();
    window.webContents.on('will-frame-navigate', event => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.on('closed', () => { if (overlay === window) close(); });
    window.on('hide', () => { if (overlay === window) close(); });
    window.webContents.on('render-process-gone', () => { if (overlay === window) close(); });
    const load = deps.isDev
      ? window.loadURL('http://localhost:5173/#/desktop-assistant')
      : window.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/desktop-assistant' });
    void load.catch(() => { if (overlay === window) close(); });
    return true;
  }

  function registerShortcut(): boolean {
    registeredShortcut = undefined;
    if (process.platform !== 'win32' || shortcut === 'off') return true;
    try {
      if (!globalShortcut.register(shortcut, () => start())) return false;
      registeredShortcut = shortcut;
      return true;
    } catch {
      return false;
    }
  }

  function configure(value: unknown): boolean {
    if (!isDesktopAssistantShortcut(value)) return false;
    if (value === shortcut && registeredShortcut) return true;
    if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
    shortcut = value;
    return registerShortcut();
  }

  async function openCommand(id: string, selected: DesktopAssistantCommand) {
    if (state?.id !== id || state.phase !== 'thinking' || working || !overlay?.isVisible()) return;
    // One final supported transcript is the user's instruction. Consume this turn before any asynchronous work.
    working = 'opening';
    const targetLabel = desktopAssistantTargetLabel(selected);
    update({ phase: 'thinking', id, activity: 'opening', targetLabel });
    const current = () => state?.id === id && state.phase === 'thinking' && Boolean(overlay?.isVisible());
    const result = await executeApprovedDesktopAssistantCommand(selected, selected, {
      platform: process.platform,
      localAppData: process.env.LOCALAPPDATA,
      programFiles: process.env.ProgramFiles,
      getKnownFolder: name => app.getPath(name),
      openFolder: target => shell.openPath(target),
      canLaunch: () => current() && deps.canStart(),
    }).catch(() => ({ ok: false as const, error: 'launch-failed' as const }));
    if (!current()) return;
    if (result.ok) nextTurn('Asked Windows to open ' + targetLabel + '.');
    else nextTurn(result.error === 'not-found'
      ? `${desktopAssistantTargetLabel(selected)} was not found in a supported location.`
      : 'Windows could not open that target.');
  }

  function classicAppCatalog() {
    return createDesktopAssistantAppCatalog({
      platform: process.platform,
      appData: app.getPath('appData'),
      programData: process.env.ProgramData,
      localAppData: process.env.LOCALAPPDATA,
      programFiles: process.env.ProgramFiles,
      programFilesX86: process.env['ProgramFiles(x86)'],
    });
  }

  function currentThinkingTurn(id: string) {
    return state?.id === id && state.phase === 'thinking' && Boolean(overlay?.isVisible());
  }

  function askOwner(id: string, appNotFound?: true) {
    working = 'answering';
    timeWork();
    update({ id, phase: 'thinking', message: lastResult });
    sendToOwner({ kind: 'ask', id, appNotFound });
  }

  function nextAppPage() {
    if (!appPages || appPages.index >= appPages.labels.length) {
      nextTurn('No more results. Say “list installed apps” to start again.');
      return;
    }
    const { labels, index } = appPages;
    const page = labels.slice(index, index + 10);
    appPages.index += page.length;
    nextTurn(`Apps ${index + 1}–${appPages.index}: ${page.join(', ')}${appPages.index < labels.length ? '. Say “show more apps” for the next page.' : '.'}`);
  }

  async function findInstalledApps(id: string, request: DesktopAssistantAppQuery) {
    if (!currentThinkingTurn(id) || working) return;
    working = 'inventory';
    const current = () => currentThinkingTurn(id);
    if (request.kind === 'more') {
      sendToOwner({ kind: 'discard-speech', id });
      nextAppPage();
      return;
    }
    const query = request.kind === 'find' ? request.name : '';
    try {
      const [classic, registered] = await Promise.all([
        classicAppCatalog().eligibleLabels(current, label => rankDesktopAssistantApp(label, query) !== undefined),
        readRegisteredDesktopAssistantApps(current),
      ]);
      if (!current()) return;
      const labels = sortedDesktopAssistantAppLabels([...classic.labels, ...registered.map(app => app.label)], query);
      if (!labels.length && request.kind === 'find' && !request.explicit) { askOwner(id); return; }
      sendToOwner({ kind: 'discard-speech', id });
      if (!labels.length) { nextTurn('Couldn’t find any eligible apps for that request.'); return; }
      if (request.kind === 'find') {
        nextTurn(`Found: ${labels.slice(0, 5).join(', ')}. Say “Open” and the exact name.`);
      } else {
        appPages = { labels, index: 0 };
        nextAppPage();
      }
    } catch {
      if (!current()) return;
      if (request.kind === 'find' && !request.explicit) askOwner(id);
      else nextTurn('Couldn’t check the local app list.');
    }
  }

  function showActionPreview(id: string, action: ReviewedAction) {
    if (!currentThinkingTurn(id)) return;
    working = undefined;
    const token = approval.issue(id, action);
    if ('diagnostic' in action) {
      update({ id, phase: 'preview', token, ...describeDesktopAssistantDiagnostic(action.diagnostic), opening: isDesktopAssistantSettings(action.diagnostic) });
    } else {
      update({ id, phase: 'preview', token, title: 'Open this installed app', command: action.app.label, opening: true });
    }
  }

  function actOnPreview(id: string, token: unknown, accepted: boolean) {
    if (state?.id !== id || state.phase !== 'preview' || !overlay?.isVisible()) return;
    const action = approval.consume(id, token);
    if (!action) return;
    sessionClock.verifyActivity();
    if (!accepted) { nextTurn('Not run.'); return; }
    if ('diagnostic' in action) void runDiagnostic(id, action.diagnostic);
    else void launchResolvedApp(id, action.app);
  }

  async function runDiagnostic(id: string, diagnostic: DesktopAssistantDiagnostic) {
    working = 'diagnostic';
    const abort = new AbortController();
    commandAbort = abort;
    update(isDesktopAssistantSettings(diagnostic)
      ? { id, phase: 'thinking', activity: 'opening', targetLabel: desktopAssistantSettingsPage(diagnostic).label }
      : { id, phase: 'thinking', activity: 'running' });
    const current = () => working === 'diagnostic' && currentThinkingTurn(id);
    try {
      const result = await runDesktopAssistantDiagnostic(diagnostic, current, {
        openSettings: page => {
          if (!current() || !deps.canStart()) throw new Error('Could not switch to Settings');
          return shell.openExternal(page);
        },
      }, abort.signal);
      if (current()) nextTurn(result.message.slice(0, 1_500));
    } catch {
      if (current()) nextTurn('Windows couldn’t run that command.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  async function launchResolvedApp(id: string, app: ResolvedApp) {
    working = 'opening';
    update({ phase: 'thinking', id, activity: 'opening', targetLabel: app.label });
    try {
      const result = await app.launch();
      if (!currentThinkingTurn(id)) return;
      nextTurn(result.status === 'opened' ? 'Asked Windows to open ' + result.label + '.' : 'Windows could not open ' + app.label + '.');
    } catch {
      if (currentThinkingTurn(id)) nextTurn('Windows could not open ' + app.label + '.');
    }
  }

  async function openInstalledApp(id: string, name: string, review = false) {
    if (!currentThinkingTurn(id) || (review ? working !== 'answering' : Boolean(working))) return;
    working = 'opening';
    update({ phase: 'thinking', id, activity: 'opening', message: lastResult });
    const current = () => currentThinkingTurn(id);
    try {
      const canLaunch = () => current() && deps.canStart();
      const [registered, classic] = await Promise.all([
        readRegisteredDesktopAssistantApps(current),
        classicAppCatalog().prepareOpen(name, canLaunch),
      ]);
      if (!current()) return;
      const wanted = appLabelKey(name);
      const exact = [...new Map(registered.filter(candidate => appLabelKey(candidate.label) === wanted)
        .map(candidate => [candidate.aumid.toLowerCase(), candidate])).values()];
      if (exact.length > 1 || classic.status === 'ambiguous' || (exact.length && classic.status === 'ready')) {
        nextTurn('Several apps share that name. Say a distinct Start menu name.');
        return;
      }
      if (exact.length && classic.status !== 'not-found') {
        nextTurn('Couldn’t verify a unique app. Nothing opened.');
        return;
      }
      const packaged = exact[0];
      const resolved: ResolvedApp | undefined = packaged
        ? { label: packaged.label, launch: () => activateRegisteredDesktopAssistantApp(packaged, canLaunch) }
        : classic.status === 'ready' ? classic : undefined;
      if (resolved) {
        if (review) showActionPreview(id, { app: resolved });
        else {
          sendToOwner({ kind: 'discard-speech', id });
          await launchResolvedApp(id, resolved);
        }
      } else if (classic.status === 'not-found') {
        if (review) nextTurn('I couldn’t verify that app on this PC. Which app did you mean?');
        else askOwner(id, true);
      } else {
        nextTurn('Couldn’t check installed apps. Try again.');
      }
    } catch {
      if (current()) nextTurn('Could not check installed apps. Try again.');
    }
  }

  function handleUpdate(value: unknown) {
    if (!state || !started || !value || typeof value !== 'object') return;
    const msg = value as AssistantOwnerUpdate;
    if (msg.id !== state.id) return;
    const id = state.id;
    if (msg.phase === 'level') {
      if (state.phase === 'listening' && overlay?.isVisible() && Number.isFinite(msg.level) && msg.level >= 0 && msg.level <= 1) {
        overlay.webContents.send('desktop-assistant:level', { id, level: msg.level });
      }
    } else if (msg.phase === 'listening' && state.phase === 'starting') {
      update({ phase: 'listening', id, message: state.message });
    } else if (msg.phase === 'thinking' && state.phase === 'listening') {
      update({ phase: 'thinking', id, message: lastResult });
    } else if (msg.phase === 'error' && !working && (state.phase === 'starting' || state.phase === 'listening' || state.phase === 'thinking')
      && Object.hasOwn(errors, msg.code)) {
      stopCapture();
      update({ phase: 'error', id, message: errors[msg.code] });
    } else if (msg.phase === 'empty-turn' && state.phase === 'thinking' && !working) {
      nextTurn(undefined, true);
    } else if (msg.phase === 'too-long' && state.phase === 'thinking' && !working) {
      sessionClock.verifyActivity();
      nextTurn('Try a shorter request.');
    } else if (msg.phase === 'transcribed' && state.phase === 'thinking' && !working
      && typeof msg.text === 'string' && msg.text.length <= 1000 && msg.text.trim()) {
      sessionClock.verifyActivity();
      timeWork();
      // Raw speech is accepted only from the owner, never copied into an orb state or launch status.
      const request = desktopAssistantRequest(msg.text);
      if (request.kind === 'settings' || request.kind === 'diagnostic' || request.kind === 'open-target') {
        sendToOwner({ kind: 'discard-speech', id });
      }
      switch (request.kind) {
        case 'settings': void runDiagnostic(id, request.settings); break;
        case 'diagnostic': showActionPreview(id, { diagnostic: request.diagnostic }); break;
        case 'app-query': void findInstalledApps(id, request.query); break;
        case 'open-target': void openCommand(id, request.command); break;
        case 'open-app': void openInstalledApp(id, request.name); break;
        case 'ask': askOwner(id); break;
      }
    } else if (msg.phase === 'searching' && state.phase === 'thinking' && working === 'answering') {
      update({ phase: 'thinking', id, activity: 'searching', message: lastResult });
    } else if (msg.phase === 'propose-action' && state.phase === 'thinking' && working === 'answering'
      && isDesktopAssistantDiagnostic(msg.action)) {
      showActionPreview(id, { diagnostic: msg.action });
    } else if (msg.phase === 'propose-app' && currentThinkingTurn(id) && working === 'answering') {
      const name = typeof msg.name === 'string' && parseDesktopAssistantAppName('open ' + msg.name);
      if (name) void openInstalledApp(id, name, true);
      else nextTurn('Which installed app should I open?');
    } else if (msg.phase === 'answer-preview' && state.phase === 'thinking' && working === 'answering'
      && typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length <= 1_500) {
      update({ phase: 'thinking', id, activity: 'answering', message: msg.text });
    } else if (msg.phase === 'answered' && state.phase === 'thinking' && working === 'answering'
      && typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length <= 1_500) {
      nextTurn(msg.text);
    }
  }

  function install() {
    if (process.platform !== 'win32') return;
    ipcMain.on('desktop-assistant:owner-ready', event => {
      if (!isOwnFrame(event, deps.owner())) return;
      const sender = event.sender;
      if (readyOwner === sender) return;
      readyOwner = sender;
      const lost = () => {
        if (readyOwner !== sender) return;
        readyOwner = undefined;
        sender.removeListener('destroyed', lost);
        sender.removeListener('render-process-gone', lost);
        sender.removeListener('did-start-navigation', navigating);
        close();
      };
      const navigating = (details: Electron.Event & { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (details.isMainFrame && !details.isSameDocument) lost();
      };
      sender.once('destroyed', lost);
      sender.on('render-process-gone', lost);
      sender.on('did-start-navigation', navigating);
    });
    ipcMain.handle('desktop-assistant:configure', (event, value: unknown) => isOwnFrame(event, deps.owner()) && configure(value));
    ipcMain.handle('desktop-assistant:start', event => isOwnFrame(event, deps.owner()) && start());
    ipcMain.handle('desktop-assistant:panel-ready', event => {
      if (!isOwnFrame(event, overlay) || !overlay || !state) return null;
      if (!started && state.phase === 'starting') {
        overlay.showInactive();
        if (!overlay.isVisible()) { close(); return null; }
        syncGlass();
        syncMouse();
        beginVisibleTurn();
      }
      return state;
    });
    ipcMain.on('desktop-assistant:owner-update', (event, value: unknown) => { if (isOwnFrame(event, deps.owner())) handleUpdate(value); });
    ipcMain.on('desktop-assistant:control', (event, id: unknown, action: unknown, token: unknown) => {
      if (!isOwnFrame(event, overlay) || !state || id !== state.id) return;
      if (action === 'cancel' || action === 'stop') close();
      else if (action === 'approve' || action === 'reject') actOnPreview(state.id, token, action === 'approve');
    });
    ipcMain.handle('desktop-assistant:copy-response', async (event, id: unknown) => {
      if (!isOwnFrame(event, overlay) || !state || id !== state.id || !overlay?.isVisible()
        || !lastResult || !('message' in state) || state.message !== lastResult) return false;
      try {
        await clipboard.writeText(lastResult);
        return true;
      } catch {
        return false;
      }
    });
    ipcMain.on('desktop-assistant:hit-regions', (event, value: unknown) => {
      if (!overlay || !isOwnFrame(event, overlay) || !Array.isArray(value)) return;
      const rects = value.slice(0, 2).filter((rect): rect is HudHitRect => rect && typeof rect === 'object'
        && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite));
      hitRegions = hudWindowShape(rects, overlay.getContentBounds()).map(({ x, y, width, height }) => ({
        left: x, top: y, right: x + width, bottom: y + height,
      }));
      const orbBounds = rects[0];
      if (orbBounds && (orbBounds.left !== glassBounds?.left || orbBounds.top !== glassBounds.top
        || orbBounds.right !== glassBounds.right || orbBounds.bottom !== glassBounds.bottom)) {
        glassBounds = orbBounds;
        syncGlass();
      }
      syncMouse();
      if (mouseTimer === undefined) mouseTimer = setInterval(syncMouse, 32);
    });
    powerMonitor.on('suspend', close);
    powerMonitor.on('lock-screen', close);
    screen.on('display-metrics-changed', syncGlass);
    app.on('before-quit', close);
  }

  return { install, registerShortcut, close, isActive: () => Boolean(session) };
}
