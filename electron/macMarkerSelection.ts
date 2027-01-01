import path from 'node:path';
import { parseSelection, type SelectedText } from './dictationContext';

// koffi ships CommonJS, but its types are marked as an ES module.
type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });

const BUFFER = 12_001;

/** Turns a native marker read into a read-only selection. Page text cannot be typed over. */
export function markerSelectionFromNative(read: () => string | null | undefined): SelectedText | undefined {
  const text = read();
  if (typeof text !== 'string') return undefined;
  const found = parseSelection({ text, editable: false });
  return found ? { ...found, editable: false } : undefined;
}

function libraryPath(): string {
  const { app } = require('electron') as typeof import('electron');
  return app.isPackaged
    ? path.join(process.resourcesPath, 'yapyap-ax.dylib')
    : path.join(app.getAppPath(), 'native/macos/build/yapyap-ax.dylib');
}

/** Safari page text selected in the frontmost app. Password fields are reported and never copied. */
export function readMacMarkerSelection(): { selection?: SelectedText; password: boolean } {
  if (process.platform !== 'darwin') return { password: false };
  try {
    const koffi = require('koffi') as Koffi;
    const lib = koffi.load(libraryPath());
    const read = lib.func('int yy_marker_selection(char *out, int outLen)') as (out: Buffer, outLen: number) => number;
    const buffer = Buffer.alloc(BUFFER);
    const written = read(buffer, BUFFER);
    if (written < 0) return { password: true };
    return {
      selection: markerSelectionFromNative(() => written > 0 ? buffer.toString('utf8', 0, written) : undefined),
      password: false,
    };
  } catch {
    return { password: false };
  }
}
