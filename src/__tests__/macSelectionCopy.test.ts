import { describe, expect, it, vi } from 'vitest';
import { copyMacSelectedText, type MacCopyDeps } from '../../electron/macSelectionCopy';

function desktop({ copied = 'Selectable paragraph for Yap Yap.', clipboard = 'user clipboard' } = {}) {
  let current = clipboard;
  const restored: string[] = [];
  const deps: MacCopyDeps = {
    frontmost: async () => 'Safari',
    readClipboard: async () => current,
    writeClipboard: async (text) => { current = text; },
    sendCopy: vi.fn(async () => { current = copied; }),
    wait: async () => undefined,
  };
  return { deps, restored, clipboard: () => current };
}

describe('Mac copy fallback for selections accessibility cannot read', () => {
  it('reads the copied selection and puts the clipboard back', async () => {
    const fake = desktop();
    await expect(copyMacSelectedText(fake.deps)).resolves.toEqual({
      text: 'Selectable paragraph for Yap Yap.',
      truncated: false,
      editable: false,
    });
    expect(fake.deps.sendCopy).toHaveBeenCalledOnce();
    expect(fake.clipboard()).toBe('user clipboard');
  });

  it('finds nothing when Copy does not change the clipboard', async () => {
    const fake = desktop({ copied: 'user clipboard' });
    await expect(copyMacSelectedText(fake.deps)).resolves.toBeUndefined();
    expect(fake.clipboard()).toBe('user clipboard');
  });

  it('does not copy from Yap Yap itself', async () => {
    const fake = desktop();
    fake.deps.frontmost = async () => 'Electron';
    await expect(copyMacSelectedText(fake.deps)).resolves.toBeUndefined();
    expect(fake.deps.sendCopy).not.toHaveBeenCalled();
  });
});
