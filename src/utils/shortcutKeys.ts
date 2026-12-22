// The US-layout character of each punctuation key, the name the key hook knows it by.
const punctuationCodes: Record<string, string> = {
  Semicolon: ';', Equal: '=', Comma: ',', Minus: '-', Period: '.', Slash: '/', Backquote: '`',
  BracketLeft: '[', BracketRight: ']', Backslash: '\\', Quote: "'",
};

export function formatKeyName(event: KeyboardEvent, platform = typeof window === 'undefined' ? undefined : window.yapyap?.platform): string {
  const mac = platform === 'darwin';
  // Only a Mac's own key hook can see Fn; elsewhere a recorded Fn would never fire.
  if (mac && (event.key === 'Fn' || event.code === 'Fn')) return 'Fn';
  if (event.code === 'AltRight') return 'Right Alt';
  if (event.code === 'AltLeft') return 'Left Alt';
  if (event.code === 'ShiftRight') return 'Right Shift';
  if (event.code === 'ShiftLeft') return 'Left Shift';
  if (event.code === 'ControlRight') return 'Right Ctrl';
  if (event.code === 'ControlLeft') return 'Left Ctrl';
  if (event.code === 'Space') return 'Space';
  if (event.code.startsWith('Key')) return event.code.slice(3);
  if (event.code.startsWith('Digit')) return event.code.slice(5);
  // Option turns these into other characters on a Mac (Option + = types ≠).
  if (mac && event.altKey && Object.hasOwn(punctuationCodes, event.code)) return punctuationCodes[event.code];
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

const macKeyNames: Record<string, string> = {
  'Right Alt': 'Right Option', 'Left Alt': 'Left Option', Alt: 'Option',
  'Right Ctrl': 'Right Control', 'Left Ctrl': 'Left Control', Ctrl: 'Control', Control: 'Control',
  Meta: 'Command', Cmd: 'Command', Command: 'Command',
  'Right Meta': 'Right Command', 'Left Meta': 'Left Command',
};

/** How a saved key is named on this platform. Saved shortcuts keep their stored names. */
export function displayKey(key: string, platform = typeof window === 'undefined' ? undefined : window.yapyap?.platform): string {
  return platform === 'darwin' ? macKeyNames[key] ?? key : key;
}

/** A saved combo as the user reads it, such as "Right Option + Space" on a Mac. */
export function displayCombo(combo: string[], platform?: string): string {
  return combo.map((key) => displayKey(key, platform)).join(' + ');
}
