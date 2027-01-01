/** Apps that must not become the paste target after a HUD click. */
const OWN_APPS = new Set(['Electron', 'Yap Yap']);

export function isOwnMacApp(name: string | undefined): boolean {
  return Boolean(name && OWN_APPS.has(name));
}

/** Remember the app that was frontmost when this dictation started. A Yap Yap session clears any earlier target. */
export function rememberMacDictationTarget(frontmost: string | undefined): string | undefined {
  if (!frontmost || isOwnMacApp(frontmost)) return undefined;
  return frontmost;
}

export function shouldRestoreMacDictationTarget(frontmost: string | undefined, target: string | undefined): boolean {
  return Boolean(target && isOwnMacApp(frontmost) && !isOwnMacApp(target));
}

/** Remember the destination when dictation or a transform starts, before a HUD click can focus Yap Yap. */
export function shouldRememberMacTarget(previous: string | undefined, next: string | undefined, transformName?: string): boolean {
  if (next === 'recording' && previous !== 'recording') return true;
  if (next === 'transform-picker' && previous !== 'transform-picker') return true;
  return next === 'processing' && Boolean(transformName) && previous !== 'processing' && previous !== 'transform-picker';
}
