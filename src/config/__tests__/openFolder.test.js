import { describe, it, expect, vi } from 'vitest';
import { openFolderOnly } from '../../../electron/openFolder.js';

// shell:openPath for the page: folders only (a file would run its program)
describe('openFolderOnly', () => {
  const folder = { isDirectory: () => true };
  const file = { isDirectory: () => false };

  it('opens an existing folder', async () => {
    const openPath = vi.fn(async () => '');
    expect(await openFolderOnly('C:\\Backups', { stat: async () => folder, openPath })).toBe('');
    expect(openPath).toHaveBeenCalledWith('C:\\Backups');
  });

  it('refuses a file, so a program is never run', async () => {
    const openPath = vi.fn();
    expect(await openFolderOnly('C:\\Windows\\System32\\calc.exe', { stat: async () => file, openPath })).toBe('Only folders can be opened');
    expect(openPath).not.toHaveBeenCalled();
  });

  it('refuses a path that does not exist, or no path', async () => {
    const openPath = vi.fn();
    const missing = async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    };
    expect(await openFolderOnly('D:\\gone', { stat: missing, openPath })).toBe('That folder does not exist');
    expect(await openFolderOnly('', { stat: async () => folder, openPath })).toBe('No folder to open');
    expect(await openFolderOnly(42, { stat: async () => folder, openPath })).toBe('No folder to open');
    expect(openPath).not.toHaveBeenCalled();
  });
});
