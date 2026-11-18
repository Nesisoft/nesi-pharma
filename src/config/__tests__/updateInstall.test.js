import { describe, it, expect, vi } from 'vitest';
import { installUpdateWhenSafe, liveWindow, UPDATE_POSTPONED_FOR_RESTORE } from '../../../electron/updateInstall.js';

// "Restart Now" for a downloaded update (electron/updater.js)
describe('Installing an update', () => {
  function setup(job) {
    const calls = [];
    return {
      calls,
      deps: {
        getJob: () => job,
        postpone: vi.fn(async () => calls.push('postpone')),
        markUpdateQuit: vi.fn(() => calls.push('mark')),
        quitAndInstall: vi.fn(() => calls.push('install')),
      },
    };
  }

  it('installs now, marking the quit as the update\'s first (no backup at closing)', async () => {
    const { deps, calls } = setup({ job: null, phase: null });

    expect(await installUpdateWhenSafe(deps)).toEqual({ installed: true });
    expect(calls).toEqual(['mark', 'install']);
  });

  it('also installs during a backup: the next start removes a backup cut off', async () => {
    const { deps } = setup({ job: 'auto', phase: null });

    expect((await installUpdateWhenSafe(deps)).installed).toBe(true);
  });

  it('is postponed to the next close while a restore runs, and says so', async () => {
    for (const phase of ['checking', 'replacing', 'finishing']) {
      const { deps, calls } = setup({ job: 'restore', phase });

      const result = await installUpdateWhenSafe(deps);

      expect(result).toEqual({ installed: false, reason: 'restore-running', message: UPDATE_POSTPONED_FOR_RESTORE.message });
      expect(calls).toEqual(['postpone']);
      expect(deps.postpone).toHaveBeenCalledWith(UPDATE_POSTPONED_FOR_RESTORE);
    }
    expect(UPDATE_POSTPONED_FOR_RESTORE.message).toBe('The update will be installed the next time Adurofie closes.');
  });
});

describe('The window the updater talks to', () => {
  it('is null once the main window has been closed', () => {
    const open = { isDestroyed: () => false };
    const closed = { isDestroyed: () => true };

    expect(liveWindow(() => open)).toBe(open);
    expect(liveWindow(() => closed)).toBeNull();
    expect(liveWindow(() => null)).toBeNull();
    expect(liveWindow(undefined)).toBeNull();
  });
});
