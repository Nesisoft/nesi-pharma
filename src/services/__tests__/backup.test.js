import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../api/client', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
}));

import { api } from '../../api/client';
import {
  getBackupStatus,
  runBackupNow,
  updateBackupSettings,
  inspectBackup,
  restoreBackup,
  inspectSetupBackup,
  restoreSetupBackup,
  canPickFiles,
  chooseFolder,
  chooseBackupFile,
  describeBackupError,
  describeLastClose,
  formatBytes,
} from '../backup';

describe('Backup service', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
    api.put.mockReset();
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  it('calls the backend backup endpoints and returns their data', async () => {
    api.get.mockResolvedValue({ success: true, data: { licensed: true } });
    api.post.mockResolvedValue({ success: true, data: { ok: 1 } });
    api.put.mockResolvedValue({ success: true, data: { intervalHours: 8 } });

    expect(await getBackupStatus()).toEqual({ licensed: true });
    expect(api.get).toHaveBeenCalledWith('/backups/status');

    await runBackupNow();
    expect(api.post).toHaveBeenLastCalledWith('/backups', {});

    expect(await updateBackupSettings({ intervalHours: 8 })).toEqual({ intervalHours: 8 });
    expect(api.put).toHaveBeenCalledWith('/backups/settings', { intervalHours: 8 });

    await inspectBackup('E:\\b.db');
    expect(api.post).toHaveBeenLastCalledWith('/backups/inspect', { path: 'E:\\b.db' });

    await restoreBackup('E:\\b.db', 'secret');
    expect(api.post).toHaveBeenLastCalledWith('/backups/restore', { path: 'E:\\b.db', password: 'secret' });
  });

  it('uses the setup endpoints before anyone is signed in', async () => {
    api.post.mockResolvedValue({ success: true, data: {} });

    await inspectSetupBackup('E:\\b.db');
    expect(api.post).toHaveBeenLastCalledWith('/setup/restore/inspect', { path: 'E:\\b.db' });

    await restoreSetupBackup('E:\\b.db', 'owner', 'secret');
    expect(api.post).toHaveBeenLastCalledWith('/setup/restore', { path: 'E:\\b.db', username: 'owner', password: 'secret' });
  });

  it('passes backend errors through for the user to read', async () => {
    const error = Object.assign(new Error('This backup was made by a newer version of Adurofie PMS.'), { code: 'BACKUP_TOO_NEW' });
    api.post.mockRejectedValue(error);

    await expect(inspectBackup('E:\\b.db')).rejects.toBe(error);
    expect(describeBackupError(error)).toBe('This backup was made by a newer version of Adurofie PMS.');
  });

  it('explains when the backend could not be reached', () => {
    expect(describeBackupError(new TypeError('Failed to fetch'))).toMatch(/couldn't reach its database service/);
    expect(describeBackupError(new TypeError('Failed to fetch'), 'x', { duringRestore: true })).toMatch(
      /either finished completely or changed nothing/
    );
    expect(describeBackupError(null, 'Fallback')).toBe('Fallback');
  });

  it('never mistakes a backend message about a network folder for a lost connection', () => {
    const fromBackend = Object.assign(
      new Error("The file can't be found. If it is on a USB drive or a network folder, connect it and choose the file again."),
      { status: 404, code: 'BACKUP_NOT_FOUND' }
    );
    expect(describeBackupError(fromBackend, 'x', { duringRestore: true })).toBe(fromBackend.message);
  });

  it('uses the desktop file pickers and handles cancel', async () => {
    expect(canPickFiles()).toBe(false);
    expect(await chooseFolder()).toBeNull();

    const showOpenDialog = vi.fn()
      .mockResolvedValueOnce({ canceled: false, filePaths: ['E:\\Backups'] })
      .mockResolvedValueOnce({ canceled: true, filePaths: [] })
      .mockResolvedValueOnce({ canceled: false, filePaths: ['E:\\Backups\\b.db'] });
    window.electronAPI = { showOpenDialog };

    expect(canPickFiles()).toBe(true);
    expect(await chooseFolder()).toBe('E:\\Backups');
    expect(showOpenDialog.mock.calls[0][0].properties).toContain('openDirectory');
    expect(await chooseFolder()).toBeNull();
    expect(await chooseBackupFile()).toBe('E:\\Backups\\b.db');
    expect(showOpenDialog.mock.calls[2][0].filters[0].extensions).toEqual(['db', 'enc', 'json']);
  });

  it('formats file sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
  });

  describe('what happened when Adurofie last closed', () => {
    const at = (value) => `[${value}]`;

    it('says nothing before the first close', () => {
      expect(describeLastClose(null, at)).toBeNull();
    });

    it('a backup made at closing, with how long it took', () => {
      expect(describeLastClose({ at: 'T2', startedAt: 'T1', ran: true, ok: true, durationMs: 3600, mirror: null }, at)).toEqual({
        tone: 'success',
        text: 'Last backup at closing: [T2] (took 4 s).',
      });
    });

    it('a backup that was cut off ("Close now", the time limit, the PC switched off)', () => {
      expect(describeLastClose({ startedAt: 'T1', ok: null }, at)).toEqual({
        tone: 'warning',
        text:
          "The backup when Adurofie closed on [T1] didn't finish: Adurofie was closed before it was done. " +
          'A backup is made a few minutes after Adurofie opens.',
      });
    });

    it('no backup needed, a failure, and an extra copy that failed or was cut off', () => {
      expect(describeLastClose({ at: 'T2', ran: false, ok: true, reason: 'no-changes' }, at).text).toBe(
        'No backup was needed when Adurofie closed on [T2]: nothing had been saved since the last backup.'
      );
      expect(describeLastClose({ at: 'T2', ran: true, ok: false, message: 'The backup failed: disk full' }, at)).toEqual({
        tone: 'error',
        text: 'The backup when Adurofie closed on [T2] failed: The backup failed: disk full',
      });
      const failedCopy = describeLastClose(
        { at: 'T2', ran: true, ok: true, durationMs: 900, mirror: { ok: false, folder: 'E:\\Backups', error: "The folder E:\\Backups can't be found." } },
        at
      );
      expect(failedCopy).toEqual({
        tone: 'warning',
        text: "Last backup at closing: [T2] (took 1 s). The copy to E:\\Backups failed: The folder E:\\Backups can't be found.",
      });
      expect(describeLastClose({ at: 'T2', ran: true, ok: true, durationMs: 2000, mirror: { ok: null, folder: 'E:\\Backups' } }, at).text).toBe(
        "Last backup at closing: [T2] (took 2 s). The copy to E:\\Backups didn't finish; the next backup is copied there."
      );
    });
  });
});
