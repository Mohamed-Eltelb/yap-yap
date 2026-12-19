// Esc cancels what Yap Yap is doing from anywhere, and is left alone the rest of the time.
export function createEscapeCancel(deps: {
  register(press: () => void): boolean;
  unregister(): void;
  hudStatus(): string | undefined;
  cancelHud(): void;
  assistant(): { isActive(): boolean; /** False when no task runs. */ stopTask(): boolean; cancel(): void };
}) {
  let registered = false;
  /** A task is pressing Esc in another app, so Yap Yap must not catch it. */
  let paused = false;
  // Esc also cancels a dictation still processing.
  const recording = () => ['recording', 'processing', 'transform-picker'].includes(deps.hudStatus() ?? '');

  function press() {
    if (recording()) { deps.cancelHud(); return; }
    const assistant = deps.assistant();
    // The first press ends only the task, the next one the session.
    if (assistant.isActive() && !assistant.stopTask()) assistant.cancel();
  }

  function sync() {
    const needed = !paused && (recording() || deps.assistant().isActive());
    if (needed === registered) return;
    if (needed) registered = deps.register(press);
    else {
      deps.unregister();
      registered = false;
    }
  }

  return {
    sync,
    pause(on: boolean) { paused = on; sync(); },
    /** Every shortcut was just unregistered, this one too. */
    released() { registered = false; },
  };
}
