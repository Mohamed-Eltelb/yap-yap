import { UiohookKey } from 'uiohook-napi';

/**
 * The Fn (Globe) key on a Mac, reported only by Yap Yap's own macOS hook (native/macos/keyhook.c,
 * FN_CODE). uiohook cannot see it, and no uiohook key uses this code.
 */
export const FN_KEY = 0x10000;

/** Keys that Yap Yap's own hook swallows when a shortcut starts with them. */
const leadKeys: number[] = [UiohookKey.AltRight, FN_KEY];

const menuKeys: number[] = [UiohookKey.Alt, UiohookKey.AltRight, UiohookKey.Meta, UiohookKey.MetaRight];

/**
 * Releasing Alt or the Windows key on its own opens the focused app's menu or
 * the Start menu. Tapping an unused key while they are held prevents that.
 */
export function needsMenuMask(pressed: ReadonlyMap<number, number>): boolean {
  return menuKeys.some((key) => pressed.has(key));
}

export function isMenuKey(keycode: number): boolean {
  return menuKeys.includes(keycode);
}

/** Windows sends a synthetic left Ctrl just before right Alt on AltGr layouts. */
function isAltGrCtrl(pressed: ReadonlyMap<number, number>, windows: boolean): boolean {
  const alt = pressed.get(UiohookKey.AltRight);
  const ctrl = pressed.get(UiohookKey.Ctrl);
  return windows && alt !== undefined && ctrl !== undefined && alt >= ctrl && alt - ctrl <= 15;
}

/**
 * True when the keys may still become a shortcut: its first key is down and every
 * pressed key belongs to it. Space or Shift alone must not count for Right Alt+Space.
 */
export function startsShortcut<T extends { keys: number[][] }>(
  bindings: T[],
  pressed: ReadonlyMap<number, number>,
  windows: boolean,
): boolean {
  const ignore = isAltGrCtrl(pressed, windows) ? UiohookKey.Ctrl : undefined;
  const keys = [...pressed.keys()].filter((key) => key !== ignore);
  return keys.length > 0 && bindings.some((binding) =>
    binding.keys[0]?.some((key) => pressed.has(key)) &&
    keys.every((key) => binding.keys.some((options) => options.includes(key))));
}

/**
 * The keys Yap Yap's own hook swallows: Right Alt or Fn when it starts a shortcut, and the
 * other keys of those shortcuts while it is held.
 */
export function swallowedKeys(bindings: { keys: number[][] }[]): { leads: number[]; chords: number[] } {
  const leads = new Set<number>();
  const chords = new Set<number>();
  for (const { keys } of bindings) {
    const lead = leadKeys.find((key) => keys[0]?.includes(key));
    if (lead === undefined) continue;
    leads.add(lead);
    for (const options of keys.slice(1)) for (const key of options) if (!leadKeys.includes(key)) chords.add(key);
  }
  return { leads: [...leads], chords: [...chords] };
}

const modifierKeys: number[] = [
  ...menuKeys, UiohookKey.Shift, UiohookKey.ShiftRight, UiohookKey.Ctrl, UiohookKey.CtrlRight,
];

/**
 * The keys after which Yap Yap's own Windows hook taps the mask key: the other keys of
 * shortcuts with Alt or the Windows key, which another app would see as a lone menu tap.
 */
export function maskKeys(combos: number[][][]): number[] {
  const keys = new Set<number>();
  for (const combo of combos) {
    if (!combo.some((options) => options.some(isMenuKey))) continue;
    for (const options of combo) for (const key of options) if (!modifierKeys.includes(key)) keys.add(key);
  }
  return [...keys];
}

export function matchShortcut<T extends { keys: number[][] }>(
  bindings: T[],
  pressed: ReadonlyMap<number, number>,
  windows: boolean,
): T | undefined {
  const matches = (keys: number[][], size: number, ignore?: number) =>
    keys.length === size &&
    keys.every((options) => options.some((key) => key !== ignore && pressed.has(key)));
  const exact = bindings.find(({ keys }) => matches(keys, pressed.size));
  if (exact || !windows) return exact;

  if (!isAltGrCtrl(pressed, windows)) return;
  return bindings.find(({ keys }) => matches(keys, pressed.size - 1, UiohookKey.Ctrl));
}
