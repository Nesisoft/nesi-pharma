import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createCloseFlow,
  closingWindowText,
  CLOSE_BACKUP_LIMIT_MS,
  CLOSE_ANYWAY_AFTER_MS,
} from '../../../electron/closeFlow.js';

// What closing Adurofie does (electron/closeFlow.js; electron/main.js wires
// it to the windows, the backend process and app.quit()). The backend's side
// is tested in backend/test/closeBackup.test.js and closeIpc.test.js.

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * A flow with fake windows and a fake backend. backup: the answer to
 * close-backup is settled by the test (answerBackup) unless given here.
 */
function setup({ backend = { running: true, ready: true }, job = { job: null, phase: null }, backup = null, serving = false } = {}) {
  const env = { backend: { ...backend }, job: { ...job }, onStage: null, backupAnswer: null, restoreAnswer: null, serving };
  const deps = {
    getBackend: () => env.backend,
    getJob: () => env.job,
    requestCloseBackup: vi.fn(({ onStage }) => {
      env.onStage = onStage;
      if (backup) return Promise.resolve(backup);
      env.backupAnswer = deferred();
      return env.backupAnswer.promise;
    }),
    showClosingWindow: vi.fn(),
    hideClosingWindow: vi.fn(),
    focusClosingWindow: vi.fn(() => true),
    hideMainWindow: vi.fn(),
    showMainWindow: vi.fn(),
    askAboutRestoreCheck: vi.fn(() => {
      env.restoreAnswer = deferred();
      return env.restoreAnswer.promise;
    }),
    stopBackend: vi.fn(async () => {
      env.backend.running = false;
    }),
    // The main PC of the shop network (electron/mainPc.js)
    keepRunningInTray: vi.fn(() => env.serving),
    hideToTray: vi.fn(),
    onApprove: vi.fn(),
    quit: vi.fn(),
  };
  const flow = createCloseFlow(deps);
  // A job message from the backend
  const setJob = (job, phase = null) => {
    env.job = { job, phase };
    flow.jobChanged(env.job);
  };
  return { flow, deps, env, setJob };
}

