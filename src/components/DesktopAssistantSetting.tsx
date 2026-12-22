import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { DESKTOP_ASSISTANT_WISHES_MAX, type DesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';
import { assistantAccelerator, assistantCombo } from '../../electron/shortcutBindings';
import { useShortcutCapture } from '../utils/useShortcutCapture';

/** "Control+Shift+F10" as ["Ctrl", "Shift", "F10"]. */
export const shortcutKeys = (shortcut: string) => assistantCombo(shortcut).map(key => (key === 'Meta' ? 'Win' : key));

const UNAVAILABLE = 'Another app uses this shortcut. Pick another, or use Ask assistant in the sidebar.';

/** The Desktop Assistant's row in the Shortcuts section, which records keys like the rows around it. */
export function DesktopAssistantSetting({ shortcut, onChange, isUsed, onCapturingChange, otherCapturing = false, onCapture }: {
  shortcut: DesktopAssistantShortcut; onChange: (item: DesktopAssistantShortcut) => void;
  /** Whether Yap Yap uses these keys for something else. */
  isUsed?: (combo: string[]) => boolean; onCapturingChange?: (capturing: boolean) => void;
  /** Only one row records at a time. */
  otherCapturing?: boolean; onCapture?: () => void;
}) {
  const api = window.yapyap?.desktopAssistant;
  const [message, setMessage] = useState('');
  const [capturing, setCapturing] = useState(false);
  const set = shortcut !== 'off';
  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.configure(shortcut).then(ok => {
      if (current) setMessage(ok ? '' : UNAVAILABLE);
    }).catch(() => { if (current) setMessage('Could not register the shortcut.'); });
    return () => { current = false; };
  }, [api, shortcut]);
  useEffect(() => { if (otherCapturing) setCapturing(false); }, [otherCapturing]);
  useShortcutCapture(capturing && !otherCapturing, {
    onCancel: () => setCapturing(false),
    onCapturingChange,
    onCombo: combo => {
      const next = assistantAccelerator(combo);
      if (!next) { setMessage('Use Ctrl, Shift or the left Alt with a letter, number, Space or function key. For example, Ctrl + Shift + Space.'); return; }
      if (isUsed?.(assistantCombo(next))) { setMessage('This shortcut is already in use.'); return; }
      // Kept only when Windows gives it to Yap Yap. Otherwise the one before goes on working.
      void api?.configure(next).then(ok => { if (ok) onChange(next); else setMessage(UNAVAILABLE); }).catch(() => setMessage('Could not register the shortcut.'));
    },
  });
  if (!api) return null;
  return (
    <div className="yy-shortcut-row">
      <div>
        <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
          Desktop Assistant
        </div>
        <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
          Press to ask or have something done. It sees the window in front and uses your mouse and keyboard.
        </p>
        {message && <p role="status" className="text-[12px] text-[var(--text-secondary)] mt-0.5">{message}</p>}
      </div>
      <div className="yy-shortcut-controls">
        <div className="yy-shortcut-field" data-capturing={capturing}>
          <button type="button" className="yy-shortcut-edit"
            aria-label={`Edit Desktop Assistant shortcut: ${capturing ? 'Press keys' : set ? shortcutKeys(shortcut).join(' + ') : 'none'}`}
            onClick={() => { setMessage(''); onCapture?.(); setCapturing(true); }}>
            {capturing ? <span role="status" className="yy-shortcut-prompt">Press keys…</span>
              : set ? shortcutKeys(shortcut).map(key => <span key={key} className="yy-keycap">{key}</span>)
                : <span className="yy-shortcut-hold">Set shortcut</span>}
          </button>
          {set && (
            <button type="button" className="yy-shortcut-remove" aria-label="Remove Desktop Assistant shortcut"
              onClick={() => { setCapturing(false); setMessage(''); onChange('off'); }}>
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** How the user likes things done, in their own words. Saved when they leave the field. */
export function DesktopAssistantInstructions({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => { const text = draft.trim(); setDraft(text); if (text !== value) onChange(text); };
  // Closing Settings with the keyboard leaves no field first.
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => latest.current(), []);
  return (
    <div className="py-2.5">
      <label htmlFor="desktop-assistant-instructions" className="text-[13.5px] font-medium text-[var(--text-primary)]">Assistant instructions</label>
      <p id="desktop-assistant-instructions-about" className="text-[12px] text-[var(--text-secondary)] mt-0.5 mb-2">
        What it should always know or prefer. It goes along with your requests, and never replaces your yes to something that matters.
      </p>
      <textarea
        id="desktop-assistant-instructions"
        aria-describedby="desktop-assistant-instructions-about"
        className="w-full resize-y px-3 py-2 rounded-xl bg-[var(--bg-input)] border border-[var(--border-strong)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--text-primary)]/15"
        rows={3}
        maxLength={DESKTOP_ASSISTANT_WISHES_MAX}
        dir="auto"
        value={draft}
        placeholder="Use Outlook for email. Open links in Firefox. Keep answers short."
        onChange={event => setDraft(event.target.value)}
        onBlur={save}
      />
    </div>
  );
}
