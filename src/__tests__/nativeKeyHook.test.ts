import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => 'Z:/missing' } }));

describe('Native key hook loader', () => {
  it('falls back when the hook cannot load', async () => {
    const { startNativeKeyHook } = await import('../../electron/nativeKeyHook');
    expect(startNativeKeyHook(() => undefined)).toBe(false);
  });

  it('gives Fn a code no uiohook key uses', async () => {
    const { UiohookKey } = await import('uiohook-napi');
    const { FN_KEY } = await import('../../electron/shortcutMatch');
    expect(Object.values(UiohookKey)).not.toContain(FN_KEY);
  });
});
