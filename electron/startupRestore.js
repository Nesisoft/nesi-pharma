/**
 * Restore from a backup when Adurofie can't start (the data service failed:
 * a damaged database, one from a newer version, a failed update). The app's
 * own restore (Settings > Backup & Restore) needs the backend running, so
 * this one works on the files while the backend is stopped:
 *
 * 1. the backup must be an SQLite file;
 * 2. the data there now (pharmacy.db, with its -journal/-wal/-shm files, so
 *    it stays whole) is kept as a safety copy before a restore
 *    (safety-copies/adurofie-<when>-pre-restore-<id>.db): Settings > Backup &
 *    Restore lists it, so the restore can be undone there;
 * 3. the backup is copied in (to a temporary name, then renamed: a copy cut
 *    off never becomes pharmacy.db); if that fails the data is put back;
 * 4. startup-restore.json tells the backend, which shows a notice in Settings
 *    > Backup & Restore at its next good start (backups.noteStartupRestore).
 *
 * The backend then starts on the restored data and updates it if it comes
 * from an older version, as any start does.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// backend/src/services/backups.js FILE_PATTERN
const BACKUP_NAME = /^adurofie-(\d{8})-(\d{6})-(auto|manual|pre-update|pre-restore)-([0-9a-f]{6})(?:-(\d+))?\.db$/;
const SQLITE_HEADER = 'SQLite format 3\u0000';
const SIDE_FILES = ['-journal', '-wal', '-shm'];
export const STARTUP_RESTORE_MARKER = 'startup-restore.json';

const KIND_LABELS = {
  auto: 'Automatic backup',
  manual: 'Backup',
  'pre-update': 'Safety copy before an update',
  'pre-restore': 'Safety copy before a restore',
};

const pad = (value) => String(value).padStart(2, '0');

/** backups.js formatStamp: YYYYMMDD-HHMMSS in this PC's time */
export function formatStamp(date) {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * What a backup's file name says: { kind, label, createdAt } or null. The
 * name is the part after the last \ or / (path.basename keeps a Windows
 * path whole on Linux, where the tests also run).
 */
export function describeBackup(fileName) {
  const match = BACKUP_NAME.exec(String(fileName).split(/[\\/]/).pop());
  if (!match) return null;
  const [, day, time, kind] = match;
  const createdAt = new Date(
    Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)),
    Number(time.slice(0, 2)), Number(time.slice(2, 4)), Number(time.slice(4, 6))
  );
  return { kind, label: KIND_LABELS[kind], createdAt };
}

export function backupFolders(dataDir) {
  return { backups: path.join(dataDir, 'backups'), safetyCopies: path.join(dataDir, 'safety-copies') };
}

/** Does the file start like an SQLite database? */
export function isSqliteFile(file) {
  let handle;
  try {
    handle = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(SQLITE_HEADER.length);
    const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
    return read === buffer.length && buffer.toString('latin1') === SQLITE_HEADER;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

// The PC's backup id (backup-settings.json), as the backend names its files
function installId(dataDir) {
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'backup-settings.json'), 'utf8'));
    if (/^[0-9a-f]{6}$/.test(settings?.installId)) return settings.installId;
  } catch {
    // None yet
  }
  return crypto.randomBytes(3).toString('hex');
}

function freeSafetyCopyName(folder, dataDir, date) {
  const base = `adurofie-${formatStamp(date)}-pre-restore-${installId(dataDir)}`;
  for (let counter = 1; ; counter += 1) {
    const name = counter === 1 ? `${base}.db` : `${base}-${counter}.db`;
    if (![name, ...SIDE_FILES.map((suffix) => name + suffix)].some((candidate) => fs.existsSync(path.join(folder, candidate)))) {
      return name;
    }
  }
}

function moveWithSideFiles(from, to) {
  fs.renameSync(from, to);
  for (const suffix of SIDE_FILES) {
    if (fs.existsSync(from + suffix)) fs.renameSync(from + suffix, to + suffix);
  }
}

/**
 * Replace this PC's data with a backup, keeping the data there now as a
 * safety copy. Only while the backend is stopped. Returns { keptAs } (the
 * safety copy's file name, or null when there was no data). Throws with a
 * message for the user, and changes nothing then.
 */
export function restoreAtStartup({ dataDir, backupFile, now = new Date() }) {
  const dbFile = path.join(dataDir, 'pharmacy.db');
  const source = path.resolve(backupFile);
  if (source === path.resolve(dbFile)) {
    throw new Error('Choose a backup, not the data file Adurofie is using.');
  }
  if (!isSqliteFile(source)) {
    throw new Error('This file is not an Adurofie backup (it is not a database). Choose another file.');
  }

  const { safetyCopies } = backupFolders(dataDir);
  fs.mkdirSync(safetyCopies, { recursive: true });
  let keptAs = null;
  if (fs.existsSync(dbFile)) {
    keptAs = freeSafetyCopyName(safetyCopies, dataDir, now);
    moveWithSideFiles(dbFile, path.join(safetyCopies, keptAs));
  } else {
    // Side files of a database that is gone would be applied to the backup
    for (const suffix of SIDE_FILES) fs.rmSync(dbFile + suffix, { force: true });
  }

  const temporary = `${dbFile}.restoring`;
  try {
    fs.copyFileSync(source, temporary);
    fs.renameSync(temporary, dbFile);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    if (keptAs) moveWithSideFiles(path.join(safetyCopies, keptAs), dbFile);
    throw new Error(`The backup could not be copied in, so nothing was changed (${error.message}).`);
  }

  fs.writeFileSync(
    path.join(dataDir, STARTUP_RESTORE_MARKER),
    JSON.stringify({ backup: path.basename(source), keptAs, at: now.toISOString() }, null, 2)
  );
  return { keptAs };
}
