import { useEffect, useState } from 'react';
import { DESKTOP_ASSISTANT_SHORTCUTS, type DesktopAssistantShortcut } from '../../electron/desktopAssistantProtocol';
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
