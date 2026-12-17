import path from 'node:path';
import { app } from 'electron';
import type { HudHitRect } from './hudBounds';
import { nativeWindowId } from './windowFocus';

type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });
type NativeGlass = {
  set(windowId: bigint, left: number, top: number, size: number): number;
  clear(): void;
};

let nativeGlass: NativeGlass | null | undefined;

function loadGlass(): NativeGlass | null {
  if (nativeGlass !== undefined) return nativeGlass;
  nativeGlass = null;
  if (process.platform !== 'win32') return nativeGlass;

  try {
    const koffi = require('koffi') as Koffi;
    const directory = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'native', 'windows', 'build');
    const library = koffi.load(path.join(directory, 'yapyap-glass.dll'));
    nativeGlass = {
      set: library.func('int yapyap_set_assistant_glass(intptr_t window, double left, double top, double size)'),
      clear: library.func('void yapyap_clear_assistant_glass()'),
    };
  } catch {
    // The renderer's translucent glass is available without the Windows helper.
  }
  return nativeGlass;
}

export function setDesktopAssistantGlass(handle: Buffer, { left, top, right, bottom }: HudHitRect): boolean {
  const windowId = nativeWindowId(handle);
  if (!windowId) return false;
  return Boolean(loadGlass()?.set(BigInt(windowId), left, top, Math.min(right - left, bottom - top)));
}

export function clearDesktopAssistantGlass(): void {
  nativeGlass?.clear();
}
