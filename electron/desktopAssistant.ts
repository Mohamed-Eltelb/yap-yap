import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, powerMonitor, screen, shell, type Display, type IpcMainEvent, type IpcMainInvokeEvent, type Rectangle } from 'electron';
import { desktopAssistantTargetLabel, executeApprovedDesktopAssistantCommand, type DesktopAssistantCommand } from './desktopAssistantCommand';
import { activateRegisteredDesktopAssistantApp } from './desktopAssistantPackagedApp';
import { readRegisteredDesktopAssistantApps } from './desktopAssistantWindowsInventory';
import { isDesktopAssistantCommandApproval, isReadOnlyDesktopAssistantCommand, reachesAnotherComputer, runsWithoutApproval, type DesktopAssistantCommandApproval } from './desktopAssistantCommandSafety';
import { matchInstalledPrograms, plainProgramName, readInstalledPrograms } from './desktopAssistantAppVersions';
import { appLabelKey, spokenAppMatches, rankDesktopAssistantApp, sortedDesktopAssistantAppLabels, type DesktopAssistantAppQuery } from './desktopAssistantAppQuery';
import { desktopAssistantApproval, DESKTOP_ASSISTANT_APPROVAL_MS, DESKTOP_ASSISTANT_COMMAND_APPROVAL_MS } from './desktopAssistantApproval';
import { createDesktopAssistantSessionClock, type AssistantSessionEnd } from './desktopAssistantSessionClock';
import { describeDesktopAssistantDiagnostic, runDesktopAssistantDiagnostic, type DesktopAssistantDiagnostic } from './desktopAssistantDiagnostic';
import { desktopAssistantHighlightLabel, desktopAssistantSettingsPage, isDesktopAssistantDiagnostic, isDesktopAssistantSettings, type DesktopAssistantSettings } from './desktopAssistantActions';
import { createDesktopAssistantAppCatalog, parseDesktopAssistantAppName, type DesktopAssistantAppResult } from './desktopAssistantAppCatalog';
import { desktopAssistantRequest, mayHoldSecondAction } from './desktopAssistantRequest';
import { clearDesktopAssistantGlass, setDesktopAssistantGlass } from './desktopAssistantGlass';
import { isDesktopAssistantShortcut, type AssistantOwnerEvent, type AssistantOwnerUpdate, type AssistantPanelState, type DesktopAssistantShortcut } from './desktopAssistantProtocol';
import { cursorOverHud, hudWindowShape, type HudHitRect } from './hudBounds';
import { setAssistantOutputMute } from './systemAudio';
import { createAssistantPointer } from './desktopAssistantPointer';
import { createDesktopAssistantMarkup } from './desktopAssistantMarkup';
import { createDesktopAssistantBlocks, type ScreenContent } from './desktopAssistantBlocks';
import { captureScreenArea, lookForCalm } from './desktopAssistantScreenCrop';
import { describeDesktopAssistantCommandResult, desktopAssistantCommand, runDesktopAssistantCommand } from './desktopAssistantShell';
import { findDesktopAssistantHighlight, listDesktopAssistantControls } from './desktopAssistantHighlight';
import { highlightGeometry } from './desktopAssistantHighlightGeometry';
import { createDesktopAssistantOwnedClick, type DesktopAssistantOwnedButton } from './desktopAssistantOwnedClick';
import { createDesktopAssistantControlClick, type DesktopAssistantClickTarget } from './desktopAssistantControlClick';
import { instantOrder, type InstantBefore, type InstantOrder } from './desktopAssistantInstant';
import { setPointerSpeed } from './desktopAssistantGlideScript';
import { nativeWindowId } from './windowFocus';
import { appWindowShown, bringForward, cursorPosition, foregroundWindow, lastInput, windowFrame } from './win32';
import { AGENT_USER_IDLE_MS, type AgentDriver } from './desktopAssistantAgent';
import { agentInputSettled, createWindowsAgentDriver, MAX_PATCH_DIFFERENCE, releaseAgentHelpers } from './desktopAssistantAgentDriver';
import { createDesktopAssistantAgentTask, hasCondition, isAgentStopWord, isClearWord, isSpokenNo, isSpokenYes, type AgentView } from './desktopAssistantAgentTask';
import { captureCloser, captureWindow, changeWatch, coverAreas, isBlank, patchDifference } from './desktopAssistantWindowCapture';

const errors = {
  busy: 'Finish the current dictation or microphone test, then try again.',
  permission: 'Allow microphone access for Yap Yap in Windows Settings, then try again.',
  provider: 'Set up a speech provider in Yap Yap’s Providers settings.',
  failed: 'Could not finish that request. Check the microphone or speech provider and try again.',
} as const;

const isOwnFrame = (event: IpcMainEvent | IpcMainInvokeEvent, win: BrowserWindow | null) =>
  Boolean(win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame);

type ResolvedApp = { label: string; launch(): DesktopAssistantAppResult | Promise<DesktopAssistantAppResult> };
type ConfirmedAction = { diagnostic: DesktopAssistantDiagnostic } | { shell: string };

/** Longest answer text the panel accepts: the owner's answer limit (3,200 characters) with room to spare. */
const DESKTOP_ASSISTANT_ANSWER_MAX = 3_500;
/** Under the orb when the question itself is no longer on the screen. */
const WAITING = 'Waiting for your answer';
/** How long a mark the user asked for stays, unless they remove it. The window may scroll under it. */
const HIGHLIGHT_MS = 20_000;
/** How long the answer to a question from the middle of a task stays, and how many of them there are at once. */
const ASIDE_MS = 60_000;
const MAX_ASIDES_SHOWN = 3;
/** About what the panel shows while it only listens: the orb and its caption, in the middle of a much wider window. */
const LISTENING = { width: 260, height: 200 };
const YES_TO_OFFER = /^(?:yes(?:[, ]+please)?|open it|take me there)[.?!]?$/i;
/** Requests that begin with a look at the screen, where a model can see. */
const looksFirst = (kind: string) => ['ask', 'open-app', 'highlight', 'click', 'click-unavailable'].includes(kind);
/** Main-process cap on started commands for one spoken question. */
const DESKTOP_ASSISTANT_COMMAND_STEPS = 4;
type CommandTurn = {
  id: string;
  session: string;
  request: string;
  attempts: Set<string>;
  steps: { command: string; output: string }[];
  lastResult?: string;
};

