import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { DESKTOP_ASSISTANT_SHORTCUTS, isDesktopAssistantShortcut, type DesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';

const keysOf = (shortcut: string) => shortcut.replace('Control', 'Ctrl').split('+');

/** "Control+Shift+F10" as "Ctrl + Shift + F10". */
export const formatDesktopAssistantShortcut = (shortcut: string) => keysOf(shortcut).join(' + ');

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
        <label htmlFor="desktop-assistant-shortcut" className="text-[13.5px] font-medium text-[var(--text-primary)]">
          Desktop Assistant
        </label>
        <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
          Press to ask, open apps, or run commands.
        </p>
        {message && <p role="status" className="text-[12px] text-[var(--text-secondary)] mt-0.5">{message}</p>}
      </div>
      <div className="yy-shortcut-controls">
        <div className="yy-shortcut-field yy-shortcut-pick">
          <span className="yy-shortcut-edit" aria-hidden="true">
            {shortcut === 'off'
              ? <span className="yy-shortcut-hold">Off</span>
              : keysOf(shortcut).map(key => <span key={key} className="yy-keycap">{key}</span>)}
          </span>
          <ChevronDown size={15} aria-hidden="true" className="yy-shortcut-pick-chevron" />
          <select id="desktop-assistant-shortcut" value={shortcut}
            onChange={event => { if (isDesktopAssistantShortcut(event.target.value)) onChange(event.target.value); }}>
            {DESKTOP_ASSISTANT_SHORTCUTS.map(item => <option key={item} value={item}>{item === 'off' ? 'Off' : formatDesktopAssistantShortcut(item)}</option>)}
          </select>
        </div>
      </div>
    </div>
  );
}
