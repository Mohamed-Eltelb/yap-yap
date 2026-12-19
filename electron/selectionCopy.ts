// When an app does not share its selection through accessibility (Firefox, Zed, some Electron
// apps), the selection is copied with a simulated copy shortcut and the user's clipboard is put back.

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = (names: string[]) => new RegExp(`^(?:${names.map(escapeRegex).join('|')})$`, 'i');

/** Remote desktops and virtual machines pass the keys on to the other computer, maybe to a terminal. */
export const REMOTE_PROCESSES = [
  'mstsc', 'msrdc', 'vmconnect', 'vmware', 'vmplayer', 'virtualboxvm', 'teamviewer', 'anydesk', 'parsecd',
  'vncviewer', 'rustdesk',
];

/** Apps where no copy shortcut is safe, or where one copies something that was never selected. */
const NEVER_COPY = pattern([
  // Terminals whose copy keys are unknown or hijack Ctrl+C.
  'putty', 'wsl', 'bash',
  ...REMOTE_PROCESSES,
  // Python's IDLE stops the running code on Ctrl+C.
  'pythonw',
  // Something is always selected here: the active cell in Excel and WPS Spreadsheets (et), files in
  // File Explorer and on the desktop.
  'excel', 'et', 'explorer',
]);

/** Terminals that safely copy with Ctrl+Insert (never sending Ctrl+C / SIGINT). */
const INSERT_TERMINALS = ['windowsterminal', 'wt', 'openconsole', 'conhost', 'cmd', 'powershell', 'pwsh', 'mintty'];
/** Modern GPU/Electron terminals that copy a selection with Ctrl+Shift+C. */
const SHIFT_C_TERMINALS = ['wezterm-gui', 'alacritty', 'kitty', 'tabby', 'warp', 'hyper'];
/** Every terminal the copy code knows by name. */
export const TERMINAL_PROCESSES = [...INSERT_TERMINALS, ...SHIFT_C_TERMINALS];
const SHIFT_C_TERMINAL_COPY = pattern(SHIFT_C_TERMINALS);
const TERMINAL_COPY = pattern([...INSERT_TERMINALS, ...SHIFT_C_TERMINALS]);

export const JETBRAINS_IDES = [
  'idea64', 'pycharm64', 'webstorm64', 'goland64', 'rider64', 'clion64', 'phpstorm64', 'rubymine64',
  'datagrip64', 'rustrover64', 'studio64', 'aqua64', 'dataspell64', 'writerside64', 'mps64',
];

export const CODE_EDITORS = [
  'code', 'code - insiders', 'cursor', 'windsurf', 'antigravity', 'kiro', 'trae', 'void', 'positron',
  ...JETBRAINS_IDES, 'fleet', 'devenv', 'sublime_text', 'zed',
];

const COPY_WITH_INSERT = pattern([...INSERT_TERMINALS, ...CODE_EDITORS]);

export type CopyKeys = 'ctrl+c' | 'ctrl+insert' | 'ctrl+shift+c';
export type CopiedTextKind = 'selection' | 'implicit-line' | 'object' | 'unknown';
export interface CopiedSelection { text: string; kind: 'selection' | 'unknown'; usedFallback?: true }

export interface CopyPlan {
  keys: CopyKeys;
  /** Optional second shortcut for editor panes permitted by the Windows capture policy. */
  fallbackKeys?: CopyKeys;
}

export const isExcel = (processName: string) => /^excel(?:\.exe)?$/i.test(processName);

/** How to copy the selection in this app, or undefined when it must not be copied from. */
export function copyPlanFor(
  processName: string,
  excelInCellEdit = false,
  allowCtrlCFallback = false,
  inTerminal = false,
): CopyPlan | undefined {
  const name = processName.replace(/\.exe$/i, '');
  if (excelInCellEdit && isExcel(name)) return { keys: 'ctrl+c' };
  if (!name || NEVER_COPY.test(name)) return undefined;
  if (SHIFT_C_TERMINAL_COPY.test(name)) return { keys: 'ctrl+shift+c' };
  // Never send Ctrl+C into a terminal (dedicated or embedded in any app): it sends SIGINT.
  if (inTerminal) return { keys: 'ctrl+insert' };
  if (COPY_WITH_INSERT.test(name)) {
    const fallbackKeys = allowCtrlCFallback && !TERMINAL_COPY.test(name) ? 'ctrl+c' : undefined;
    return { keys: 'ctrl+insert', fallbackKeys };
  }
  return { keys: 'ctrl+c' };
}

