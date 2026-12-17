import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';

export type MacAccessState = { accessibility: boolean; keyHookFailed: boolean; globeKey: 'nothing' | 'other' };

/** True when the Mac still needs something from the user. */
export function macAccessMissing(access: MacAccessState, fn: boolean): boolean {
  return !access.accessibility || access.keyHookFailed || (fn && access.globeKey !== 'nothing');
}

/**
 * What the Mac lets Yap Yap do, checked when the window gains focus and every few seconds
 * while something is missing (the user switches Yap Yap on in System Settings). Null off a Mac.
 */
export function useMacAccess(active: boolean, fn: boolean): MacAccessState | null {
  const [access, setAccess] = useState<MacAccessState | null>(null);
  const missing = access ? macAccessMissing(access, fn) : true;
  useEffect(() => {
    const api = window.yapyap?.macAccess;
    if (!active || window.yapyap?.platform !== 'darwin' || !api) return;
    let stopped = false;
    const read = () => void api.get().then((next) => { if (!stopped) setAccess(next); }).catch(() => undefined);
    read();
    const timer = missing ? window.setInterval(read, 2000) : undefined;
    window.addEventListener('focus', read);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', read);
    };
  }, [active, missing]);
  return access;
}

/** True when the shortcuts start with Fn, so the Globe key's own action matters. */
export function usesFn(shortcuts: string[][][]): boolean {
  return shortcuts.some((combos) => combos.some((combo) => combo.includes('Fn')));
}

/** The two Mac settings Yap Yap needs, each with a button to its page in System Settings. */
export function MacAccessList({ access, fn, explainPrompts = false }: { access: MacAccessState; fn: boolean; explainPrompts?: boolean }) {
  const open = (pane: 'accessibility' | 'keyboard') => void window.yapyap?.macAccess?.open(pane);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState('');
  const restart = async () => {
    const api = window.yapyap?.macAccess;
    if (!api || restarting) return;
    setRestarting(true);
    setRestartError('');
    try {
      if (await api.restart()) return;
      setRestartError('Finish or cancel your dictation before restarting.');
    } catch {
      setRestartError('Could not restart Yap Yap.');
    }
    setRestarting(false);
  };
  return (
    <ul className="yy-mac-access">
      <li data-ok={access.accessibility || undefined}>
        <span className="yy-mac-access-mark" aria-hidden="true">{access.accessibility && <Check size={12} strokeWidth={3} />}</span>
        <span className="yy-mac-access-text">
          <strong>Accessibility</strong>
          <small>
            {access.accessibility
              ? 'Allowed. Your shortcut works in every app, and Yap Yap pastes for you.'
              : 'Lets your shortcut work in every app and Yap Yap paste for you. Switch on Yap Yap in the list. After an update, macOS may ask again: switch it off and on.'}
          </small>
        </span>
        {!access.accessibility && (
          <button type="button" className="yy-mac-access-open" onClick={() => open('accessibility')}>Open settings</button>
        )}
      </li>
      {access.keyHookFailed && (
        <li>
          <span className="yy-mac-access-mark" aria-hidden="true" />
          <span className="yy-mac-access-text">
            <strong>Shortcut keys</strong>
            <small>Yap Yap couldn’t start watching your shortcut keys yet. Restart it to finish.</small>
            {restartError && <small role="alert">{restartError}</small>}
          </span>
          <button type="button" className="yy-mac-access-open" disabled={restarting} onClick={() => void restart()}>Restart Yap Yap</button>
        </li>
      )}
      {fn && (
        <li data-ok={access.globeKey === 'nothing' || undefined}>
          <span className="yy-mac-access-mark" aria-hidden="true">{access.globeKey === 'nothing' && <Check size={12} strokeWidth={3} />}</span>
          <span className="yy-mac-access-text">
            <strong>Fn key</strong>
            <small>
              {access.globeKey === 'nothing'
                ? 'Set to Do Nothing, so Fn only starts Yap Yap.'
                : 'In Keyboard settings, set “Press 🌐 key to” to Do Nothing, so Fn doesn’t also open emoji or switch your language.'}
            </small>
          </span>
          {access.globeKey !== 'nothing' && (
            <button type="button" className="yy-mac-access-open" onClick={() => open('keyboard')}>Open settings</button>
          )}
        </li>
      )}
      {explainPrompts && (
        <li className="yy-mac-access-note">
          <span className="yy-mac-access-mark" aria-hidden="true" />
          <span className="yy-mac-access-text">
            <strong>Two more questions from macOS</strong>
            <small>
              The first time you dictate, macOS asks whether Yap Yap may control System Events, and
              once for each browser you dictate in. Allow them so Yap Yap can tell which app and
              website you’re writing in and match your style there. It never reads the page itself.
              If you don’t allow them, dictation and pasting still work.
            </small>
          </span>
        </li>
      )}
    </ul>
  );
}
