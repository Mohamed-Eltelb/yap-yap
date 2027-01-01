import { SELECTION_LIMIT, parseSelection } from './dictationContext';
import { isOwnMacApp } from './macDictationTarget';
import type { SelectedText } from './dictationContext';

export interface MacCopyDeps {
  frontmost: () => Promise<string | undefined>;
  readClipboard: () => Promise<string>;
  writeClipboard: (text: string) => Promise<void>;
  sendCopy: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

/**
 * Safari page text often has no AXSelectedText. Copy reads it, then the user's clipboard is put back.
 * The result is never editable: Copy does not identify a field that can be typed over.
 */
export async function copyMacSelectedText(deps: MacCopyDeps): Promise<SelectedText | undefined> {
  const app = await deps.frontmost();
  if (!app || isOwnMacApp(app)) return undefined;
  const previous = await deps.readClipboard();
  await deps.sendCopy();
  let copied = previous;
  for (let attempt = 0; attempt < 12; attempt++) {
    await deps.wait(25);
    copied = await deps.readClipboard();
    if (copied !== previous) break;
  }
  if (copied === previous) return undefined;
  try {
    return parseSelection({ text: copied.slice(0, SELECTION_LIMIT + 1), editable: false });
  } finally {
    if (await deps.readClipboard() === copied) await deps.writeClipboard(previous);
  }
}