export const mayCopySelection = (processName: string) => !!copyPlanFor(processName);

/** A Copy-backed rewrite needs an allowed target even when its editor is opaque to UIA. */
export function canReplaceCopiedSelection(
  processName: string,
  writableField: boolean | undefined,
  excelInCellEdit = false,
  inTerminal = false,
): boolean {
  const name = processName.replace(/\.exe$/i, '');
  if (!name || inTerminal || TERMINAL_COPY.test(name) || !copyPlanFor(name, excelInCellEdit)) return false;
  return writableField !== false;
}

/** Plain Copy output from an opaque control can be useful context, but doesn't identify an edit target. */
export function hasCopyRewriteEvidence(kind: CopiedSelection['kind'], writableField: boolean | undefined): boolean {
  return writableField === true || (writableField !== false && kind === 'selection');
}

export interface CopyDeps {
  foregroundWindow: () => unknown;
  modifiersDown: () => boolean;
  clipboardSequence: () => number;
  sendCopy: (keys: CopyKeys, sequence: number) => boolean | void;
  readCopied: () => Promise<string>;
  readCopiedKind?: () => Promise<CopiedTextKind>;
  /**
   * Saves the user's clipboard and returns how to put it back once the copy has been read. The
   * restore gets the copied text and the clipboard sequence it was read at, and must leave the
   * clipboard alone if either has changed since.
   */
  saveClipboard: () => Promise<(copied: string, copiedSequence: number) => Promise<void>>;
  wait: (ms: number) => Promise<void>;
}

async function trySendAndWait(
  window: unknown,
  deps: CopyDeps,
  keys: CopyKeys,
  timeoutMs: number,
  before: number,
): Promise<boolean> {
  if (deps.foregroundWindow() !== window || deps.modifiersDown() || deps.clipboardSequence() !== before) return false;
  if (deps.sendCopy(keys, before) === false) return false;
  for (let waited = 0; waited < timeoutMs; waited += 25) {
    await deps.wait(25);
    if (deps.clipboardSequence() !== before) return true;
  }
  return false;
}

/**
 * Copies the selection in the window that was in front when the shortcut was pressed. It waits
 * for the shortcut's keys to be released, since a copy shortcut sent with Alt or Win still held
 * would be a different shortcut, and gives up if the user moved to another window meanwhile.
 */
export async function copySelection(
  window: unknown,
  deps: CopyDeps,
  plan: CopyPlan = { keys: 'ctrl+c' },
  maxWaitMs = 30_000,
): Promise<CopiedSelection | undefined> {
  for (let waited = 0; deps.modifiersDown(); waited += 30) {
    if (waited >= maxWaitMs || deps.foregroundWindow() !== window) return undefined;
    await deps.wait(30);
  }
  if (deps.foregroundWindow() !== window) return undefined;

  const before = deps.clipboardSequence();
  const restore = await deps.saveClipboard();
  let changed = await trySendAndWait(window, deps, plan.keys, plan.fallbackKeys ? 280 : 500, before);
  const fallback = !changed && plan.fallbackKeys;
  if (fallback) {
    changed = await trySendAndWait(window, deps, fallback, 350, before);
  }
  if (!changed) return undefined;

  // Some apps write the clipboard in steps; let them finish.
  await deps.wait(30);
  const copiedSequence = deps.clipboardSequence();
  const text = await deps.readCopied();
  const kind = await deps.readCopiedKind?.() ?? 'unknown';
  if (deps.clipboardSequence() !== copiedSequence) return undefined;
  await restore(text, copiedSequence);
  if (!text.trim() || kind === 'implicit-line' || kind === 'object') return undefined;
  return { text, kind, ...(fallback ? { usedFallback: true } : {}) };
}
