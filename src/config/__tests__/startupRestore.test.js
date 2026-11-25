// Restore from a backup when Adurofie can't start (electron/startupRestore.js):
// real files in a temporary data folder
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import { Buffer } from 'buffer';
import path from 'path';
import {
  describeBackup,
  isSqliteFile,
  restoreAtStartup,
  STARTUP_RESTORE_MARKER,
} from '../../../electron/startupRestore.js';

const HEADER = 'SQLite format 3\u0000';
const database = (text) => Buffer.from(HEADER + text, 'latin1');

let dataDir;
const at = (...parts) => path.join(dataDir, ...parts);
const read = (...parts) => fs.readFileSync(at(...parts), 'latin1');

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-startup-restore-'));
  fs.mkdirSync(at('backups'));
  fs.writeFileSync(at('backup-settings.json'), JSON.stringify({ installId: 'a1b2c3' }));
  fs.writeFileSync(at('pharmacy.db'), database('the damaged data'));
  fs.writeFileSync(at('pharmacy.db-journal'), 'its journal');
  fs.writeFileSync(at('backups', 'adurofie-20261120-183000-auto-a1b2c3.db'), database('Friday evening'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('Restore from a backup at start-up', () => {
  it('reads what a backup\'s name says', () => {
    const info = describeBackup('C:\\data\\backups\\adurofie-20261120-183000-auto-a1b2c3.db');
    expect(info.kind).toBe('auto');
    expect(info.label).toBe('Automatic backup');
    expect(info.createdAt).toEqual(new Date(2026, 10, 20, 18, 30, 0));
    expect(describeBackup('adurofie-20261124-082846-pre-update-f3d9e6.db').label).toBe('Safety copy before an update');
    expect(describeBackup('pharmacy.db')).toBeNull();
    expect(describeBackup('adurofie-2026-auto.db')).toBeNull();
  });

  it('knows a database file', () => {
    expect(isSqliteFile(at('pharmacy.db'))).toBe(true);
    fs.writeFileSync(at('notes.db'), 'not a database');
    expect(isSqliteFile(at('notes.db'))).toBe(false);
    expect(isSqliteFile(at('missing.db'))).toBe(false);
  });

  it('puts the backup in place and keeps the data there now, journal included, as a safety copy', () => {
    const now = new Date(2026, 10, 25, 9, 15, 7);
    const { keptAs } = restoreAtStartup({ dataDir, backupFile: at('backups', 'adurofie-20261120-183000-auto-a1b2c3.db'), now });

    expect(read('pharmacy.db')).toBe(`${HEADER}Friday evening`);
    expect(fs.existsSync(at('pharmacy.db-journal'))).toBe(false);
    expect(keptAs).toBe('adurofie-20261125-091507-pre-restore-a1b2c3.db');
    expect(read('safety-copies', keptAs)).toBe(`${HEADER}the damaged data`);
    expect(read('safety-copies', `${keptAs}-journal`)).toBe('its journal');
    // Settings > Backup & Restore lists it as a safety copy before a restore
    expect(describeBackup(keptAs).kind).toBe('pre-restore');
    // The backup itself is still there
    expect(read('backups', 'adurofie-20261120-183000-auto-a1b2c3.db')).toBe(`${HEADER}Friday evening`);
    // The backend says so at its next start
    expect(JSON.parse(read(STARTUP_RESTORE_MARKER))).toEqual({
      backup: 'adurofie-20261120-183000-auto-a1b2c3.db',
      keptAs,
      at: now.toISOString(),
    });
  });

  it('never overwrites an earlier safety copy with the same time', () => {
    const now = new Date(2026, 10, 25, 9, 15, 7);
    fs.mkdirSync(at('safety-copies'));
    fs.writeFileSync(at('safety-copies', 'adurofie-20261125-091507-pre-restore-a1b2c3.db'), database('an earlier one'));
    const { keptAs } = restoreAtStartup({ dataDir, backupFile: at('backups', 'adurofie-20261120-183000-auto-a1b2c3.db'), now });
    expect(keptAs).toBe('adurofie-20261125-091507-pre-restore-a1b2c3-2.db');
    expect(read('safety-copies', 'adurofie-20261125-091507-pre-restore-a1b2c3.db')).toBe(`${HEADER}an earlier one`);
  });

  it('refuses a file that is not a database, or the data file itself, and changes nothing', () => {
    fs.writeFileSync(at('backups', 'photo.db'), 'JPEG...');
    expect(() => restoreAtStartup({ dataDir, backupFile: at('backups', 'photo.db') })).toThrow(/not an Adurofie backup/);
    expect(() => restoreAtStartup({ dataDir, backupFile: at('pharmacy.db') })).toThrow(/not the data file/);
    expect(read('pharmacy.db')).toBe(`${HEADER}the damaged data`);
    expect(read('pharmacy.db-journal')).toBe('its journal');
    expect(fs.existsSync(at('safety-copies'))).toBe(false);
    expect(fs.existsSync(at(STARTUP_RESTORE_MARKER))).toBe(false);
  });

  it('puts the data back when the backup can\'t be copied in', () => {
    vi.spyOn(fs, 'copyFileSync').mockImplementation(() => {
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    expect(() => restoreAtStartup({ dataDir, backupFile: at('backups', 'adurofie-20261120-183000-auto-a1b2c3.db') }))
      .toThrow(/could not be copied in, so nothing was changed \(ENOSPC/);
    expect(read('pharmacy.db')).toBe(`${HEADER}the damaged data`);
    expect(read('pharmacy.db-journal')).toBe('its journal');
    expect(fs.readdirSync(at('safety-copies'))).toEqual([]);
    expect(fs.existsSync(at('pharmacy.db.restoring'))).toBe(false);
    expect(fs.existsSync(at(STARTUP_RESTORE_MARKER))).toBe(false);
  });

  it('with no data at all: copies the backup in and leaves no stray journal', () => {
    fs.rmSync(at('pharmacy.db'));
    const { keptAs } = restoreAtStartup({ dataDir, backupFile: at('backups', 'adurofie-20261120-183000-auto-a1b2c3.db') });
    expect(keptAs).toBeNull();
    expect(read('pharmacy.db')).toBe(`${HEADER}Friday evening`);
    expect(fs.existsSync(at('pharmacy.db-journal'))).toBe(false);
  });
});
