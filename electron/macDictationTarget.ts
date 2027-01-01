/** Apps that must not become the paste target after a HUD click. */
const OWN_APPS = new Set(['Electron', 'Yap Yap']);

export function isOwnMacApp(name: string | undefined): boolean {
  return Boolean(name && OWN_APPS.has(name));
}

/** Keep the app that was frontmost when dictation started, unless that app is Yap Yap itself. */
export function rememberMacDictationTarget(frontmost: string | undefined, current?: string): string | undefined {
  if (!frontmost || isOwnMacApp(frontmost)) return current;
  return frontmost;
}

export function shouldRestoreMacDictationTarget(frontmost: string | undefined, target: string | undefined): boolean {
  return Boolean(target && isOwnMacApp(frontmost) && !isOwnMacApp(target));
}
