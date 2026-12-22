import { useEffect, useRef, useState } from 'react';
import { DESKTOP_ASSISTANT_SHORTCUTS, DESKTOP_ASSISTANT_WISHES_MAX, type DesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';
import { SelectMenu } from './SelectMenu';

/** "Control+Shift+F10" as ["Ctrl", "Shift", "F10"]. */
export const shortcutKeys = (shortcut: string) => shortcut.replace('Control', 'Ctrl').split('+');
const keysOf = shortcutKeys;

/** "Control+Shift+F10" as "Ctrl + Shift + F10". */
export const formatDesktopAssistantShortcut = (shortcut: string) => keysOf(shortcut).join(' + ');

// The field shows keycaps like the other shortcut rows; the open menu lists the keys as quieter text.
const shortcutOptions = DESKTOP_ASSISTANT_SHORTCUTS.map(item => item === 'off'
  ? { value: item, label: 'Off', display: <span className="yy-shortcut-off">Off</span>, menuDisplay: <span className="yy-shortcut-option">Off</span> }
  : {
    value: item,
    label: formatDesktopAssistantShortcut(item),
    display: <span className="yy-shortcut-keys">{keysOf(item).map(key => <span key={key} className="yy-keycap">{key}</span>)}</span>,
    menuDisplay: (
      <span className="yy-shortcut-option">
        {keysOf(item).map((key, index) => <span key={key}>{index > 0 && <span className="yy-shortcut-plus">+</span>}{key}</span>)}
      </span>
    ),
  });

/**
 * The Desktop Assistant's row in the Shortcuts section. It looks like the other shortcut rows,
 * but picks from the shortcuts the assistant can register instead of recording keys.
 */
export function DesktopAssistantSetting({ shortcut, onChange }: { shortcut: DesktopAssistantShortcut; onChange: (item: DesktopAssistantShortcut) => void }) {
  const api = window.yapyap?.desktopAssistant;
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.configure(shortcut).then(ok => {
      if (current) setMessage(ok ? '' : 'That shortcut is unavailable. Pick another, or use Ask assistant in the sidebar.');
    }).catch(() => { if (current) setMessage('Could not register the shortcut.'); });
    return () => { current = false; };
  }, [api, shortcut]);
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
        <SelectMenu<DesktopAssistantShortcut>
          id="desktop-assistant-shortcut"
          label="Desktop Assistant shortcut"
          className="yy-shortcut-select"
          value={shortcut}
          options={shortcutOptions}
          onChange={onChange}
        />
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