export function createDesktopAssistant(deps: {
  owner(): BrowserWindow | null;
  canStart(): boolean;
  isDev: boolean;
  onActiveChange(): void;
  /** Turns the Esc shortcut off while a task presses Esc itself. */
  pauseEscape?(paused: boolean): void;
  /** For tests. */
  agentDriver?: AgentDriver;
}) {
  let overlay: BrowserWindow | null = null;
  let readyOwner: BrowserWindow['webContents'] | undefined;
  let state: AssistantPanelState | null = null;
  let shortcut: DesktopAssistantShortcut = 'off';
  let registeredShortcut: string | undefined;
  /** The last plain order, so that "again" means something. */
  let instantly: InstantBefore | undefined;
  let working: 'instant' | 'opening' | 'answering' | 'inventory' | 'diagnostic' | 'highlight' | 'command' | 'agent' | undefined;
  let regionAnswerId: string | undefined;
  let session: string | undefined;
  let appPages: { labels: string[]; index: number } | undefined;
  const approval = desktopAssistantApproval<ConfirmedAction>();
  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let commandAbort: AbortController | undefined;
  let lastExternalWindow: string | undefined;
  let commandTurn: CommandTurn | undefined;
  /** What this turn may do without asking. Opening an installed app only launches it, so it needs no card unless it is "ask". */
  let turnApproval: DesktopAssistantCommandApproval = 'ask';
  /** What the user asked this turn, so a control can be picked by description. */
  let turnRequest: string | undefined;
  let controlPick: { id: string; names: Set<string>; done(name?: string): void } | undefined;
  let rearming = false;
  let lastResult: string | undefined;
  let offered: { id: string; action: DesktopAssistantSettings; token: string } | undefined;
  let hitRegions: HudHitRect[] = [];
  let mouseTimer: NodeJS.Timeout | undefined;
  let ignoreMouse = true;
  /** The assistant's own mouse is at work. Moving the real one ends that step, so the bar can be clicked then. */
  let mouseAtWork = false;
  let glassBounds: HudHitRect | undefined;
  let glassUnavailable = false;
  const sessionClock = createDesktopAssistantSessionClock(endSession);
  let resumeAfterMarkup = false;
  // A marked screen area waiting for the next spoken question.
  let attachment: { png: string; thumb: string; destination?: string } | undefined;
  /** The microphone stays open while the assistant works. The panel says so. */
  let hearing = false;
  /** The user turned the microphone off, for this session. */
  let muted = false;
  /** The field to type in is open, and the window that had the focus before it. */
  let typing = false;
  let typedOver: string | undefined;
  /** A dictation is about to start, so the task that ends now takes the session with it. */
  let givingWay = false;
  /** A command that waits for a spoken yes. What to run is what the block on the screen says. */
  /** `reply`: what the user said to it, while a model works out whether that is a yes. */
  let confirm: { action: ConfirmedAction; question: string; reply?: { id: string; msg: Extract<AssistantOwnerUpdate, { phase: 'transcribed' }> } } | undefined;
  let confirmTimer: NodeJS.Timeout | undefined;
  /** The task's question that waits for an answer. */
  let asked: { goal?: string; onScreen?: true } = {};
  /** The last words of a task, which come from the model or the screen: the panel shows them as plain text. */
  let plainText: string | undefined;
  const controlClick = createDesktopAssistantControlClick();
  const ownedClick = createDesktopAssistantOwnedClick(() => {
    const owner = deps.owner();
    return owner && !owner.isDestroyed() && owner.isVisible() && owner.webContents === readyOwner
      ? nativeWindowId(owner.getNativeWindowHandle()) : undefined;
  });
  const markup = createDesktopAssistantMarkup(deps.isDev, () => {
    if (resumeAfterMarkup && !markup.isDrawing() && state?.phase === 'marking' && session && overlay && !overlay.isDestroyed()) {
      resumeAfterMarkup = false;
      overlay.showInactive();
      nextTurn();
    }
    deps.onActiveChange();
  }, close, askAboutArea);

  /** What the assistant writes on the screen, and the frames it draws. */
  const blocks = createDesktopAssistantBlocks(deps.isDev, lookForCalm);
  /** The last result, when it is written on the screen. Then the panel doesn't repeat it, also after the user took it away. */
  let written: string | undefined;
  /** Counts the answers to questions from the middle of a task. */
  let asides = 0;

  const pointer = createAssistantPointer(() => path.join(app.getPath('userData'), 'assistant-pointer'), () => screen.getPrimaryDisplay().scaleFactor);

  const agentTask = createDesktopAssistantAgentTask({
    send: sendToOwner,
    turn: () => state && session && overlay?.isVisible() ? { id: state.id, session } : undefined,
    showStep: (label, destinations, about) => {
      if (state) update({ id: state.id, phase: 'thinking', activity: 'acting', targetLabel: label, destinations, ...about });
    },
    listen: (question, view, goal) => askOnScreen(question, view, goal),
    finish: (message, fromScreen, view) => {
      if (givingWay && state) {
        // Listening again would take the microphone back from the dictation.
        const { id } = state;
        stopCapture();
        update({ phase: 'ended', id, message });
        return;
      }
      plainText = message;
      nextTurn(message, false, undefined, fromScreen, view);
    },
    tell: (text, question, view) => {
      if (!state || !session) return;
      const layers = blocks.shown().filter(name => name.startsWith('aside'));
      if (layers.length >= MAX_ASIDES_SHOWN) blocks.clear(layers[0]);
      const { id } = state;
      void blocks.show({ ...screenContent(view), forMs: ASIDE_MS }, `aside ${++asides}`).then(shown => {
        // Then the panel says it.
        if (!shown && state?.id === id && state.phase === 'thinking') update({ ...state, message: text, plain: true });
      });
      // It can say what a page says.
      sendToOwner({ kind: 'remember', session, question: question.slice(0, 500), answer: text, fromScreen: true });
    },
    clears: words => {
      if (!blocks.visible() || !isClearWord(words, true)) return false;
      blocks.clear();
      return true;
    },
    closeView: () => blocks.clear('task'),
    setPassive: passive => {
      if (!overlay || overlay.isDestroyed()) return;
      setPanelFocusable(!passive);
      // If the user clicked the panel before, the window behind it is the one the task is about.
      if (passive && overlay.isFocused() && foregroundWindow() === ownWindow()) overlay.blur();
    },
    typing: () => typing && Boolean(overlay && !overlay.isDestroyed() && overlay.isFocused()) && typedLately(),
    showPointer: own => pointer.show(own),
    front: foregroundWindow,
    differences: (before, now) => {
      const watch = changeWatch(before, MAX_PATCH_DIFFERENCE);
      watch(now); // It tells what has come to rest, so it has to see it twice.
      return watch(now);
    },
    createDriver: destinations => deps.agentDriver ?? createWindowsAgentDriver({
      ownWindow: hwnd => BrowserWindow.getAllWindows().some(window => !window.isDestroyed() && nativeWindowId(window.getNativeWindowHandle()) === hwnd),
      captureWindow, captureCloser, patchDifference, isBlank, changeWatch, coverAreas,
      supportsImages: () => Boolean(destinations.image),
      pauseEscape: paused => deps.pauseEscape?.(paused),
      letThrough: on => { mouseAtWork = on; blocks.letThrough(on); syncMouse(); },
      cursor: cursorPosition,
      input: lastInput,
    }),
    handBack: rest => {
      if (!state || !session || !turnRequest || !overlay?.isVisible()) return;
      const { id } = state;
      if (rest) {
        turnRequest = `${turnRequest} ${rest}`.slice(0, 1000);
        const turn = currentCommandTurn(id);
        if (turn) turn.request = turnRequest;
      }
      working = 'answering';
      update({ id, phase: 'thinking', activity: 'answering', message: lastResult });
      timeWork();
      sendToOwner({ kind: 'ask', id, handed: turnRequest });
    },
    pauseIdle: () => {
      // The task has its own limits.
      clearTimeout(timer);
      sessionClock.pause();
    },
    resumeIdle: () => sessionClock.resume(),
  });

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
    if (agentTask.active()) return;
    timerFor(45_000, () => {
      if (state?.phase !== 'thinking') return;
      commandAbort?.abort();
      commandAbort = undefined;
      nextTurn('That request took too long. Try again.');
    });
  }

  function update(next: AssistantPanelState) {
    if (attachment && (next.phase === 'starting' || next.phase === 'listening' || next.phase === 'thinking')) {
      next = { ...next, attachment: { thumb: attachment.thumb, destination: attachment.destination } };
    }
    if ((next.phase === 'starting' || next.phase === 'listening' || next.phase === 'thinking') && next.message && next.message === plainText) next = { ...next, plain: true };
    if ((next.phase === 'starting' || next.phase === 'listening' || next.phase === 'thinking') && next.message && next.message === written) next = { ...next, onScreen: true };
    if ((next.phase === 'starting' || next.phase === 'listening') && agentTask.active()) next = { ...next, task: true };
    { const { muted: _, typing: __, ...rest } = next; next = { ...rest, ...(muted ? { muted } : {}), ...(typing ? { typing } : {}) } as AssistantPanelState; }
    if (next.phase === 'thinking') { const { hearing: _, ...rest } = next; next = hearing ? { ...rest, hearing } : rest; }
    const phaseChanged = state?.id !== next.id || state.phase !== next.phase;
    if (phaseChanged && (next.phase === 'starting' || next.phase === 'listening')) noteExternalWindow();
    state = next;
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.send('desktop-assistant:panel-state', state);
    }
    if (!phaseChanged) return;
    if (agentTask.active()) clearTimeout(timer);
    // Without the microphone it waits for the user to type, as long as the session lasts.
    else if (next.phase === 'starting' && (muted || typing)) clearTimeout(timer);
    else if (next.phase === 'starting') timerFor(38_000);
    else if (next.phase === 'listening') clearTimeout(timer);
    else if (next.phase === 'marking') clearTimeout(timer);
    else if (next.phase === 'thinking') timeWork();
    else if (next.phase === 'error' || next.phase === 'ended') timerFor(12_000);
    else if (next.phase === 'preview') timerFor(next.run ? DESKTOP_ASSISTANT_COMMAND_APPROVAL_MS : DESKTOP_ASSISTANT_APPROVAL_MS, () => {
      nextTurn('Command review expired. Ask again to run it.');
    });
  }

  function stopCapture() {
    agentTask.drop();
    blocks.clear();
    plainText = undefined;
    written = undefined;
    attachment = undefined;
    regionAnswerId = undefined;
    muted = typing = false;
    typedOver = undefined;
    deps.pauseEscape?.(false);
    sessionClock.stop();
    if (state && session) sendToOwner({ kind: 'cancel', id: state.id, session });
    session = undefined;
    appPages = undefined;
    commandTurn = undefined;
    turnRequest = undefined;
    approval.clear();
    confirm = undefined;
    commandAbort?.abort();
    commandAbort = undefined;
    started = false;
    rearming = false;
    working = undefined;
    lastResult = undefined;
    offered = undefined;
    deps.onActiveChange();
  }

  function endSession(reason: AssistantSessionEnd) {
    if (!state || !session) return;
    const id = state.id;
    resumeAfterMarkup = false;
    markup.close();
    stopCapture();
    update({ phase: 'ended', id, message: reason === 'idle'
      ? 'Microphone off after 3 minutes without a request. Start again when you’re ready.'
      : 'Microphone off at the 15-minute session limit. Start again to continue.' });
    if (overlay && !overlay.isVisible()) overlay.showInactive();
  }

  function close() {
    resumeAfterMarkup = false;
    markup.close();
    blocks.close();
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
    releaseAgentHelpers();
    if (window && !window.isDestroyed()) window.destroy();
  }

  function syncGlass() {
    if (!glassBounds || glassUnavailable || !overlay || overlay.isDestroyed() || !overlay.isVisible()) return;
    glassUnavailable = !setDesktopAssistantGlass(overlay.getNativeWindowHandle(), glassBounds);
  }

  function syncMouse() {
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return;
    const outside = mouseAtWork || !cursorOverHud(screen.getCursorScreenPoint(), overlay.getContentBounds(), hitRegions, 0);
    if (outside === ignoreMouse) return;
    ignoreMouse = outside;
    // A click on the panel can take the focus before anything hears of it.
    if (!outside) noteExternalWindow();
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
    sendToOwner({ kind: 'start', id: state.id, session, ...(attachment ? { image: true as const } : {}), ...(muted || typing ? { quiet: true as const } : {}) });
  }

  /** Begins the same turn again, with or without the microphone. */
  function turnAgain() {
    if (!state || !session || (state.phase !== 'starting' && state.phase !== 'listening')) return;
    sendToOwner({ kind: 'pause', id: state.id });
    started = rearming = false;
    update({ ...state, phase: 'starting' });
    // The phase may be the same, and then nothing has set the time.
    if (muted || typing) clearTimeout(timer); else if (!agentTask.active()) timerFor(38_000);
    beginVisibleTurn();
  }

  function toggleMute() {
    if (!state || !session) return;
    muted = !muted;
    sendToOwner({ kind: 'mute', on: muted });
    if (state.phase === 'starting' || state.phase === 'listening') turnAgain();
    else update(state);
  }

  /** A pause for thought is part of typing. A field that is left alone holds up the work no longer. */
  function typedLately() {
    const input = lastInput();
    return !input || input.now - input.last < 20_000;
  }

  /** The user wants to type. The panel takes the focus, which it never does otherwise, and a task waits meanwhile. */
  /** `byItself`: for a question, and not because the user asked for the field. */
  function openTyping(byItself = false) {
    if (!state || !session || !overlay || overlay.isDestroyed()) return;
    const idle = state.phase === 'starting' || state.phase === 'listening';
    if (!idle && !(state.phase === 'thinking' && agentTask.active())) return;
    noteExternalWindow();
    typedOver = lastExternalWindow;
    const input = lastInput();
    // What they are typing elsewhere must not end up as the answer. Then the field waits for a click.
    const busy = byItself && (!input || input.now - input.last < AGENT_USER_IDLE_MS);
    const opened = !typing;
    typing = true;
    // Otherwise Escape would end the session or the task instead of closing the field.
    if (!busy) deps.pauseEscape?.(true);
    setPanelFocusable(true);
    if (!busy) overlay.focus();
    if (agentTask.asking()) agentTask.speech();
    if (opened && idle && !muted) turnAgain(); else update(state);
  }

  /** The focus goes back to where it was, unless the user has taken it elsewhere already. */
  function closeTyping() {
    if (!typing) return;
    typing = false;
    deps.pauseEscape?.(false);
    if (!overlay || overlay.isDestroyed()) return;
    const focused = overlay.isFocused();
    if (agentTask.active()) setPanelFocusable(false);
    if (focused && !(typedOver && appWindowShown(typedOver) && bringForward(typedOver))) overlay.blur();
    typedOver = undefined;
  }

  function takeTyped(value: unknown) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!state || !session || !text || text.length > 1000) return;
    if (state.phase === 'thinking' && agentTask.active()) {
      closeTyping();
      update(state);
      agentTask.typed(text);
    } else if ((state.phase === 'starting' || state.phase === 'listening') && started) {
      closeTyping();
      update(state);
      if (state.phase === 'listening') sendToOwner({ kind: 'pause', id: state.id });
      // From here on it is like something that was said.
      sendToOwner({ kind: 'typed', id: state.id, session, text });
    }
  }

  function nextTurn(message?: string, defer = false, suggestion?: DesktopAssistantSettings, fromScreen?: true, view?: AgentView | 'panel') {
    if (!state || !session || !overlay?.isVisible()) return;
    regionAnswerId = undefined;
    started = false;
    working = undefined;
    rearming = defer;
    commandTurn = undefined;
    // Every outcome joins the follow-up history, not only answers the model wrote.
    if (turnRequest && message) sendToOwner({ kind: 'remember', session, question: turnRequest.slice(0, 500), answer: message.slice(0, DESKTOP_ASSISTANT_ANSWER_MAX), ...(fromScreen ? { fromScreen } : {}) });
    turnRequest = undefined;
    approval.clear();
    confirm = undefined;
    if (message !== undefined) lastResult = message;
    if (view === 'panel') { written = undefined; blocks.clear('answer'); } else if (message) write(message, message !== plainText, view);
    const id = randomUUID();
    offered = suggestion ? { id, action: suggestion, token: randomUUID() } : undefined;
    const offer = offered ? { title: describeDesktopAssistantDiagnostic(offered.action).title, token: offered.token } : undefined;
    update({ id, phase: 'starting', message: lastResult, offer });
    if (!defer) beginVisibleTurn();
    else sessionClock.retryAfterEmpty(() => {
      if (state?.id !== id) return;
      rearming = false;
      beginVisibleTurn();
    });
  }

  /** Writes an answer on the screen, or what there is of it so far. When that can't be shown, the panel says it. */
  function write(text: string, markdown: boolean, view?: AgentView) {
    if (!state) return;
    written = text;
    const content = view?.notes.length ? screenContent(view) : { blocks: [{ text }], marks: [], avoid: panelArea(), ...frontArea() };
    const [first, ...others] = content.blocks;
    void blocks.show({ ...content, blocks: [{ ...first, text, id: `answer ${state.id}`, ...(markdown ? { markdown } : {}) }, ...others] }, 'answer').then(shown => {
      if (shown || written !== text) return;
      written = undefined;
      if (state && 'message' in state && state.message === text && (state.phase === 'starting' || state.phase === 'listening' || state.phase === 'thinking')) update({ ...state, onScreen: undefined });
    });
  }

  /** The window the user looks at, which an answer is written on. */
  function frontArea(hwnd = foregroundWindow()): { within?: Rectangle } {
    const frame = hwnd && hwnd !== '0' && hwnd !== ownWindow() ? windowFrame(hwnd) : lastExternalWindow ? windowFrame(lastExternalWindow) : undefined;
    const at = frame && onDisplay(frame);
    return at && at.width >= 300 && at.height >= 200 ? { within: at } : {};
  }

  /** Physical pixels to screen DIP, for something that is on one display. */
  function onDisplay(physical: { left: number; top: number; right: number; bottom: number }): Rectangle | undefined {
    const a = screen.screenToDipPoint({ x: physical.left, y: physical.top });
    const b = screen.screenToDipPoint({ x: physical.right - 1, y: physical.bottom - 1 });
    if (screen.getDisplayNearestPoint(a).id !== screen.getDisplayNearestPoint(b).id || b.x < a.x || b.y < a.y) return undefined;
    return { x: a.x, y: a.y, width: b.x - a.x + 1, height: b.y - a.y + 1 };
  }

  /** Whether a window is where it was. The panel may have the focus while the user talks. */
  function watchWindow(hwnd: string): () => 'here' | 'away' | 'gone' {
    const before = JSON.stringify(windowFrame(hwnd));
    return () => {
      if (JSON.stringify(windowFrame(hwnd)) !== before) return 'gone';
      const front = foregroundWindow();
      return front === hwnd || (front !== undefined && front === ownWindow()) ? 'here' : 'away';
    };
  }

  /** The bar with the orb and the task under it. */
  function panelArea(): Rectangle[] {
    if (!overlay || overlay.isDestroyed()) return [];
    const { x, y, width, height } = overlay.getBounds();
    const bar = Math.min(height, typing ? 172 : 124);
    return [{ x, y: y + height - bar, width, height: bar }];
  }

  function screenContent(view: AgentView, onDismiss?: () => void): ScreenContent {
    return {
      blocks: view.notes.map(({ near, ...note }, i) => {
        const at = near && onDisplay(near);
        return { ...note, ...(at ? { near: at } : {}), ...(i === 0 && onDismiss ? { onDismiss } : {}) };
      }),
      marks: view.marks.flatMap(({ box, pick, loop }) => {
        const at = onDisplay(box);
        return at ? [{ box: at, ...(pick ? { pick } : {}), ...(loop ? { loop } : {}) }] : [];
      }),
      avoid: panelArea(),
      ...frontArea(view.hwnd || undefined),
      ...(view.marks.length ? { marked: watchWindow(view.hwnd) } : {}),
    };
  }

  /** A task's question: a block next to what it is about. If that can't be shown, the panel says it. */
  function askOnScreen(question: string, view: AgentView, goal: string) {
    asked = { goal, onScreen: true };
    listenForTask(question);
    const mine = asked;
    /** The panel's turn changes when the words were not understood, so this goes by the question. */
    const waiting = () => asked === mine && agentTask.asking() && (state?.phase === 'starting' || state?.phase === 'listening') ? state : undefined;
    const pickable = view.marks.map(mark => mark.pick ? { ...mark, pick: { ...mark.pick, choose: () => {
      const now = waiting();
      if (!now) return;
      // Chosen with the mouse, so nothing has to be heard any more.
      started = false;
      working = 'agent';
      sendToOwner({ kind: 'pause', id: now.id });
      mark.pick!.choose();
    } } } : mark);
    const dismissed = () => {
      // Without its block the user would not know that something is waited for.
      if (asked === mine) mine.goal = WAITING;
      const now = waiting();
      if (now) update({ ...now, goal: WAITING });
    };
    void blocks.show(screenContent({ ...view, marks: pickable }, dismissed)).then(shown => {
      if (shown || asked !== mine) return;
      mine.onScreen = undefined;
      const now = waiting();
      if (now) update({ ...now, onScreen: undefined });
    });
  }

  /** Asks the user something for the running task. Unlike a new turn, it leaves the task and its request alone. */
  function listenForTask(question: string, defer = false) {
    const { goal, onScreen } = asked;
    started = false;
    working = undefined;
    rearming = defer;
    lastResult = plainText = question;
    const id = randomUUID();
    update({ id, phase: 'starting', message: question, goal, ...(onScreen ? { onScreen } : {}) });
    // It can't be answered aloud.
    if (muted && !typing) openTyping(true);
    if (!defer) beginVisibleTurn();
    else sessionClock.retryAfterEmpty(() => {
      if (state?.id !== id) return;
      rearming = false;
      beginVisibleTurn();
    });
  }

  function start(): boolean {
    if (process.platform !== 'win32') return false;
    if (markup.isDrawing()) { markup.close(); return true; }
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
    // In another window, Escape is for Yap Yap again.
    window.on('blur', () => { if (overlay === window && typing) deps.pauseEscape?.(false); });
    window.on('focus', () => { if (overlay === window && typing) { deps.pauseEscape?.(true); typedOver = lastExternalWindow; } });
    window.on('closed', () => { if (overlay === window) close(); });
    window.on('hide', () => { if (overlay === window && state?.phase !== 'marking') close(); });
    window.webContents.on('render-process-gone', () => { if (overlay === window) close(); });
    const load = deps.isDev
      ? window.loadURL('http://localhost:5173/#/desktop-assistant')
      : window.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/desktop-assistant' });
    void load.catch(() => { if (overlay === window) close(); });
    agentTask.sessionStarted();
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
    const before = registeredShortcut;
    if (before) globalShortcut.unregister(before);
    shortcut = value;
    if (registerShortcut()) return true;
    // The one they had goes on working when another app owns the new one.
    if (before) { shortcut = before; registerShortcut(); }
    return false;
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

  /** Mark screen's Ask: keep the area for the next spoken question. Returning true closes the markup. */
  async function askAboutArea(area: Rectangle, display: Display) {
    if (state?.phase !== 'marking' || !session || !overlay || overlay.isDestroyed()) return false;
    const ownerSession = session;
    const id = state.id;
    const crop = await captureScreenArea(display, area);
    if (!crop || session !== ownerSession || state?.id !== id || state.phase !== 'marking') return false;
    attachment = crop;
    return true;
  }

  function startDrawing() {
    if (!state || !session || !overlay?.isVisible()) return;
    markup.close();
    blocks.clear();
    const id = state.id;
    sessionClock.verifyActivity();
    offered = undefined;
    approval.clear();
    confirm = undefined;
    commandTurn = undefined;
    started = false;
    working = undefined;
    sendToOwner({ kind: 'pause', id });
    update({ phase: 'marking', id });
    resumeAfterMarkup = true;
    overlay.hide();
    try {
      markup.draw();
    } catch {
      resumeAfterMarkup = false;
      overlay.showInactive();
      nextTurn('Couldn’t open screen markup. Try again.');
    }
  }

  /** Off while a click on the panel must not take the focus from the window being worked on. */
  function setPanelFocusable(on: boolean) {
    if (!overlay || overlay.isDestroyed()) return;
    const before = foregroundWindow();
    overlay.setFocusable(on);
    // Electron also takes the focus away from the panel then, and gives it to whatever lies under it, even when another window has it.
    if (before && before !== '0' && before !== ownWindow() && foregroundWindow() !== before) bringForward(before);
    // On Windows that also gives a focusable window a taskbar button, which the panel never has.
    overlay.setSkipTaskbar(true);
  }

  function highlightBounds(physical: { left: number; top: number; right: number; bottom: number }) {
    const a = screen.screenToDipPoint({ x: physical.left, y: physical.top });
    const b = screen.screenToDipPoint({ x: physical.right - 1, y: physical.bottom - 1 });
    const display = screen.getDisplayNearestPoint(a);
    if (screen.getDisplayNearestPoint(b).id !== display.id || b.x <= a.x || b.y <= a.y) return undefined;
    return highlightGeometry({ x: a.x, y: a.y, width: b.x - a.x + 1, height: b.y - a.y + 1 }, display.bounds);
  }

  async function previewOwnedClick(id: string) {
    if (!currentThinkingTurn(id)) return;
    working = 'highlight';
    const abort = new AbortController();
    commandAbort = abort;
    const current = () => currentThinkingTurn(id) && deps.canStart();
    try {
      const button = await ownedClick.inspect(current, abort.signal);
      if (!currentThinkingTurn(id)) return;
      const bounds = button && highlightBounds(button);
      if (!button || !bounds || !current()) {
        nextTurn('Bring Yap Yap to the front with its Settings button visible, then try again.');
        return;
      }
      const pointed = await markup.highlight(bounds, () => !abort.signal.aborted && state?.id === id
        && Boolean(overlay?.isVisible()) && foregroundWindow() === button.hwnd, true);
      if (!currentThinkingTurn(id)) return;
      if (!pointed || !current() || foregroundWindow() !== button.hwnd) {
        nextTurn('Couldn’t verify the Settings button. Nothing was clicked.');
        return;
      }
      await activateOwnedClick(id, button);
    } catch {
      if (currentThinkingTurn(id)) nextTurn('Couldn’t verify the Settings button. Nothing was clicked.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  async function activateOwnedClick(id: string, button: DesktopAssistantOwnedButton) {
    working = 'diagnostic';
    const abort = new AbortController();
    commandAbort = abort;
    update({ id, phase: 'thinking', activity: 'opening', targetLabel: 'Yap Yap Settings' });
    const current = () => working === 'diagnostic' && currentThinkingTurn(id) && deps.canStart();
    try {
      const invoked = await ownedClick.activate(button, current, abort.signal);
      if (currentThinkingTurn(id)) nextTurn(invoked ? 'Opened Yap Yap Settings.' : 'The Settings target changed or couldn’t be activated. Try again.');
    } catch {
      if (currentThinkingTurn(id)) nextTurn('Couldn’t open Yap Yap Settings.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  /** With tasks possible, what isn't the exact name of a control goes to the owner, which still holds the speech. */
  async function previewControlClick(id: string, label: string, tasks: boolean) {
    const several = tasks && mayHoldSecondAction(label);
    const hwnd = foregroundWindow();
    if (!hwnd || hwnd === '0' || (overlay && hwnd === nativeWindowId(overlay.getNativeWindowHandle()))) {
      if (several) {
        // There was no window to check.
        askOwner(id, { several });
        return;
      }
      if (tasks) sendToOwner({ kind: 'discard-speech', id });
      nextTurn('Click the window with that control, then ask me again.');
      return;
    }
    working = 'highlight';
    const abort = new AbortController();
    commandAbort = abort;
    markup.close();
    const current = () => currentThinkingTurn(id) && deps.canStart();
    const sameWindow = () => !abort.signal.aborted && foregroundWindow() === hwnd;
    try {
      const checked = await controlClick.check(hwnd, label, current, abort.signal);
      if (!currentThinkingTurn(id)) return;
      const target = typeof checked === 'object' ? checked : undefined;
      if (!target && tasks && current()) {
        askOwner(id, several ? { several } : {});
        return;
      }
      if (tasks) sendToOwner({ kind: 'discard-speech', id });
      const geometry = target && highlightBounds(target);
      if (!target || !geometry) {
        nextTurn('I couldn’t find one visible button or link with that name. Try the label shown on screen.');
        return;
      }
      // The user named this control, so it is shown before it is clicked.
      const pointed = await markup.highlight(geometry, sameWindow, true);
      if (!currentThinkingTurn(id)) return;
      if (!pointed || !current() || !sameWindow()) {
        markup.close();
        nextTurn('Keep the window with that control in front, then try again. Nothing was clicked.');
        return;
      }
      await activateControlClick(id, target);
    } catch {
      if (currentThinkingTurn(id)) nextTurn('Couldn’t check that control. Nothing was clicked.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  async function activateControlClick(id: string, target: DesktopAssistantClickTarget) {
    working = 'diagnostic';
    const abort = new AbortController();
    commandAbort = abort;
    update({ id, phase: 'thinking', activity: 'running' });
    const current = () => working === 'diagnostic' && currentThinkingTurn(id) && deps.canStart();
    try {
      const clicked = await controlClick.activate(target, current, abort.signal);
      if (currentThinkingTurn(id)) {
        nextTurn(clicked ? `Clicked ${target.name}.` : `${target.name} moved, changed or lost focus, so I didn’t click it. Try again.`);
      }
    } catch {
      if (currentThinkingTurn(id)) nextTurn('Couldn’t click that. Nothing was changed.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  function ownWindow() {
    return overlay && !overlay.isDestroyed() ? nativeWindowId(overlay.getNativeWindowHandle()) : undefined;
  }

  /** The app the user was in before talking to the assistant, in case the panel has focus now. */
  function noteExternalWindow() {
    const hwnd = foregroundWindow();
    if (hwnd && hwnd !== '0' && hwnd !== ownWindow()) lastExternalWindow = hwnd;
  }

  function pickControl(id: string, request: string, controls: { title: string; names: string[]; kinds: string[] }) {
    return new Promise<string | undefined>(resolve => {
      const finish = (name?: string) => {
        if (controlPick?.id === id) controlPick = undefined;
        clearTimeout(timeout);
        resolve(name);
      };
      const timeout = setTimeout(() => finish(), 15_000);
      commandAbort?.signal.addEventListener('abort', () => finish(), { once: true });
      if (!session) { finish(); return; }
      controlPick = { id, names: new Set(controls.names), done: finish };
      sendToOwner({ kind: 'pick-control', id, session, request, window: controls.title, names: controls.names, kinds: controls.kinds });
    });
  }

  async function highlight(id: string, label: string) {
    const own = ownWindow();
    const front = foregroundWindow();
    const hwnd = front && front !== '0' && front !== own ? front : lastExternalWindow;
    if (!hwnd) {
      nextTurn('Open the window with that control, then ask me again. You can also mark it by hand.');
      return;
    }
    working = 'highlight';
    const abort = new AbortController();
    commandAbort = abort;
    markup.close();
    // The panel may take focus while you talk; the target app only must stay the one behind it.
    const sameWindow = () => {
      const now = foregroundWindow();
      return now === hwnd || (own !== undefined && now === own);
    };
    const request = turnRequest ?? label;
    try {
      let shown = label;
      let physical = await findDesktopAssistantHighlight(hwnd, label, abort.signal);
      if (!currentThinkingTurn(id)) return;
      let windowTitle = '';
      if (!physical) {
        // No control has that exact name: let the model pick from what the window shows ("the button that ends the call" → Disconnect).
        const controls = await listDesktopAssistantControls(hwnd, abort.signal);
        if (!currentThinkingTurn(id)) return;
        windowTitle = controls?.title ?? '';
        const picked = controls && await pickControl(id, request, controls);
        if (!currentThinkingTurn(id)) return;
        if (picked) {
          shown = picked;
          physical = await findDesktopAssistantHighlight(hwnd, picked, abort.signal);
          if (!currentThinkingTurn(id)) return;
        }
      }
      const bounds = physical && sameWindow() && highlightBounds(physical);
      if (bounds) {
        // The mark stays for a while with an X on it. It hides while another window is in front.
        const at = onDisplay(physical!);
        const shownOk = Boolean(at) && await blocks.show({ blocks: [], marks: [{ box: at! }], avoid: panelArea(), marked: watchWindow(hwnd), forMs: HIGHLIGHT_MS });
        if (!currentThinkingTurn(id)) return;
        const targetStillActive = sameWindow();
        const what = shown === label ? 'the control' : `“${shown}”`;
        // When nothing can be drawn on the screen, that can't be either.
        const beside: AgentView | 'panel' = shownOk ? { hwnd, notes: [{ text: '', near: physical! }], marks: [] } : 'panel';
        const several = physical!.matches > 1 ? ` There are ${physical!.matches} with that name; this is one of them.` : '';
        nextTurn(shownOk && targetStillActive
          ? `I highlighted ${what}.${several}`
          : targetStillActive
            ? 'Could not show the highlight. Try again, or choose Mark screen.'
            : 'Keep the target window active, then try highlighting again.', false, undefined, undefined, beside);
        return;
      }
      nextTurn(windowTitle
        ? `I couldn’t find that control in ${windowTitle}. Try the label shown on screen, or choose Mark screen.`
        : 'I couldn’t find one visible control with that name. Try the label shown on screen, or choose Mark screen.');
    } catch {
      if (currentThinkingTurn(id)) nextTurn('Couldn’t show the highlight. Try Mark screen to draw it yourself.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  /** Scrolling, tabs and going back need no AI. When it does not work out, the words are a request like any other. */
  async function doInstantly(id: string, order: InstantOrder, text: string) {
    working = 'instant';
    const done = await agentTask.instant(order);
    if (working !== 'instant' || !currentThinkingTurn(id)) return;
    working = undefined;
    if (!done) { follow(id, text); return; }
    instantly = { order, at: Date.now() };
    agentTask.dropAhead();
    sendToOwner({ kind: 'discard-speech', id });
    lastResult = written = undefined;
    nextTurn();
  }

  /** Raw speech is accepted only from the owner, never copied into an orb state or launch status. */
  function follow(id: string, text: string) {
    const request = desktopAssistantRequest(text);
    // It looks first, and works from what it sees. Only what never needs the screen has a shorter way.
    if (agentTask.sees() && looksFirst(request.kind)) { askOwner(id, { sees: true }); return; }
    agentTask.dropAhead();
    // What one click cannot do may be a task. The owner answers with a task, or with the offer to turn tasks on.
    const tasks = agentTask.known();
    const asTask = request.kind === 'click-unavailable' && 'task' in request && tasks;
    const oneButton = asTask && 'label' in request ? request.label : undefined;
    if (!asTask && !(request.kind === 'click' && tasks) && request.kind !== 'ask' && request.kind !== 'open-app' && request.kind !== 'app-query') {
      sendToOwner({ kind: 'discard-speech', id });
    }
    switch (request.kind) {
      case 'settings': void runDiagnostic(id, request.settings); break;
      case 'camera-permissions': void runDiagnostic(id, 'camera-settings',
        (request.enable ? 'Turn Camera access on. Then check the switch for the app you want to allow.'
          : 'Turn Camera access off to block it for the device, or turn off just the app you want to block.')); break;
      case 'diagnostic': diagnose(id, request.diagnostic); break;
      case 'app-query': void findInstalledApps(id, request.query); break;
      case 'open-target': void openCommand(id, request.command); break;
      case 'open-app': void openInstalledApp(id, request.name); break;
      case 'mark-screen': startDrawing(); break;
      case 'highlight': void highlight(id, request.label); break;
      case 'click': void previewControlClick(id, request.label, tasks); break;
      case 'click-own-settings': void previewOwnedClick(id); break;
      case 'click-unavailable': if (oneButton) void previewControlClick(id, oneButton, tasks); else if (asTask) askOwner(id, mayHoldSecondAction(text) ? { several: true } : {}); else nextTurn('I click one named button or link at a time, and never ones that delete, send, pay, install or sign in. Click it yourself, or name another control.'); break;
      case 'ask': askOwner(id); break;
    }
  }

  function askOwner(id: string, about: { appNotFound?: true; several?: true; sees?: true } = {}) {
    working = 'answering';
    timeWork();
    update({ id, phase: 'thinking', message: lastResult });
    sendToOwner({ kind: 'ask', id, ...about });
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
    if (request.kind === 'installed') { await answerInstalled(id, request.name); return; }
    if (request.kind === 'version') { await answerVersion(id, request.name); return; }
    if (request.kind === 'update') { await answerUpdate(id, request.name); return; }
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

  /** "Is Typeless installed?" from the local app list, matching names speech-to-text misheard. */
  async function answerInstalled(id: string, name: string) {
    const current = () => currentThinkingTurn(id);
    try {
      const [classic, registered] = await Promise.all([
        classicAppCatalog().eligibleLabels(current),
        readRegisteredDesktopAssistantApps(current),
      ]);
      if (!current()) return;
      const labels = [...classic.labels, ...registered.map(app => app.label)];
      const exact = labels.find(label => rankDesktopAssistantApp(label, name) === 0);
      const matches = exact ? [exact] : spokenAppMatches(labels, name);
      // No match may be a follow-up ("is the Nightly one installed?") or a tool without a Start menu entry:
      // the model has the conversation and can run a command to check.
      if (!matches.length) { askOwner(id); return; }
      sendToOwner({ kind: 'discard-speech', id });
      if (matches.length === 1) nextTurn(`Yes, ${matches[0]} is installed. Say “Open ${matches[0]}” to open it.`);
      else nextTurn(`I found ${matches.slice(0, 5).join(', ')}. Say “Open” and the name you want.`);
    } catch {
      if (current()) nextTurn('Couldn’t check the local app list.');
    }
  }

  /** "What version of Typeless do I have?" from Windows' list of installed programs, the one Settings → Apps shows. */
  async function answerVersion(id: string, name: string) {
    const current = () => currentThinkingTurn(id);
    try {
      const programs = await readInstalledPrograms(AbortSignal.timeout(22_000));
      if (!current()) return;
      const found = matchInstalledPrograms(programs, name);
      // "What version is the Nightly one?" names nothing installed by itself: the model has the conversation.
      if (!found.length) { askOwner(id); return; }
      sendToOwner({ kind: 'discard-speech', id });
      if (found.length === 1) nextTurn(`${plainProgramName(found[0])} ${found[0].version} is installed.`);
      else nextTurn(`Installed: ${found.slice(0, 4).map(program => `${program.name.includes(program.version) ? program.name : `${program.name} ${program.version}`}`).join('; ')}.`);
    } catch {
      if (current()) nextTurn('Couldn’t read the list of installed programs.');
    }
  }

  /**
   * "Is my Firefox up to date?": Yap Yap reads the installed version itself, then the model only looks up
   * the latest release and compares. Left to itself, a model guessed or made up the installed version.
   */
  async function answerUpdate(id: string, name: string) {
    const current = () => currentThinkingTurn(id);
    try {
      const programs = await readInstalledPrograms(AbortSignal.timeout(22_000));
      if (!current()) return;
      const found = matchInstalledPrograms(programs, name).slice(0, 4);
      if (!found.length) { askOwner(id); return; }
      sendToOwner({ kind: 'discard-speech', id });
      const installed = found.map(program => `${plainProgramName(program)} ${program.version}`);
      const fallback = `${installed.join('; ')} ${found.length > 1 ? 'are' : 'is'} installed. I couldn’t check the latest release.`;
      if (!turnRequest || !session) { nextTurn(fallback); return; }
      working = 'answering';
      update({ id, phase: 'thinking', activity: 'answering' });
      timeWork();
      sendToOwner({ kind: 'explain-command', id, session, request: turnRequest, fallback, more: false,
        steps: [{ command: 'Yap Yap read Windows’ list of installed programs', output: found.map(program => `${program.name}: ${program.version}`).join('\n') }] });
    } catch {
      if (current()) nextTurn('Couldn’t read the list of installed programs.');
    }
  }

  /** Only a background command waits for the user, and only when their setting says so. A Settings page just opens. */
  function diagnose(id: string, diagnostic: DesktopAssistantDiagnostic) {
    if (isDesktopAssistantSettings(diagnostic) || turnApproval !== 'ask') void runDiagnostic(id, diagnostic);
    else void confirmAloud(id, { diagnostic });
  }

  /** The prompt asks for read-only commands, but only code can be trusted to say when one is not. */
  const mayChange = (command: string) => !isReadOnlyDesktopAssistantCommand(command) || reachesAnotherComputer(command);

  /** What a question goes beside that is about nothing on the screen. */
  function listeningArea(): Rectangle | undefined {
    if (!overlay || overlay.isDestroyed()) return undefined;
    const { x, y, width, height } = overlay.getBounds();
    const size = { width: Math.min(width, LISTENING.width), height: Math.min(height, LISTENING.height) };
    return { x: Math.round(x + (width - size.width) / 2), y: y + height - size.height, ...size };
  }

  /** Writes the command on the screen and waits for a spoken yes. Only when that can't be shown, a card asks. */
  async function confirmAloud(id: string, action: ConfirmedAction) {
    if (!currentThinkingTurn(id)) return;
    working = undefined;
    const what = 'diagnostic' in action ? describeDesktopAssistantDiagnostic(action.diagnostic) : { title: 'Run this PowerShell command', command: action.shell };
    const question = `Shall I ${what.title.charAt(0).toLowerCase()}${what.title.slice(1)}?`;
    const warning = 'shell' in action && mayChange(action.shell) ? 'It may change your PC or send data off it. ' : '';
    const near = listeningArea();
    // "system.uptime" is Yap Yap's own name for a check, and tells nobody anything.
    const code = /^(?:system|audio)\./.test(what.command) ? undefined : what.command;
    const mine: NonNullable<typeof confirm> = { action, question: code ? `${question}\n${code}` : question };
    const shown = near !== undefined && await blocks.show({
      blocks: [{ title: question, ...(code ? { code } : {}), text: `${warning}Say yes or no.`, near, onDismiss: () => {
        if (confirm !== mine || !state) return;
        started = false;
        sendToOwner({ kind: 'pause', id: state.id });
        nextTurn('Not run.');
      } }],
      marks: [], avoid: [near],
    });
    if (!currentThinkingTurn(id) || working) return;
    if (!shown) { showActionPreview(id, action); return; }
    // Only now, so that nothing said before the command could be read counts as the yes.
    confirm = mine;
    clearTimeout(confirmTimer);
    // However often it listens again: a yes that comes much later may be from a call or a video.
    confirmTimer = setTimeout(() => {
      if (confirm !== mine || !state) return;
      started = false;
      sendToOwner({ kind: 'pause', id: state.id });
      blocks.clear();
      nextTurn('That question expired, so nothing was run. Ask again to run it.');
    }, DESKTOP_ASSISTANT_COMMAND_APPROVAL_MS);
    listenForYes();
  }

  /** Unlike a new turn, it leaves the request and its command alone. */
  function listenForYes(defer = false) {
    if (!confirm) return;
    started = false;
    working = undefined;
    rearming = defer;
    const id = randomUUID();
    // The answer comes in with this turn's id, and the command belongs to the turn it runs in.
    if (commandTurn) commandTurn.id = id;
    update({ id, phase: 'starting', message: confirm.question, onScreen: true });
    if (muted && !typing) openTyping(true);
    if (!defer) beginVisibleTurn();
    else sessionClock.retryAfterEmpty(() => {
      if (state?.id !== id) return;
      rearming = false;
      beginVisibleTurn();
    });
  }

  /**
   * What the user said to the command on the screen. False when it was neither yes nor no, so it is a new request.
   * `checked`: a model read it, because it is more than a plain yes or no. True when that is a yes.
   */
  function answeredAloud(id: string, msg: Extract<AssistantOwnerUpdate, { phase: 'transcribed' }>, checked?: boolean): boolean {
    const { action, question } = confirm!;
    const { text } = msg;
    const yes = checked ?? isSpokenYes(text);
    const no = !yes && (isSpokenNo(text) || isAgentStopWord(text) || isClearWord(text));
    if (!yes && !no && checked === undefined && !hasCondition(text)) {
      confirm!.reply = { id, msg };
      sendToOwner({ kind: 'check-answer', id, question, reply: text });
      return true;
    }
    confirm = undefined;
    blocks.clear();
    sessionClock.verifyActivity();
    if (yes || no) sendToOwner({ kind: 'discard-speech', id });
    if (yes && 'diagnostic' in action) void runDiagnostic(id, action.diagnostic);
    else if (yes && 'shell' in action) void runApprovedCommand(id, action.shell);
    else if (no) nextTurn('Not run.');
    else {
      // "Yes, but only in Downloads" makes sense only with what was asked.
      if (turnRequest && session) sendToOwner({ kind: 'remember', session, question: turnRequest.slice(0, 500), answer: `${question}\n(Not run. The next question is what the user said to it: a change to this command, such as another folder, or something new.)`.slice(0, DESKTOP_ASSISTANT_ANSWER_MAX) });
      commandTurn = undefined;
      turnRequest = undefined;
    }
    return yes || no;
  }

  function showActionPreview(id: string, action: ConfirmedAction) {
    if (!currentThinkingTurn(id)) return;
    working = undefined;
    const token = approval.issue(id, action, 'shell' in action ? DESKTOP_ASSISTANT_COMMAND_APPROVAL_MS : DESKTOP_ASSISTANT_APPROVAL_MS);
    if ('diagnostic' in action) {
      update({ id, phase: 'preview', token, ...describeDesktopAssistantDiagnostic(action.diagnostic) });
    } else {
      update({ id, phase: 'preview', token, title: 'Run this PowerShell command', command: action.shell, run: true,
        // The card warns that the command may change the PC or send data off it.
        ...(mayChange(action.shell) ? { changes: true as const } : {}) });
    }
  }

  function actOnPreview(id: string, token: unknown, accepted: boolean) {
    if (state?.id !== id || state.phase !== 'preview' || !overlay?.isVisible()) return;
    const action = approval.consume(id, token);
    if (!action) return;
    sessionClock.verifyActivity();
    if (!accepted) { nextTurn('Not run.'); return; }
    if ('diagnostic' in action) void runDiagnostic(id, action.diagnostic);
    else void runApprovedCommand(id, action.shell);
  }

  function acceptOffer(id: string, token: unknown) {
    if (!offered || offered.id !== id || offered.token !== token || !overlay?.isVisible()) return;
    const action = offered.action;
    offered = undefined;
    started = false;
    sendToOwner({ kind: 'pause', id });
    sessionClock.verifyActivity();
    void runDiagnostic(id, action, lastResult);
  }

  async function runDiagnostic(id: string, diagnostic: DesktopAssistantDiagnostic, advice?: string) {
    working = 'diagnostic';
    const abort = new AbortController();
    commandAbort = abort;
    update(isDesktopAssistantSettings(diagnostic)
      ? { id, phase: 'thinking', activity: 'opening', targetLabel: desktopAssistantSettingsPage(diagnostic).label, message: advice }
      : { id, phase: 'thinking', activity: 'running' });
    const current = () => working === 'diagnostic' && currentThinkingTurn(id);
    try {
      const result = await runDesktopAssistantDiagnostic(diagnostic, current, {
        openSettings: page => {
          if (!current() || !deps.canStart()) throw new Error('Could not switch to Settings');
          return shell.openExternal(page);
        },
        muteOutput: (muted, stillCurrent) => setAssistantOutputMute(muted, () => stillCurrent() && deps.canStart()),
      }, abort.signal);
      if (current()) {
        const message = advice && result.ok ? advice : [result.message, advice].filter(Boolean).join('\n\n');
        nextTurn(message.slice(0, DESKTOP_ASSISTANT_ANSWER_MAX));
      }
    } catch {
      if (current()) nextTurn('Windows couldn’t run that command.');
    } finally {
      if (commandAbort === abort) commandAbort = undefined;
    }
  }

  function currentCommandTurn(id: string) {
    return commandTurn?.id === id && commandTurn.session === session && started && overlay?.isVisible()
      ? commandTurn : undefined;
  }

  function commandAttemptKey(command: string) {
    // PowerShell ignores case and spacing outside quotes, so "GET-date" repeats "Get-Date"; text inside
    // quotes is a path or value and stays exact. Only used to spot repeats, never to run or approve.
    return command.trim().split(/('(?:[^']|'')*'|"[^"]*")/).map((part, index) => index % 2 ? part
      : part.replace(/\s+/g, ' ').replace(/ *\| */g, ' | ').replace(/ *, */g, ',').toLowerCase()).join('');
  }

  function canAttemptCommand(turn: CommandTurn, command: string) {
    const limited = turn.attempts.size >= DESKTOP_ASSISTANT_COMMAND_STEPS;
    if (!limited && !turn.attempts.has(commandAttemptKey(command))) return true;
    const reason = limited ? 'Reached the four-command limit for this request.' : 'I already tried that command for this request.';
    nextTurn([reason, turn.lastResult].filter(Boolean).join('\n\n').slice(0, DESKTOP_ASSISTANT_ANSWER_MAX));
    return false;
  }

  /** `vetted`: a run without asking, which the shell re-checks as read-only and runs with system modules only. */
  async function runApprovedCommand(id: string, command: string, vetted = false) {
    const turn = currentCommandTurn(id);
    if (!turn || !canAttemptCommand(turn, command)) return;
    // Spend the attempt before dispatch. Failed, timed-out and aborted executions aren't free retries.
    turn.attempts.add(commandAttemptKey(command));
    working = 'command';
    const abort = new AbortController();
    commandAbort = abort;
    update({ id, phase: 'thinking', activity: 'running', targetLabel: command.replace(/\s+/g, ' ').slice(0, 48) + (command.length > 48 ? '…' : '') });
    const current = () => working === 'command' && currentThinkingTurn(id) && currentCommandTurn(id) === turn && !abort.signal.aborted;
    try {
      const result = vetted
        ? await runDesktopAssistantCommand(command, abort.signal, { vettedOnly: true })
        : await runDesktopAssistantCommand(command, abort.signal);
      if (!current()) return;
      const fallback = describeDesktopAssistantCommandResult(result);
      turn.lastResult = fallback;
      // The output answers the question the user asked ("Is Firefox installed?"), not the raw listing.
      working = 'answering';
      update({ id, phase: 'thinking', activity: 'answering' });
      const output = (result.timedOut ? '[stopped after 40 seconds]\n' : '') + (result.exitCode ? `[exit code ${result.exitCode}]\n` : '')
        + result.output.slice(0, 8_000) + (result.truncated || result.output.length > 8_000 ? '\n[output cut off]' : '');
      // Earlier outputs are shortened: the model needs to know what was tried, not every line it printed.
      turn.steps = [...turn.steps.map(step => ({ command: step.command, output: step.output.slice(0, 2_000) })), { command, output }];
      timeWork();
      sendToOwner({ kind: 'explain-command', id, session: turn.session, request: turn.request, steps: turn.steps, fallback,
        more: turn.attempts.size < DESKTOP_ASSISTANT_COMMAND_STEPS });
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

  type AppLookup = { resolved: ResolvedApp } | { message: string } | { missing: true } | { failed: true };

  async function lookUpApp(name: string, current: () => boolean, canLaunch: () => boolean): Promise<AppLookup | undefined> {
    const [registered, classic] = await Promise.all([
      readRegisteredDesktopAssistantApps(current),
      classicAppCatalog().prepareOpen(name, canLaunch),
    ]);
    if (!current()) return undefined;
    const wanted = appLabelKey(name);
    const exact = [...new Map(registered.filter(candidate => appLabelKey(candidate.label) === wanted)
      .map(candidate => [candidate.aumid.toLowerCase(), candidate])).values()];
    if (exact.length > 1 || classic.status === 'ambiguous' || (exact.length && classic.status === 'ready')) {
      return { message: 'Several apps share that name. Say a distinct Start menu name.' };
    }
    if (exact.length && classic.status !== 'not-found') return { message: 'Couldn’t verify a unique app. Nothing opened.' };
    const packaged = exact[0];
    if (packaged) return { resolved: { label: packaged.label, launch: () => activateRegisteredDesktopAssistantApp(packaged, canLaunch) } };
    if (classic.status === 'ready') return { resolved: classic };
    return classic.status === 'not-found' ? { missing: true } : { failed: true };
  }

  async function openInstalledApp(id: string, name: string, review = false) {
    const several = agentTask.known() && mayHoldSecondAction(name);
    if (!currentThinkingTurn(id) || (review ? working !== 'answering' : Boolean(working))) return;
    working = 'opening';
    update({ phase: 'thinking', id, activity: 'opening', message: lastResult });
    const current = () => currentThinkingTurn(id);
    const canLaunch = () => Boolean(current()) && deps.canStart();
    try {
      let found = await lookUpApp(name, current, canLaunch);
      if (!found) return;
      // Only an app with exactly that name is opened: a similar one would open and drop the rest of the request.
      // When the name came from the owner itself, it is not asked again.
      if (several && !review && !('resolved' in found) && !('message' in found)) { askOwner(id, { several }); return; }
      if ('missing' in found && !several) {
        // Not an exact Start menu name: match it against the installed names ("comet browser" → Comet).
        const [classic, registered] = await Promise.all([
          classicAppCatalog().eligibleLabels(current),
          readRegisteredDesktopAssistantApps(current),
        ]);
        if (!current()) return;
        const matches = spokenAppMatches([...classic.labels, ...registered.map(app => app.label)], name);
        if (matches.length === 1) {
          found = await lookUpApp(matches[0], current, canLaunch);
          if (!found) return;
        } else if (matches.length > 1) {
          sendToOwner({ kind: 'discard-speech', id });
          nextTurn(`Which one: ${matches.slice(0, 5).join(', ')}? Say “Open” and its name.`);
          return;
        }
      }
      if ('resolved' in found) {
        sendToOwner({ kind: 'discard-speech', id });
        await launchResolvedApp(id, found.resolved);
      } else if ('message' in found) {
        nextTurn(found.message);
      } else if ('missing' in found && !review) {
        // Let the model correct a nickname or misspelling ("vs code"); its suggestion is checked and reviewed.
        askOwner(id, { appNotFound: true });
      } else if ('missing' in found) {
        sendToOwner({ kind: 'discard-speech', id });
        nextTurn(`I couldn’t find an installed app called “${name}”. Say “list my apps” to see what I can open.`);
      } else {
        nextTurn('Couldn’t check installed apps. Try again.');
      }
    } catch {
      if (current() && several && !review) askOwner(id, { several });
      else if (current()) nextTurn('Could not check installed apps. Try again.');
    }
  }

  function handleUpdate(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const msg = value as AssistantOwnerUpdate;
    if (msg.phase === 'agent-setting') { setPointerSpeed(msg.pointerSpeed); agentTask.ownerSetting(msg); return; }
    if (msg.phase === 'agent-reply') { agentTask.reply(msg); return; }
    if (msg.phase === 'task-heard') { agentTask.heard(msg); return; }
    if (msg.phase === 'aside-sorted') { agentTask.sorted(msg); return; }
    if (msg.phase === 'aside-answered') { agentTask.answered(msg); return; }
    if (msg.phase === 'hearing') {
      hearing = msg.on === true;
      if (state?.phase === 'thinking') update(state);
      return;
    }
    if (!state || !started) return;
    if (msg.id !== state.id) return;
    if (msg.phase === 'speech' || msg.phase === 'quiet' || msg.phase === 'guess') {
      if (msg.phase === 'speech' && state.phase === 'listening') agentTask.speech();
      // An answer to a question, or a question about a marked area, needs no look at the screen.
      if (!session || working || attachment || agentTask.active() || !agentTask.sees() || (state.phase !== 'listening' && state.phase !== 'thinking') || turnRequest) return;
      if (msg.phase === 'speech') agentTask.lookAhead(state.id);
      else if (msg.phase === 'quiet') agentTask.quiet(state.id);
      else if (typeof msg.text === 'string' && msg.text.length <= 1000 && msg.text.trim() && looksFirst(desktopAssistantRequest(msg.text).kind)
        && !instantOrder(msg.text, instantly, Date.now())
        && !isClearWord(msg.text, !blocks.several()) && !(offered && YES_TO_OFFER.test(msg.text.trim()))) void agentTask.guess(state.id, session, msg.text.trim());
      return;
    }
    const id = state.id;
    if (regionAnswerId === id && msg.phase !== 'region-answered') return;
    if (msg.phase === 'image-target') {
      if (!attachment || (state.phase !== 'starting' && state.phase !== 'listening')) return;
      if (typeof msg.destination === 'string' && msg.destination.length > 0 && msg.destination.length <= 120) {
        attachment.destination = msg.destination;
        update({ ...state });
      } else {
        attachment = undefined;
        lastResult = typeof msg.reason === 'string' && msg.reason.length > 0 && msg.reason.length <= 240
          ? msg.reason : 'Choose an image model in Providers to ask about a screen area.';
        update({ ...state, attachment: undefined, message: lastResult });
      }
      return;
    }
    if (msg.phase === 'region-answered' && regionAnswerId === id && state.phase === 'thinking'
      && typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length <= DESKTOP_ASSISTANT_ANSWER_MAX) {
      nextTurn(msg.text);
      return;
    }
    if (agentTask.asking() && state.phase === 'thinking') {
      // The words answer the task's question, so no shortcut or command is looked for in them.
      if (msg.phase === 'transcribed' && typeof msg.text === 'string' && msg.text.length <= 1000 && msg.text.trim()) {
        sendToOwner({ kind: 'discard-speech', id });
        if (blocks.visible() && isClearWord(msg.text, true)) {
          blocks.clear();
          asked = { ...asked, goal: WAITING };
          listenForTask(lastResult ?? '');
          return;
        }
        working = 'agent';
        agentTask.answer(msg.text.trim());
        return;
      }
      if (msg.phase === 'empty-turn' || msg.phase === 'too-long') {
        if (agentTask.heardNothing()) listenForTask(lastResult ?? '', msg.phase === 'empty-turn');
        return;
      }
    }
    if (msg.phase === 'answer-checked') {
      const reply = confirm?.reply;
      if (reply?.id !== id || working || state.phase !== 'thinking') return;
      if (!answeredAloud(id, reply.msg, msg.yes === true)) handleUpdate(reply.msg);
      return;
    }
    if (confirm && !working && state.phase === 'thinking') {
      if (confirm.reply?.id === id) return;
      if (msg.phase === 'transcribed' && typeof msg.text === 'string' && msg.text.length <= 1000 && msg.text.trim()) {
        if (answeredAloud(id, msg)) return;
      } else if (msg.phase === 'empty-turn' || msg.phase === 'too-long') {
        listenForYes(msg.phase === 'empty-turn');
        return;
      }
    }
    if (msg.phase === 'level') {
      if (state.phase === 'listening' && overlay?.isVisible() && Number.isFinite(msg.level) && msg.level >= 0 && msg.level <= 1) {
        overlay.webContents.send('desktop-assistant:level', { id, level: msg.level });
      }
    } else if (msg.phase === 'listening' && state.phase === 'starting') {
      update({ phase: 'listening', id, message: state.message, offer: state.offer, ...(state.goal ? { goal: state.goal } : {}), ...(state.onScreen ? { onScreen: state.onScreen } : {}) });
    } else if (msg.phase === 'thinking' && state.phase === 'listening') {
      if (agentTask.asking()) agentTask.transcribing();
      else update({ phase: 'thinking', id, message: lastResult });
    } else if (msg.phase === 'error' && !working && (state.phase === 'starting' || state.phase === 'listening' || state.phase === 'thinking')
      && Object.hasOwn(errors, msg.code)) {
      stopCapture();
      update({ phase: 'error', id, message: errors[msg.code] });
    } else if (msg.phase === 'empty-turn' && state.phase === 'thinking' && !working) {
      nextTurn(undefined, true, offered?.action);
    } else if (msg.phase === 'too-long' && state.phase === 'thinking' && !working) {
      sessionClock.verifyActivity();
      nextTurn('Try a shorter request.');
    } else if (msg.phase === 'transcribed' && state.phase === 'thinking' && !working && session && !currentCommandTurn(id)
      && typeof msg.text === 'string' && msg.text.length <= 1000 && msg.text.trim()) {
      sessionClock.verifyActivity();
      timeWork();
      // "Clear it" after an answer about the Recycle Bin is a request, so with one text on the screen only the plain order counts.
      if (blocks.several() ? isClearWord(msg.text) : lastResult && isClearWord(msg.text, true)) {
        sendToOwner({ kind: 'discard-speech', id });
        blocks.clear();
        lastResult = written = undefined;
        nextTurn();
        return;
      }
      // What is on the screen was about the request before this one.
      blocks.clear();
      turnRequest = msg.text.trim();
      turnApproval = isDesktopAssistantCommandApproval(msg.approval) ? msg.approval : 'ask';
      commandTurn = { id, session, request: turnRequest, attempts: new Set(), steps: [] };
      if (offered?.id === id && YES_TO_OFFER.test(msg.text.trim())) {
        acceptOffer(id, offered.token);
        return;
      }
      offered = undefined;
      // Speaking is the send: the question goes with the area shown on the panel, to the model named there.
      if (attachment?.destination && session) {
        const { png } = attachment;
        attachment = undefined;
        regionAnswerId = id;
        update({ phase: 'thinking', id, activity: 'answering' });
        sendToOwner({ kind: 'ask-region', id, session, question: msg.text.trim(), pngDataUrl: png });
        return;
      }
      const order = instantOrder(msg.text, instantly, Date.now());
      if (order && agentTask.known()) { void doInstantly(id, order, msg.text); return; }
      follow(id, msg.text);
    } else if (msg.phase === 'searching' && state.phase === 'thinking' && working === 'answering') {
      update({ phase: 'thinking', id, activity: 'searching', message: lastResult });
    } else if (msg.phase === 'propose-action' && state.phase === 'thinking' && working === 'answering'
      && isDesktopAssistantDiagnostic(msg.action)) {
      diagnose(id, msg.action);
    } else if (msg.phase === 'propose-app' && currentThinkingTurn(id) && working === 'answering') {
      const name = typeof msg.name === 'string' && parseDesktopAssistantAppName('open ' + msg.name);
      if (name) void openInstalledApp(id, name, true);
      else nextTurn('Which installed app should I open?');
    } else if (msg.phase === 'highlight' && currentThinkingTurn(id) && working === 'answering') {
      // The model named a control ("show me where reload is"); find it the same way as a spoken highlight.
      const label = desktopAssistantHighlightLabel(msg.label);
      if (label) void highlight(id, label);
      else nextTurn('Which control should I point to? Say its label, like “highlight the Reload button”.');
    } else if (msg.phase === 'picked-control' && controlPick?.id === id && working === 'highlight') {
      controlPick.done(typeof msg.name === 'string' && controlPick.names.has(msg.name) ? msg.name : undefined);
    } else if (msg.phase === 'propose-command' && currentThinkingTurn(id) && working === 'answering') {
      const command = desktopAssistantCommand(msg.command);
      const approval = isDesktopAssistantCommandApproval(msg.approval) ? msg.approval : 'ask';
      const turn = currentCommandTurn(id);
      if (!turn || (command && !canAttemptCommand(turn, command))) return;
      if (command && runsWithoutApproval(command, approval)) void runApprovedCommand(id, command, true);
      else if (command) void confirmAloud(id, { shell: command });
      else nextTurn('I couldn’t show that command clearly, so it won’t run. Ask for a shorter, plain command.');
    } else if (msg.phase === 'transcribed-more' && currentThinkingTurn(id) && working === 'answering' && turnRequest
      && typeof msg.text === 'string' && msg.text.length <= 1000 && msg.text.trim()) {
      // The user went on speaking, so the request is all of it.
      turnRequest = `${turnRequest} ${msg.text.trim()}`.slice(0, 1000);
      const turn = currentCommandTurn(id);
      if (turn) turn.request = turnRequest;
      timeWork();
    } else if (msg.phase === 'propose-task' && currentThinkingTurn(id) && working === 'answering' && turnRequest) {
      // The task is what the user said, never text from this message.
      agentTask.propose(msg, turnRequest);
      if (agentTask.active()) working = 'agent';
    } else if (msg.phase === 'mark-screen' && currentThinkingTurn(id) && working === 'answering') {
      startDrawing();
    } else if (msg.phase === 'answer-preview' && state.phase === 'thinking' && working === 'answering'
      && typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length <= DESKTOP_ASSISTANT_ANSWER_MAX) {
      write(msg.text, true);
      update({ phase: 'thinking', id, activity: 'answering', message: msg.text });
    } else if (msg.phase === 'answered' && state.phase === 'thinking' && working === 'answering'
      && typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length <= DESKTOP_ASSISTANT_ANSWER_MAX) {
      nextTurn(msg.text);
    } else if (msg.phase === 'offer' && state.phase === 'thinking' && working === 'answering'
      && isDesktopAssistantSettings(msg.action) && typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length <= DESKTOP_ASSISTANT_ANSWER_MAX) {
      nextTurn(msg.text, false, msg.action);
    }
  }

  /** The user starts a dictation, which is taking over: a running task stops first. Resolves when nothing of it is left. */
  async function stopForDictation(): Promise<boolean> {
    if (!agentTask.active()) return false;
    givingWay = true;
    try {
      agentTask.stop();
      await agentTask.settled();
    } finally { givingWay = false; }
    return true;
  }

  function install() {
    if (process.platform !== 'win32') return;
    markup.install();
    blocks.install();
    ipcMain.on('desktop-assistant:owner-ready', event => {
      if (!isOwnFrame(event, deps.owner())) return;
      const sender = event.sender;
      if (readyOwner === sender) return;
      agentTask.forgetOwner();
      readyOwner = sender;
      const lost = () => {
        if (readyOwner !== sender) return;
        readyOwner = undefined;
        sender.removeListener('destroyed', lost);
        sender.removeListener('render-process-gone', lost);
        sender.removeListener('did-start-navigation', navigating);
        close();
        agentTask.forgetOwner();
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
    ipcMain.handle('desktop-assistant:stop-for-dictation', event => isOwnFrame(event, deps.owner()) && stopForDictation());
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
    ipcMain.on('desktop-assistant:owner-update', (event, value: unknown) => {
      // Only a page that main watches for reloads may say that tasks are allowed.
      if (isOwnFrame(event, deps.owner()) && (event.sender === readyOwner || (value as AssistantOwnerUpdate | null)?.phase !== 'agent-setting')) handleUpdate(value);
    });
    ipcMain.on('desktop-assistant:control', (event, id: unknown, action: unknown, token: unknown) => {
      if (!isOwnFrame(event, overlay) || !state || id !== state.id) return;
      if (action === 'stop-task') agentTask.stop();
      else if (action === 'mute') toggleMute();
      else if (action === 'type-open') openTyping();
      else if (action === 'type-close') { if (typing) { closeTyping(); if (muted) update(state); else if (state.phase === 'thinking') update(state); else turnAgain(); } }
      else if (action === 'type') takeTyped(token);
      else if (action === 'cancel' || action === 'stop') { if (!agentTask.stop()) close(); }
      else if (action === 'accept-offer' && (state.phase === 'starting' || state.phase === 'listening')) acceptOffer(state.id, token);
      else if (action === 'drop-attachment' && attachment) {
        attachment = undefined;
        if (state.phase === 'starting' || state.phase === 'listening' || state.phase === 'thinking') update({ ...state, attachment: undefined });
      }
      else if (action === 'mark-screen' && (state.phase === 'starting' || state.phase === 'listening') && overlay?.isVisible() && !agentTask.active()) startDrawing();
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
      const rects = value.slice(0, 8).filter((rect): rect is HudHitRect => rect && typeof rect === 'object'
        && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite));
      hitRegions = hudWindowShape(rects, overlay.getContentBounds()).map(({ x, y, width, height }) => ({
        left: x, top: y, right: x + width, bottom: y + height,
      }));
      const orbBounds = rects[0];
      if (orbBounds && (orbBounds.left !== glassBounds?.left || orbBounds.top !== glassBounds.top
        || orbBounds.right !== glassBounds.right || orbBounds.bottom !== glassBounds.bottom)) {
        // A low panel has no orb during the offer. The glass then waits outside the window: a size of zero counts as a failure.
        glassBounds = orbBounds.right > orbBounds.left ? orbBounds : { left: -60, top: -60, right: 0, bottom: 0 };
        syncGlass();
      }
      syncMouse();
      if (mouseTimer === undefined) mouseTimer = setInterval(syncMouse, 32);
    });
    powerMonitor.on('suspend', close);
    powerMonitor.on('lock-screen', close);
    screen.on('display-metrics-changed', syncGlass);
    app.on('before-quit', close);
    process.on('exit', () => pointer.show(false));
    pointer.recover();
  }

  return {
    install, registerShortcut, close, isActive: () => Boolean(session),
    cancel: close,
    /** Ends a running task and leaves the session open. False when there was none. */
    stopTask: () => agentTask.stop(),
    stopForDictation,
    /** Resolves once no stopped click can still hold a mouse button. */
    inputSettled: agentInputSettled,
  };
}
