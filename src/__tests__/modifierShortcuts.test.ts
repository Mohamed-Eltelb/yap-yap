import { afterEach, describe, expect, it, vi } from 'vitest';

const hook = vi.hoisted(() => ({
  setKeys: vi.fn(),
  onEvent: undefined as ((down: boolean, code: number, time: number) => void) | undefined,
  KEYS_RESET: -1,
}));
vi.mock('uiohook-napi', async (importActual) => {
  const actual = await importActual<typeof import('uiohook-napi')>();
  return { ...actual, uIOhook: { on: vi.fn(), start: vi.fn(), stop: vi.fn(), keyTap: vi.fn() } };
});
vi.mock('../../electron/nativeKeyHook', () => ({
  KEYS_RESET: hook.KEYS_RESET,
  nativeKeyHookPlatform: true,
  startNativeKeyHook: (cb: (down: boolean, code: number, time: number) => void) => {
    hook.onEvent = cb;
    return true;
  },
  stopNativeKeyHook: vi.fn(),
  setNativeSwallowedKeys: hook.setKeys,
}));

describe.runIf(process.platform === 'win32')('Modifier shortcuts on Windows', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets the shortcut editor see Right Alt, then swallows it again', async () => {
    const { registerModifierShortcuts, setMenuMasking, stopModifierShortcuts, swallowsKeys } = await import('../../electron/modifierShortcuts');
    registerModifierShortcuts([{ combo: ['Right Alt'], trigger: vi.fn() }], { appStatus: () => 'idle', onPhase: vi.fn(), onStop: vi.fn(), onTogglePause: vi.fn() });
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [3640], chords: [], masks: [] });
    // Right Alt chords no longer need a global shortcut to keep them from apps.
    expect(swallowsKeys()).toBe(true);
    setMenuMasking(false);
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [], chords: [], masks: [] });
    setMenuMasking(true);
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [3640], chords: [], masks: [] });
    stopModifierShortcuts();
    expect(swallowsKeys()).toBe(false);
  });

  it('sends mask keys, and none while the editor is focused', async () => {
    const { registerModifierShortcuts, setMenuMasking, stopModifierShortcuts } = await import('../../electron/modifierShortcuts');
    registerModifierShortcuts([], { appStatus: () => 'idle', onPhase: vi.fn(), onStop: vi.fn(), onTogglePause: vi.fn() }, [['Left Alt', '/']]);
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [], chords: [], masks: [53] });
    setMenuMasking(false);
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [], chords: [], masks: [] });
    setMenuMasking(true);
    stopModifierShortcuts();
  });

  it('starts the hook for mask keys alone', async () => {
    const { registerModifierShortcuts, stopModifierShortcuts, swallowsKeys } = await import('../../electron/modifierShortcuts');
    registerModifierShortcuts([], { appStatus: () => 'idle', onPhase: vi.fn(), onStop: vi.fn(), onTogglePause: vi.fn() }, [['Left Alt', '/']]);
    expect(swallowsKeys()).toBe(true);
    stopModifierShortcuts();
    registerModifierShortcuts([], { appStatus: () => 'idle', onPhase: vi.fn(), onStop: vi.fn(), onTogglePause: vi.fn() }, [['Left Ctrl', 'K']]);
    expect(swallowsKeys()).toBe(false);
  });

  it('clears stuck keys and armed flow on resetModifierShortcuts (sleep/unlock)', async () => {
    const { registerModifierShortcuts, resetModifierShortcuts, stopModifierShortcuts } = await import('../../electron/modifierShortcuts');
    const trigger = vi.fn();
    const onPhase = vi.fn();
    registerModifierShortcuts([{ combo: ['Right Alt'], trigger }], {
      appStatus: () => 'idle',
      onPhase,
      onStop: vi.fn(),
      onTogglePause: vi.fn(),
    });

    // Right Alt goes down before lock/sleep and its key-up is dropped.
    hook.onEvent!(true, 3640, 100);
    expect(onPhase).toHaveBeenLastCalledWith('armed');

    resetModifierShortcuts();
    expect(onPhase).toHaveBeenLastCalledWith('closed');

    // A stray key-up after reset must not trigger the shortcut.
    hook.onEvent!(false, 3640, 200);
    expect(trigger).not.toHaveBeenCalled();

    // A fresh tap afterwards works normally.
    hook.onEvent!(true, 3640, 300);
    hook.onEvent!(false, 3640, 350);
    expect(trigger).toHaveBeenCalledTimes(1);

    stopModifierShortcuts();
  });

  it('cancels recording hold timers on resetModifierShortcuts and KEYS_RESET', async () => {
    vi.useFakeTimers();
    const { registerModifierShortcuts, resetModifierShortcuts, stopModifierShortcuts } = await import('../../electron/modifierShortcuts');
    const onStop = vi.fn();
    const onTogglePause = vi.fn();
    registerModifierShortcuts([{ combo: ['Right Alt'], trigger: vi.fn() }], {
      appStatus: () => 'recording',
      onPhase: vi.fn(),
      onStop,
      onTogglePause,
    });

    hook.onEvent!(true, 3640, 100);
    resetModifierShortcuts();
    vi.advanceTimersByTime(600);
    hook.onEvent!(false, 3640, 700);
    expect(onTogglePause).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();

    // Same recovery when the native hook itself emits KEYS_RESET.
    hook.onEvent!(true, 3640, 800);
    hook.onEvent!(false, hook.KEYS_RESET, 850);
    vi.advanceTimersByTime(600);
    hook.onEvent!(false, 3640, 1500);
    expect(onTogglePause).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();

    stopModifierShortcuts();
  });
});

