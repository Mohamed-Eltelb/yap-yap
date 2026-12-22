// While Fn is a Yap Yap shortcut, macOS would still run the Globe key's own action (emoji
// picker, input source) on every press: swallowing Fn in the key hook does not stop it. So
// Yap Yap sets "Press Globe key to" to Do Nothing itself, like Wispr Flow, and puts the
// user's own setting back when Fn stops being a shortcut or Yap Yap quits.

/** "Press Globe key to" values: 0 is Do Nothing; -1 means never changed (Show Emoji & Symbols). */
const DO_NOTHING = 0;

export interface GlobeKeyDeps {
  /** The current setting, or undefined when Yap Yap's helper cannot read it. */
  get(): number | undefined;
  set(usage: number): boolean;
  /** The user's own setting saved on disk, so a crash cannot leave the Globe key disabled. */
  readBackup(): number | undefined;
  writeBackup(usage: number): void;
  clearBackup(): void;
}

/** Sets the Globe key to Do Nothing, first saving the user's setting unless it is already saved. */
export function takeOverGlobeKey(deps: GlobeKeyDeps): boolean {
  const current = deps.get();
  if (current === undefined) return false;
  // A backup left by a crashed run holds the user's setting while the live one is still our
  // Do Nothing. A live setting other than Do Nothing is the user's newest choice.
  if (current !== DO_NOTHING) deps.writeBackup(current);
  else if (deps.readBackup() === undefined) return true;
  return deps.set(DO_NOTHING);
}

/**
 * Puts back the setting saved by takeOverGlobeKey; nothing when there is none. A setting the
 * user changed since (it is no longer Do Nothing) is theirs, so it stays and the saved one goes.
 */
export function restoreGlobeKey(deps: GlobeKeyDeps): void {
  const original = deps.readBackup();
  if (original === undefined) return;
  const current = deps.get();
  if (current === undefined) return;
  if (current !== DO_NOTHING || deps.set(original)) deps.clearBackup();
}
