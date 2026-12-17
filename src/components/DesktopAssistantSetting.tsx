import { useEffect, useState } from 'react';
import { DESKTOP_ASSISTANT_SHORTCUTS, isDesktopAssistantShortcut, type DesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';

export function DesktopAssistantSetting({ shortcut, onChange }: { shortcut: DesktopAssistantShortcut; onChange: (item: DesktopAssistantShortcut) => void }) {
  const api = window.yapyap?.desktopAssistant;
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!api) return;
    let current = true;
    void api.configure(shortcut).then(ok => {
      if (current) setMessage(ok ? '' : 'That shortcut is unavailable. Pick another or use Start.');
    }).catch(() => { if (current) setMessage('Could not register the shortcut.'); });
    return () => { current = false; };
  }, [api, shortcut]);
  if (!api) return null;
  return (
    <div className="py-2.5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <label htmlFor="desktop-assistant-shortcut" className="text-[13.5px] font-medium text-[var(--text-primary)]">
          Desktop Assistant shortcut
        </label>
        <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
          Ask a question, follow up, open an app, or run a Windows command. Try “check memory” or “open sound settings.” Commands show a review before they run. Pause to send or press Esc to stop. Mic audio and questions use your configured providers.
        </p>
        {message && <p role="status" className="text-[12px] text-[var(--text-secondary)] mt-0.5">{message}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <select id="desktop-assistant-shortcut" value={shortcut}
          className="rounded-md px-2 py-1 bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-subtle)]"
          onChange={event => { if (isDesktopAssistantShortcut(event.target.value)) onChange(event.target.value); }}>
          {DESKTOP_ASSISTANT_SHORTCUTS.map(item => <option key={item} value={item}>{item === 'off' ? 'Off' : item.replace('Control', 'Ctrl')}</option>)}
        </select>
        <button type="button" className="rounded-md px-2 py-1 border border-[var(--border-subtle)] text-[var(--text-primary)]"
          onClick={() => void api.start().then(ok => { if (!ok) setMessage('Yap Yap is not ready. Try again in a moment.'); })
            .catch(() => setMessage('Could not start Desktop Assistant.'))}>
          Start
        </button>
      </div>
    </div>
  );
}