describe('Fn shortcuts through Yap Yap\'s own hook', () => {
  const FN = 0x10000;
  const SPACE = 57;

  it('triggers Fn alone and Fn + Space, and swallows Fn and Space', async () => {
    const { registerModifierShortcuts, stopModifierShortcuts, swallowsKeys } = await import('../../electron/modifierShortcuts');
    const dictate = vi.fn();
    const ask = vi.fn();
    registerModifierShortcuts([{ combo: ['Fn'], trigger: dictate }, { combo: ['Fn', 'Space'], trigger: ask }],
      { appStatus: () => 'idle', onPhase: vi.fn(), onStop: vi.fn(), onTogglePause: vi.fn() });
    expect(swallowsKeys()).toBe(true);
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [FN], chords: [SPACE], masks: [] });

    hook.onEvent!(true, FN, 100);
    hook.onEvent!(false, FN, 150);
    expect(dictate).toHaveBeenCalledTimes(1);

    hook.onEvent!(true, FN, 300);
    hook.onEvent!(true, SPACE, 320);
    hook.onEvent!(false, SPACE, 360);
    hook.onEvent!(false, FN, 380);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(dictate).toHaveBeenCalledTimes(1);
    stopModifierShortcuts();
  });

  it('tells the shortcut editor about Fn, and swallows nothing while it records', async () => {
    const { registerModifierShortcuts, setMenuMasking, stopModifierShortcuts } = await import('../../electron/modifierShortcuts');
    const onEditorFnKey = vi.fn();
    const dictate = vi.fn();
    registerModifierShortcuts([{ combo: ['Fn'], trigger: dictate }],
      { appStatus: () => 'idle', onPhase: vi.fn(), onStop: vi.fn(), onTogglePause: vi.fn(), onEditorFnKey });
    setMenuMasking(false);
    expect(hook.setKeys).toHaveBeenLastCalledWith({ leads: [], chords: [], masks: [] });
    hook.onEvent!(true, FN, 100);
    hook.onEvent!(false, FN, 150);
    expect(onEditorFnKey.mock.calls).toEqual([[true], [false]]);
    expect(dictate).not.toHaveBeenCalled();
    setMenuMasking(true);
    hook.onEvent!(true, FN, 300);
    expect(onEditorFnKey).toHaveBeenCalledTimes(2);
    hook.onEvent!(false, FN, 350);
    stopModifierShortcuts();
  });
});
