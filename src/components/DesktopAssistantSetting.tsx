import { useEffect, useState } from 'react';
import { DESKTOP_ASSISTANT_SHORTCUTS, isDesktopAssistantShortcut, type DesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';

/** The Desktop Assistant's row in the Shortcuts section. */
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
        <label htmlFor="desktop-assistant-shortcut" className="text-[13.5px] font-medium text-[var(--text-primary)]">
          Desktop Assistant
        </label>
        <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
          Ask a question, open an app or Windows Settings, or run a command. Suggested launches and commands show a review. Pause to send or press Esc to stop.
        </p>
        {message && <p role="status" className="text-[12px] text-[var(--text-secondary)] mt-0.5">{message}</p>}
      </div>
      <div className="yy-shortcut-controls">
        <select id="desktop-assistant-shortcut" value={shortcut}
          className="w-full rounded-md px-2 py-1.5 bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-subtle)]"
          onChange={event => { if (isDesktopAssistantShortcut(event.target.value)) onChange(event.target.value); }}>
          {DESKTOP_ASSISTANT_SHORTCUTS.map(item => <option key={item} value={item}>{item === 'off' ? 'Off' : item.replace('Control', 'Ctrl').split('+').join(' + ')}</option>)}
        </select>
      </div>
    </div>
  );
}
