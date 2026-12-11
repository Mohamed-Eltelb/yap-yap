export function formatKeyName(event: KeyboardEvent): string {
  if (event.code === 'AltRight') return 'Right Alt';
  if (event.code === 'AltLeft') return 'Left Alt';
  if (event.code === 'ShiftRight') return 'Right Shift';
  if (event.code === 'ShiftLeft') return 'Left Shift';
  if (event.code === 'ControlRight') return 'Right Ctrl';
  if (event.code === 'ControlLeft') return 'Left Ctrl';
  if (event.code === 'Space') return 'Space';
  if (event.code.startsWith('Key')) return event.code.slice(3);
  if (event.code.startsWith('Digit')) return event.code.slice(5);
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}
