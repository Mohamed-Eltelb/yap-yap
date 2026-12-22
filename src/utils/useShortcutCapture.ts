import { useEffect, useRef } from 'react';
import { addCapturedKey } from '../../electron/shortcutBindings';
import { formatKeyName } from './shortcutKeys';

/**
 * Records the next shortcut the user presses while `active`. Yap Yap's own shortcuts are off meanwhile, and on again by the
 * time `onCombo` is called, so that the new one can be registered at once.
 */
export function useShortcutCapture(active: boolean, { onCombo, onCancel, onCapturingChange }: {
  onCombo(combo: string[]): void; onCancel(): void; onCapturingChange?(capturing: boolean): void;
}) {
  const latest = useRef({ onCombo, onCancel, onCapturingChange });
  latest.current = { onCombo, onCancel, onCapturingChange };
  useEffect(() => {
    if (!active) return;
    let open = true;
    window.yapyap?.setShortcutEditorOpen?.(true);
    latest.current.onCapturingChange?.(true);
    const close = () => {
      if (!open) return;
      open = false;
      window.yapyap?.setShortcutEditorOpen?.(false);
      latest.current.onCapturingChange?.(false);
    };
    const pressed = new Map<string, number>();
    const mac = window.yapyap?.platform === 'darwin';
    const cancel = () => latest.current.onCancel();
    const keyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') { cancel(); return; }
      const name = mac && event.key === 'Meta' ? 'Ctrl' : mac && event.key === 'Control' ? 'Unsupported modifier' : formatKeyName(event);
      addCapturedKey(pressed, name, event.timeStamp);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (!pressed.size) return;
      event.preventDefault();
      event.stopPropagation();
      const combo = [...pressed.keys()];
      cancel();
      close();
      latest.current.onCombo(combo);
    };
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('keyup', keyUp, true);
      window.removeEventListener('blur', cancel);
      close();
    };
  }, [active]);
}