// Let promises settle (and fake time pass)
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe('Closing Adurofie', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes at once, with no window, when nothing was saved since the last backup', async () => {
    const { flow, deps } = setup({ backup: { ran: false, reason: 'no-changes' } });

    expect(flow.request('window')).toBe(false);
    await settle();

    expect(deps.hideMainWindow).toHaveBeenCalled();
    expect(deps.requestCloseBackup).toHaveBeenCalledTimes(1);
    expect(deps.showClosingWindow).not.toHaveBeenCalled();
    expect(deps.stopBackend).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(deps.onApprove).toHaveBeenCalled();
    // The quit that follows, and the window closing, go through
    expect(flow.request('quit')).toBe(true);
    expect(flow.request('window')).toBe(true);
  });

  it('shows its window only when a backup starts, and quits when it is done', async () => {
    const { flow, deps, env } = setup();

    flow.request('quit');
    await settle();
    expect(deps.showClosingWindow).not.toHaveBeenCalled();

    env.onStage('backup');
    expect(deps.showClosingWindow).toHaveBeenLastCalledWith({ stage: 'backup' });
    env.onStage('mirror', { folder: 'E:\\Backups' });
    expect(deps.showClosingWindow).toHaveBeenLastCalledWith({ stage: 'mirror', folder: 'E:\\Backups' });
    expect(deps.quit).not.toHaveBeenCalled();

    env.backupAnswer.resolve({ ran: true, ok: true, name: 'adurofie-20261117-201400-auto-a1b2c3.db' });
    await settle();

    expect(deps.stopBackend).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('"Close now" closes at once', async () => {
    const { flow, deps, env } = setup();
    flow.request('window');
    await settle();
    env.onStage('backup');

    flow.closeNow();
    await settle();

    expect(deps.stopBackend).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('gives up waiting for the backup after 90 seconds', async () => {
    const { flow, deps, env } = setup();
    flow.request('window');
    await settle();
    env.onStage('backup');

    await settle(CLOSE_BACKUP_LIMIT_MS - 1000);
    expect(deps.quit).not.toHaveBeenCalled();
    await settle(1000);

    expect(deps.stopBackend).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('quits when the backend stops during the backup', async () => {
    const { flow, deps, env } = setup();
    flow.request('window');
    await settle();

    env.backend.running = false;
    env.backupAnswer.resolve({ ran: false, reason: 'backend-exited' });
    await settle();

    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('closing again while it backs up shows the closing window instead of starting over', async () => {
    const { flow, deps } = setup();
    flow.request('window');
    await settle();

    expect(flow.request('window')).toBe(false);
    expect(flow.request('quit')).toBe(false);
    expect(flow.focus()).toBe(true);

    expect(deps.requestCloseBackup).toHaveBeenCalledTimes(1);
    expect(deps.focusClosingWindow).toHaveBeenCalledTimes(3);
    expect(flow.isClosing()).toBe(true);
  });

  it('an update ("Restart Now") closes at once, without a backup', async () => {
    const { flow, deps } = setup();

    expect(flow.request('update')).toBe(false);
    await settle();

    expect(deps.requestCloseBackup).not.toHaveBeenCalled();
    expect(deps.showClosingWindow).not.toHaveBeenCalled();
    expect(deps.stopBackend).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('never holds up Windows shutting down or logging off', async () => {
    const { flow, deps } = setup();
    flow.sessionEnding();

    expect(flow.request('window')).toBe(true);
    expect(deps.requestCloseBackup).not.toHaveBeenCalled();
    expect(deps.stopBackend).toHaveBeenCalledTimes(1);
    expect(flow.isApproved()).toBe(true);
  });

  it('stops waiting for a backup when Windows starts shutting down', async () => {
    const { flow, deps, env } = setup();
    flow.request('window');
    await settle();
    env.onStage('backup');

    flow.sessionEnding();
    await settle();

    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('lets the app close when no backend is running (or an external one in development)', () => {
    const { flow, deps } = setup({ backend: { running: false, ready: false } });

    expect(flow.request('window')).toBe(true);
    expect(deps.requestCloseBackup).not.toHaveBeenCalled();
    expect(deps.onApprove).toHaveBeenCalled();
  });

  describe('on the main PC of the shop network', () => {
    it('closing the window leaves Adurofie running in the tray, with no backup', async () => {
      const { flow, deps } = setup({ serving: true });

      expect(flow.request('window')).toBe(false);
      await settle();

      expect(deps.hideToTray).toHaveBeenCalledTimes(1);
      expect(deps.requestCloseBackup).not.toHaveBeenCalled();
      expect(deps.stopBackend).not.toHaveBeenCalled();
      expect(deps.quit).not.toHaveBeenCalled();
      expect(flow.isClosing()).toBe(false);
      // Closing it again (opened from the tray) hides it again
      expect(flow.request('window')).toBe(false);
      expect(deps.hideToTray).toHaveBeenCalledTimes(2);
    });

    it('quitting closes as usual, with the backup at closing', async () => {
      const { flow, deps, env } = setup({ serving: true });

      expect(flow.request('quit')).toBe(false);
      await settle();
      expect(deps.hideToTray).not.toHaveBeenCalled();
      expect(deps.requestCloseBackup).toHaveBeenCalledTimes(1);

      env.backupAnswer.resolve({ ran: false, reason: 'no-changes' });
      await settle();
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('never holds up Windows shutting down', () => {
      const { flow, deps } = setup({ serving: true });
      flow.sessionEnding();

      expect(flow.request('window')).toBe(true);
      expect(deps.hideToTray).not.toHaveBeenCalled();
      expect(flow.isApproved()).toBe(true);
    });

    it('closes when the backend has stopped: the other PCs had nothing to use anyway', () => {
      const { flow, deps } = setup({ serving: true, backend: { running: false, ready: false } });

      expect(flow.request('window')).toBe(true);
      expect(deps.hideToTray).not.toHaveBeenCalled();
    });

    it('closing the window while it closes shows the closing window, not the tray', async () => {
      const { flow, deps, env } = setup({ serving: true });
      flow.request('quit');
      await settle();
      env.onStage('backup');

      expect(flow.request('window')).toBe(false);
      expect(deps.hideToTray).not.toHaveBeenCalled();
      expect(deps.focusClosingWindow).toHaveBeenCalled();
    });
  });

  describe('while the backend is still starting', () => {
    it('closes at once, asking for no backup', async () => {
      const { flow, deps } = setup({ backend: { running: true, ready: false } });

      expect(flow.request('quit')).toBe(false);
      await settle();

      expect(deps.requestCloseBackup).not.toHaveBeenCalled();
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('waits for the safety copy before an update, then closes', async () => {
      const { flow, deps, setJob } = setup({ backend: { running: true, ready: false }, job: { job: 'pre-update' } });

      flow.request('quit');
      await settle();
      expect(deps.showClosingWindow).toHaveBeenCalledWith({ stage: 'safety-copy' });
      expect(deps.quit).not.toHaveBeenCalled();

      setJob(null);
      await settle();

      expect(deps.requestCloseBackup).not.toHaveBeenCalled();
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('"Close now" doesn\'t wait for the safety copy', async () => {
      const { flow, deps } = setup({ backend: { running: true, ready: false }, job: { job: 'pre-update' } });
      flow.request('quit');
      await settle();

      flow.closeNow();
      await settle();

      expect(deps.quit).toHaveBeenCalledTimes(1);
    });
  });

  describe('during a restore', () => {
    it('while its backup is being checked: "Keep Adurofie open" keeps it open', async () => {
      const { flow, deps, env } = setup({ job: { job: 'restore', phase: 'checking' } });

      expect(flow.request('window')).toBe(false);
      await settle();
      expect(deps.askAboutRestoreCheck).toHaveBeenCalledTimes(1);
      env.restoreAnswer.resolve('keep-open');
      await settle();

      expect(deps.stopBackend).not.toHaveBeenCalled();
      expect(deps.quit).not.toHaveBeenCalled();
      expect(deps.hideMainWindow).not.toHaveBeenCalled();
      expect(flow.isClosing()).toBe(false);

      // Closing again asks again
      expect(flow.request('window')).toBe(false);
      await settle();
      expect(deps.askAboutRestoreCheck).toHaveBeenCalledTimes(2);
    });

    it('while its backup is being checked: "Cancel the restore and close" closes without a backup', async () => {
      const { flow, deps, env } = setup({ job: { job: 'restore', phase: 'checking' } });
      flow.request('quit');
      await settle();

      env.restoreAnswer.resolve('cancel-and-close');
      await settle();

      expect(deps.requestCloseBackup).not.toHaveBeenCalled();
      expect(deps.stopBackend).toHaveBeenCalledTimes(1);
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('a restore that started replacing the data while the question was open is waited for, not cut off', async () => {
      const { flow, deps, env, setJob } = setup({ job: { job: 'restore', phase: 'checking' } });
      flow.request('quit');
      await settle();

      setJob('restore', 'replacing');
      env.restoreAnswer.resolve('cancel-and-close');
      await settle();

      expect(deps.stopBackend).not.toHaveBeenCalled();
      expect(deps.showClosingWindow).toHaveBeenLastCalledWith({ stage: 'restore', canCloseAnyway: false });
    });

    it('while it replaces the data: waits, then closes the normal way once it is done', async () => {
      const { flow, deps, setJob } = setup({ job: { job: 'restore', phase: 'replacing' }, backup: { ran: false, reason: 'no-changes' } });

      expect(flow.request('window')).toBe(false);
      await settle();

      expect(deps.askAboutRestoreCheck).not.toHaveBeenCalled();
      expect(deps.hideMainWindow).not.toHaveBeenCalled();
      expect(deps.showClosingWindow).toHaveBeenLastCalledWith({ stage: 'restore', canCloseAnyway: false });

      setJob('restore', 'finishing');
      await settle();
      expect(deps.quit).not.toHaveBeenCalled();

      setJob(null);
      await settle();
      expect(deps.requestCloseBackup).toHaveBeenCalledTimes(1);
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('offers "Close anyway" only after 2 minutes', async () => {
      const { flow, deps } = setup({ job: { job: 'restore', phase: 'replacing' } });
      flow.request('window');
      await settle();

      flow.closeNow();
      await settle(CLOSE_ANYWAY_AFTER_MS - 1000);
      expect(deps.quit).not.toHaveBeenCalled();

      await settle(1000);
      expect(deps.showClosingWindow).toHaveBeenLastCalledWith({ stage: 'restore', canCloseAnyway: true });
      flow.closeNow();
      await settle();

      expect(deps.requestCloseBackup).not.toHaveBeenCalled();
      expect(deps.stopBackend).toHaveBeenCalledTimes(1);
      expect(deps.quit).toHaveBeenCalledTimes(1);
    });

    it('a restore that started just before closing is dealt with instead of the backup', async () => {
      const { flow, deps, env, setJob } = setup();
      flow.request('window');
      await settle();

      setJob('restore', 'replacing');
      env.backupAnswer.resolve({ ran: false, reason: 'restore-running', job: 'restore', phase: 'replacing' });
      await settle();

      expect(deps.showMainWindow).toHaveBeenCalled();
      expect(deps.showClosingWindow).toHaveBeenLastCalledWith({ stage: 'restore', canCloseAnyway: false });
      expect(deps.quit).not.toHaveBeenCalled();
    });

    it('the backend stopping during the restore ends the wait', async () => {
      const { flow, deps, env, setJob } = setup({ job: { job: 'restore', phase: 'replacing' } });
      flow.request('window');
      await settle();

      env.backend.running = false;
      setJob(null);
      await settle();

      expect(deps.quit).toHaveBeenCalledTimes(1);
    });
  });
});

describe('The closing window', () => {
  it('says what it waits for, and what "Close now" means', () => {
    expect(closingWindowText({ stage: 'backup' })).toMatchObject({
      windowTitle: 'Adurofie PMS - backing up before closing',
      title: 'Backing up before closing',
      button: 'Close now',
    });
    expect(closingWindowText({ stage: 'backup' }).note).toMatch(/backup is made a few minutes after Adurofie next opens/);
    expect(closingWindowText({ stage: 'mirror', folder: 'E:\\Backups' }).detail).toBe(
      'Your backup is saved on this PC. Copying it to E:\\Backups...'
    );
    expect(closingWindowText({ stage: 'mirror' }).note).toMatch(/only the copy to this folder is skipped/);
  });

  it('offers no button during a restore until "Close anyway" is allowed', () => {
    expect(closingWindowText({ stage: 'restore', canCloseAnyway: false }).button).toBeNull();
    const anyway = closingWindowText({ stage: 'restore', canCloseAnyway: true });
    expect(anyway.button).toBe('Close anyway');
    expect(anyway.note).toMatch(/tells you whether it was finished or cancelled/);
  });
});
