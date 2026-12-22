import { describe, expect, it, vi } from 'vitest';
import { restartForMacAccess } from '../../electron/macAccessRestart';

describe('Mac permission restart', () => {
  it('schedules a relaunch, then uses graceful quit rather than exit', () => {
    const app = { relaunch: vi.fn(), quit: vi.fn(), exit: vi.fn() };
    expect(restartForMacAccess(app, 'idle')).toBe(true);
    expect(app.relaunch).toHaveBeenCalledOnce();
    expect(app.quit).toHaveBeenCalledOnce();
    expect(app.relaunch.mock.invocationCallOrder[0]).toBeLessThan(app.quit.mock.invocationCallOrder[0]);
    expect(app.exit).not.toHaveBeenCalled();
  });

  it.each(['armed', 'recording', 'processing'])('leaves the app open when dictation is %s', status => {
    const app = { relaunch: vi.fn(), quit: vi.fn() };
    expect(restartForMacAccess(app, status)).toBe(false);
    expect(app.relaunch).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();
  });
});
