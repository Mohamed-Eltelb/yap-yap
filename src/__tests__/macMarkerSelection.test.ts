import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { markerSelectionFromNative } from '../../electron/macMarkerSelection';

const dylib = path.resolve(__dirname, '../../native/macos/build/yapyap-ax.dylib');

describe('Mac marker selection', () => {
  it('returns read-only page text from the native marker read', () => {
    const read = vi.fn(() => 'Selectable paragraph for Yap Yap.');
    expect(markerSelectionFromNative(read)).toEqual({
      text: 'Selectable paragraph for Yap Yap.',
      truncated: false,
      editable: false,
    });
  });

  it('finds nothing when the native read is empty or a password field', () => {
    expect(markerSelectionFromNative(() => '')).toBeUndefined();
    expect(markerSelectionFromNative(() => undefined)).toBeUndefined();
    expect(markerSelectionFromNative(() => null)).toBeUndefined();
  });
});

describe.runIf(process.platform === 'darwin' && existsSync(dylib))('macOS marker helper', () => {
  it('exports the selection reader', async () => {
    const koffi = (await import('koffi')).default;
    const lib = koffi.load(dylib);
    expect(lib.func('int yy_marker_selection(char *out, int outLen)')).toBeTypeOf('function');
  });
});
