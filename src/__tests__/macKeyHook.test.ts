import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The macOS key hook, compiled by `npm run build:keyhook:mac` (CI does this before the tests).
const dylib = path.resolve(__dirname, '../../native/macos/build/yapyap-keys.dylib');
const FN = 0x10000;
const SPACE = 57;
const A = 30;

describe.runIf(process.platform === 'darwin' && existsSync(dylib))('macOS key hook', () => {
  it('swallows Fn and the keys pressed with it, and each of their releases', async () => {
    const koffi = (await import('koffi')).default;
    const lib = koffi.load(dylib);
    const setKeys = lib.func('void yk_set_keys(const int *leads, int leadCount, const int *chords, int chordCount)');
    const event = lib.func('int yk_test_event(int down, int code)');
    const trusted = lib.func('int yk_trusted()');
    // Exported for pasting; not called, so the test never presses keys.
    expect(lib.func('int yk_paste()')).toBeTypeOf('function');
    // Reading the Globe key setting is harmless; writing it would change the runner's.
    expect(lib.func('int yk_set_fn_usage(int usage)')).toBeTypeOf('function');
    expect(lib.func('int yk_get_fn_usage()')()).toBeGreaterThanOrEqual(-1);
    // The private call that makes a new Globe key setting take effect; bound, never called.
    const carbon = koffi.load('/System/Library/Frameworks/Carbon.framework/Carbon');
    expect(carbon.func('void TISUpdateFnUsageType(int usage)')).toBeTypeOf('function');
    expect([0, 1]).toContain(trusted());

    setKeys([FN], 1, [SPACE], 1);
    // Space alone is typed.
    expect(event(1, SPACE)).toBe(0);
    expect(event(0, SPACE)).toBe(0);
    // Fn + Space is not, nor are their releases.
    expect(event(1, FN)).toBe(1);
    expect(event(1, SPACE)).toBe(1);
    expect(event(1, SPACE)).toBe(1); // a repeat
    expect(event(1, A)).toBe(0);
    expect(event(0, A)).toBe(0);
    expect(event(0, SPACE)).toBe(1);
    expect(event(0, FN)).toBe(1);
    expect(event(1, SPACE)).toBe(0);
    expect(event(0, SPACE)).toBe(0);
  });
});
