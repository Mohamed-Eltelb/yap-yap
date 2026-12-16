import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';

export type MacAccessState = { accessibility: boolean; keyHook: boolean; globeKey: 'nothing' | 'other' };

/** What the Mac lets Yap Yap do, checked again every few seconds while `active`. Null off a Mac. */
export function useMacAccess(active: boolean): MacAccessState | null {
  const [access, setAccess] = useState<MacAccessState | null>(null);
  useEffect(() => {
    const api = window.yapyap?.macAccess;
    if (!active || window.yapyap?.platform !== 'darwin' || !api) return;
    let stopped = false;
    const read = () => void api.get().then((next) => { if (!stopped) setAccess(next); }).catch(() => undefined);
    read();
    // The user switches Yap Yap on in System Settings while this is open.
    const timer = window.setInterval(read, 2000);
    window.addEventListener('focus', read);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', read);
    };
  }, [active]);
  return access;
}

/** True when the shortcuts start with Fn, so the Globe key's own action matters. */
export function usesFn(shortcuts: string[][][]): boolean {
  return shortcuts.some((combos) => combos.some((combo) => combo.includes('Fn')));
}

/** The two Mac settings Yap Yap needs, each with a button to its page in System Settings. */
export function MacAccessList({ access, fn }: { access: MacAccessState; fn: boolean }) {
  const open = (pane: 'accessibility' | 'keyboard') => void window.yapyap?.macAccess?.open(pane);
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
    </ul>
  );
}
