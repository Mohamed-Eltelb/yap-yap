import { describe, expect, it } from 'vitest';
import { restoreGlobeKey, takeOverGlobeKey, type GlobeKeyDeps } from '../../electron/macGlobeKey';

function fakeMac(setting: number | undefined, backup?: number) {
  const state = { setting, backup };
  const deps: GlobeKeyDeps = {
    get: () => state.setting,
    set: (usage) => { state.setting = usage; return true; },
    readBackup: () => state.backup,
    writeBackup: (usage) => { state.backup = usage; },
    clearBackup: () => { state.backup = undefined; },
  };
  return { state, deps };
}

describe('Globe key take-over on macOS', () => {
  it('switches the Globe key to Do Nothing and restores the user setting', () => {
    const mac = fakeMac(2);
    expect(takeOverGlobeKey(mac.deps)).toBe(true);
    expect(mac.state).toEqual({ setting: 0, backup: 2 });
    restoreGlobeKey(mac.deps);
    expect(mac.state).toEqual({ setting: 2, backup: undefined });
  });

  it('restores a never-changed setting to the macOS default', () => {
    const mac = fakeMac(-1);
    takeOverGlobeKey(mac.deps);
    restoreGlobeKey(mac.deps);
    expect(mac.state).toEqual({ setting: -1, backup: undefined });
  });

  it('keeps the backup from a crashed run instead of saving its own Do Nothing', () => {
    const mac = fakeMac(0, 1);
    takeOverGlobeKey(mac.deps);
    expect(mac.state.backup).toBe(1);
    restoreGlobeKey(mac.deps);
    expect(mac.state.setting).toBe(1);
  });

  it('saves a setting the user changed after a crashed run', () => {
    const mac = fakeMac(1, 2);
    takeOverGlobeKey(mac.deps);
    expect(mac.state).toEqual({ setting: 0, backup: 1 });
  });

  it('leaves a user who already chose Do Nothing alone', () => {
    const mac = fakeMac(0);
    expect(takeOverGlobeKey(mac.deps)).toBe(true);
    restoreGlobeKey(mac.deps);
    expect(mac.state).toEqual({ setting: 0, backup: undefined });
  });

  it('keeps a setting the user chose while Yap Yap was running', () => {
    const mac = fakeMac(2);
    takeOverGlobeKey(mac.deps);
    mac.state.setting = 1;  // changed in System Settings
    restoreGlobeKey(mac.deps);
    expect(mac.state).toEqual({ setting: 1, backup: undefined });
  });

  it('keeps the backup when the helper cannot read the setting', () => {
    const mac = fakeMac(2);
    takeOverGlobeKey(mac.deps);
    mac.deps.get = () => undefined;
    restoreGlobeKey(mac.deps);
    expect(mac.state.backup).toBe(2);
  });

  it('does nothing without the helper', () => {
    const mac = fakeMac(undefined);
    expect(takeOverGlobeKey(mac.deps)).toBe(false);
    expect(mac.state.backup).toBeUndefined();
  });
});
