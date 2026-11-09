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
    expect(showOpenDialog.mock.calls[2][0].filters[0].extensions).toEqual(['db', 'json']);
  });

  it('formats file sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
  });
});
