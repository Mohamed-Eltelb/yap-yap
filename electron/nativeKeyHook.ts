import path from 'node:path';
import { app } from 'electron';

// koffi ships CommonJS, but its types are marked as an ES module.
type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });

// Yap Yap's own keyboard hook: native/windows/keyhook.cpp on Windows, native/macos/keyhook.c
// on macOS. Unlike uiohook it can swallow keys, so other apps never see the key that starts
// Yap Yap's shortcuts (Right Alt on Windows, Fn on a Mac) and the keys pressed with it.
type Library = {
  start: (callback: unknown) => number;
  stop: () => void;
  setKeys: (leads: number[], leadCount: number, chords: number[], chordCount: number) => void;
  setMasks: (codes: number[], count: number) => void;
  /** macOS only: presses Command + V. */
  paste?: () => number;
  /** macOS only: reads and writes what the Globe key does on its own. */
  getFnUsage?: () => number;
  setFnUsage?: (usage: number) => number;
  // Registered once and never released: a call from an earlier start may still be on its way.
  callback: unknown;
};

/** Sent instead of a key when every key was released without Yap Yap seeing it. */
export const KEYS_RESET = -1;

/** True on the platforms that have Yap Yap's own hook. */
export const nativeKeyHookPlatform = process.platform === 'win32' || process.platform === 'darwin';

let library: Library | undefined;
let running = false;
let onKey: ((down: boolean, code: number, time: number) => void) | undefined;

function libraryPath(): string {
  const file = process.platform === 'darwin' ? 'yapyap-keys.dylib' : 'yapyap-keys.dll';
  const folder = process.platform === 'darwin' ? 'native/macos/build' : 'native/windows/build';
  return app.isPackaged
    ? path.join(process.resourcesPath, file)
    : path.join(app.getAppPath(), folder, file);
}

function load(): Library {
  if (library) return library;
  // Loaded here, inside the caller's try, so a missing native module falls back to uiohook.
  const koffi = require('koffi') as Koffi;
  const lib = koffi.load(libraryPath());
  const KeyCallback = koffi.proto('void YapYapKeyCallback(int down, int code, unsigned int time)');
  library = {
    start: lib.func('int yk_start(YapYapKeyCallback *cb)'),
    stop: lib.func('void yk_stop()'),
    setKeys: lib.func('void yk_set_keys(const int *leads, int leadCount, const int *chords, int chordCount)'),
    setMasks: lib.func('void yk_set_mask_keys(const int *codes, int count)'),
    ...(process.platform === 'darwin' ? {
      paste: lib.func('int yk_paste()'),
      getFnUsage: lib.func('int yk_get_fn_usage()'),
      setFnUsage: lib.func('int yk_set_fn_usage(int usage)'),
    } : {}),
    callback: koffi.register((down: number, code: number, time: number) => {
      if (running) onKey?.(down !== 0, code, time);
    }, koffi.pointer(KeyCallback)),
  };
  return library;
}

/**
 * Starts the hook; false when it cannot load or start, so the caller falls back to uiohook.
 * On a Mac it cannot start without the Accessibility permission.
 */
export function startNativeKeyHook(handler: (down: boolean, code: number, time: number) => void): boolean {
  if (running) return true;
  if (!nativeKeyHookPlatform) return false;
  try {
    const lib = load();
    onKey = handler;
    running = lib.start(lib.callback) === 1;
    return running;
  } catch (error) {
    console.warn('Yap Yap could not start its key hook', error);
    return false;
  }
}

/** Leads and chords are swallowed; masks get the menu mask key tapped when pressed with Alt or Win. */
export function setNativeSwallowedKeys({ leads, chords, masks }: { leads: number[]; chords: number[]; masks: number[] }): void {
  if (!running) return;
  library?.setKeys(leads, leads.length, chords, chords.length);
  library?.setMasks(masks, masks.length);
}

/**
 * macOS: presses Command + V through Yap Yap's own helper. False when it cannot (no helper or
 * no Accessibility), so the caller falls back to System Events.
 */
export function pasteWithNativeKeys(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    return load().paste?.() === 1;
  } catch (error) {
    console.warn('Yap Yap could not paste with its key helper', error);
    return false;
  }
}

/**
 * macOS: what the Globe key does on its own (see yk_get_fn_usage), or undefined without the
 * helper. -1 means the user never changed it.
 */
export function getGlobeKeyUsage(): number | undefined {
  if (process.platform !== 'darwin') return undefined;
  try {
    return load().getFnUsage?.();
  } catch (error) {
    console.warn('Yap Yap could not read the Globe key setting', error);
    return undefined;
  }
}

/** macOS: sets what the Globe key does on its own; a negative usage restores the default. */
export function setGlobeKeyUsage(usage: number): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    return load().setFnUsage?.(usage) === 1;
  } catch (error) {
    console.warn('Yap Yap could not change the Globe key setting', error);
    return false;
  }
}

export function stopNativeKeyHook(): void {
  if (!running) return;
  running = false;
  library?.stop();
}
