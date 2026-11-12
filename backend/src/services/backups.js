/**
 * Backups and restore of the SQLite database
 *
 * A backup is a complete, checked copy of pharmacy.db made with SQLite's
 * online backup API (better-sqlite3 db.backup()) on the app's own connection,
 * so it is a consistent snapshot even while the till is in use.
 *
 * On disk, per PC (outside pharmacy.db, so a restore never rewrites them):
 *   <data>/backups/               automatic and manual backups
 *   <data>/safety-copies/         copies taken before updates and restores
 *   <data>/restore-staging/       a backup being restored (copied here first)
 *   <data>/backup-settings.json   schedule, retention, extra copy folder
 *   <data>/backup-status.json     last results, for the status page
 *   <data>/restore-pending.json   only while a restore runs (crash recovery)
 *
 * Restore copies a backup INTO the live database with the same backup API.
 * SQLite does that in one write transaction with a rollback journal, so a
 * crash or power cut part-way leaves the previous data intact. Anything that
 * fails afterwards (checks, migrations) puts the pre-restore safety copy back.
 *
 * Slow reads of whole files (integrity checks, row counts) run in a worker
 * thread (backupWorker.js) so the API keeps answering.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { Worker } from 'worker_threads';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import db, { getDatabaseFile, getMigrationNames } from '../config/database.js';
import { clearSetupCache } from '../middleware/setupGuard.js';
import { clearPermissionCache } from '../middleware/permissions.js';
import { runInMaintenance, isInMaintenance, getInFlightCount } from '../middleware/maintenance.js';
import { ApiError, createAuditLog } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('backups');

export const BACKUP_KINDS = ['auto', 'manual', 'pre-update', 'pre-restore'];
const SAFETY_KINDS = new Set(['pre-update', 'pre-restore']);
export const INTERVAL_CHOICES = [2, 4, 8, 12, 24];
export const KEEP_DAYS_RANGE = { min: 3, max: 90 };
const DEFAULT_SETTINGS = { automatic: true, intervalHours: 2, keepDays: 14, mirrorFolder: null };

// Retention on this PC
const LOCAL_RETENTION = {
  keepAllAutoHours: 24, // every automatic backup from the last day...
  keepNewestAuto: 3, // ...always the newest 3 (a PC that was off for weeks)...
  keepManual: 10,
  keepSafety: 5, // newest of each safety kind...
  keepPreRestoreDays: 14, // ...plus every pre-restore copy from two weeks
};
// The extra copy folder (often a USB stick or a cloud folder with a quota)
// keeps less, and gets at most one automatic backup every few hours
const MIRROR_RETENTION = { keepAllAutoHours: 0, keepNewestAuto: 3, keepManual: 3, keepSafety: 0, keepPreRestoreDays: 0 };
const MIRROR_KEEP_DAYS = 7;
const MIRROR_MIN_HOURS_BETWEEN_COPIES = 6;
const FOLDER_RESPONSE_TIMEOUT_MS = 30 * 1000;

// Free space to leave on the drive besides the copy itself
const SPACE_MARGIN_BYTES = 512 * 1024 * 1024;

// Pages copied per step of the backup API (4 KB pages: ~8 MB per step)
const PAGES_PER_STEP = 2000;
// The journal mode the app runs the live database in (ROADMAP 1.4 may change it)
const APP_JOURNAL_MODE = 'delete';

// adurofie-20261105-143012-auto-1a2b3c.db (a clash gets -2, -3, ...)
const FILE_PATTERN = /^adurofie-(\d{8})-(\d{6})-(auto|manual|pre-update|pre-restore)-([0-9a-f]{6})(?:-(\d+))?\.db$/;
const PARTIAL_SUFFIXES = ['.partial', '.partial-journal'];
const SQLITE_HEADER = 'SQLite format 3\u0000';
const REQUIRED_TABLES = ['organizations', 'users', 'products', 'sales', 'knex_migrations'];
const FUTURE_TOLERANCE_MS = 60 * 60 * 1000;

const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Locations

export function getDataDir() {
  if (process.env.DATA_DIR) {
    return path.resolve(process.env.DATA_DIR);
  }
  const databaseFile = getDatabaseFile();
  return databaseFile ? path.dirname(databaseFile) : null;
}

function getFolders() {
  const databaseFile = getDatabaseFile();
  const dataDir = getDataDir();
  if (!databaseFile || !dataDir) {
    throw new ApiError(409, 'BACKUPS_UNAVAILABLE', 'Backups need a database file.');
  }
  return {
    databaseFile,
    dataDir,
    backups: path.join(dataDir, 'backups'),
    safetyCopies: path.join(dataDir, 'safety-copies'),
    staging: path.join(dataDir, 'restore-staging'),
    settingsFile: path.join(dataDir, 'backup-settings.json'),
    statusFile: path.join(dataDir, 'backup-status.json'),
    pendingRestoreFile: path.join(dataDir, 'restore-pending.json'),
  };
}

function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Is file one of this PC's safety copies? Restoring one is the app's own
 * undo, so it is allowed even when the restored data isn't licensed.
 */
export function isSafetyCopyPath(file) {
  try {
    const { safetyCopies } = getFolders();
    return typeof file === 'string' && path.isAbsolute(file) && isInside(path.resolve(file).toLowerCase(), safetyCopies.toLowerCase());
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Small file helpers

async function retryFs(operation) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      // Antivirus scanners and cloud sync clients briefly lock new files
      if (!RETRYABLE_FS_CODES.has(error.code) || attempt >= 8) {
        throw error;
      }
      await sleep(Math.min(250 * 2 ** (attempt - 1), 4000));
    }
  }
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      log.warn({ err: error, file }, 'Ignoring unreadable file');
    }
    return null;
  }
}

async function syncFile(file) {
  const handle = await fsp.open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Write, flush to disk, then rename: a power cut leaves the old or the new file
async function writeJsonAtomic(file, value) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(temporary, JSON.stringify(value, null, 2));
  try {
    await syncFile(temporary);
    await retryFs(() => fsp.rename(temporary, file));
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function withTimeout(promise, ms, error) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(error), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function freeBytes(folder) {
  try {
    const stats = await fsp.statfs(folder);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export function formatSize(bytes) {
  if (!bytes) return '0 MB';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

function driveName(folder) {
  const root = path.parse(path.resolve(folder)).root;
  return /^[a-z]:\\?$/i.test(root) ? `drive ${root.slice(0, 2).toUpperCase()}` : 'the drive';
}

async function requireFreeSpace(folder, neededBytes, what) {
  const free = await freeBytes(folder);
  const required = neededBytes + SPACE_MARGIN_BYTES;
  if (free !== null && free < required) {
    throw new ApiError(
      507,
      'NOT_ENOUGH_SPACE',
      `There isn't enough free space on ${driveName(folder)} for ${what} (it needs about ${formatSize(required)}; ` +
        `${formatSize(free)} is free). Free up some space, or keep backups for fewer days.`
    );
  }
}

function pad(value, length = 2) {
  return String(value).padStart(length, '0');
}

// Local time, so the names read naturally in File Explorer
export function formatStamp(date) {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function parseBackupName(name) {
  const match = FILE_PATTERN.exec(name);
  if (!match) {
    return null;
  }
  const [, day, time, kind, installId] = match;
  const createdAt = new Date(
    Number(day.slice(0, 4)),
    Number(day.slice(4, 6)) - 1,
    Number(day.slice(6, 8)),
    Number(time.slice(0, 2)),
    Number(time.slice(2, 4)),
    Number(time.slice(4, 6))
  );
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }
  return { kind, installId, createdAt };
}

/**
 * Plain-language reason for a file system error
 */
export function describeFsError(error, folder) {
  switch (error?.code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return `The folder ${folder} can't be found. If it is on a USB drive or a network folder, connect it and try again.`;
    case 'ENOSPC':
      return `There isn't enough free space on ${driveName(folder)}.`;
    case 'EACCES':
    case 'EPERM':
      return `Adurofie PMS can't save files in ${folder}. Choose another folder. (If Windows Security's ransomware protection is on, it may be blocking Adurofie.)`;
    case 'EBUSY':
      return 'Another program is using the file. Try again in a moment.';
    case 'ETIMEDOUT':
      return `The folder ${folder} didn't respond. Check the network connection or the drive.`;
    default:
      return error?.message || 'Unknown error';
  }
}

// ---------------------------------------------------------------------------
// Worker thread for reading database files

const WORKER_URL = new URL('./backupWorker.js', import.meta.url);

function readDatabaseFile(options, timeoutMs = 20 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        fn(value);
      }
    };
    const worker = new Worker(WORKER_URL, { workerData: options });
    const timer = setTimeout(() => {
      worker.terminate();
      finish(reject, new ApiError(504, 'CHECK_TIMED_OUT', 'Checking the backup took too long. Try again, or choose another backup.'));
    }, timeoutMs);
    worker.once('message', (result) => finish(resolve, result));
    worker.once('error', (error) => finish(reject, error));
    worker.once('exit', (code) => finish(reject, new Error(`The backup check stopped unexpectedly (${code})`)));
  });
}

// ---------------------------------------------------------------------------
// Settings and status

function normalizeSettings(stored, fallbackInstallId) {
  const source = stored && typeof stored === 'object' ? stored : {};
  return {
    version: 1,
    installId: /^[0-9a-f]{6}$/.test(source.installId)
      ? source.installId
      : fallbackInstallId || crypto.randomBytes(3).toString('hex'),
    automatic: typeof source.automatic === 'boolean' ? source.automatic : DEFAULT_SETTINGS.automatic,
    intervalHours: INTERVAL_CHOICES.includes(source.intervalHours) ? source.intervalHours : DEFAULT_SETTINGS.intervalHours,
    keepDays:
      Number.isInteger(source.keepDays) && source.keepDays >= KEEP_DAYS_RANGE.min && source.keepDays <= KEEP_DAYS_RANGE.max
        ? source.keepDays
        : DEFAULT_SETTINGS.keepDays,
    mirrorFolder: typeof source.mirrorFolder === 'string' && source.mirrorFolder ? source.mirrorFolder : null,
  };
}

/**
 * If the settings file is missing or unreadable, keep using the install id
 * of the backups already here, so rotation still recognises them
 */
async function installIdFromExistingBackups(folders) {
  const entries = [...(await listBackupFiles(folders.backups)), ...(await listBackupFiles(folders.safetyCopies))];
  return entries[0]?.installId || null;
}

export async function loadSettings() {
  const folders = getFolders();
  const stored = await readJson(folders.settingsFile);
  const fallback = stored?.installId ? null : await installIdFromExistingBackups(folders);
  const settings = normalizeSettings(stored, fallback);
  if (!stored || stored.installId !== settings.installId) {
    await fsp.mkdir(folders.dataDir, { recursive: true });
    await writeJsonAtomic(folders.settingsFile, settings);
  }
  return settings;
}

async function checkFolderWritable(folder) {
  const stat = await withTimeout(
    fsp.stat(folder),
    FOLDER_RESPONSE_TIMEOUT_MS,
    Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
  );
  if (!stat.isDirectory()) {
    throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
  }
  const probe = path.join(folder, `.adurofie-write-test-${crypto.randomBytes(4).toString('hex')}`);
  await fsp.writeFile(probe, 'ok');
  await fsp.rm(probe, { force: true });
}

/**
 * Validate and save a settings change. Throws ApiError 400 on bad input.
 */
export async function saveSettings(patch = {}) {
  const current = await loadSettings();
  const next = { ...current };
  const { dataDir, settingsFile } = getFolders();

  if (patch.automatic !== undefined) {
    if (typeof patch.automatic !== 'boolean') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'automatic must be true or false');
    }
    next.automatic = patch.automatic;
  }
  if (patch.intervalHours !== undefined) {
    const hours = Number(patch.intervalHours);
    if (!INTERVAL_CHOICES.includes(hours)) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Choose a backup interval of ${INTERVAL_CHOICES.join(', ')} hours`);
    }
    next.intervalHours = hours;
  }
  if (patch.keepDays !== undefined) {
    const days = Number(patch.keepDays);
    if (!Number.isInteger(days) || days < KEEP_DAYS_RANGE.min || days > KEEP_DAYS_RANGE.max) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Keep backups for ${KEEP_DAYS_RANGE.min} to ${KEEP_DAYS_RANGE.max} days`);
    }
    next.keepDays = days;
  }
  if (patch.mirrorFolder !== undefined) {
    if (patch.mirrorFolder === null || patch.mirrorFolder === '') {
      next.mirrorFolder = null;
    } else {
      if (typeof patch.mirrorFolder !== 'string' || !path.isAbsolute(patch.mirrorFolder)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a folder for the extra copy');
      }
      const folder = path.resolve(patch.mirrorFolder);
      if (isInside(folder.toLowerCase(), dataDir.toLowerCase())) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Choose a folder outside the app\'s data folder, ideally on a USB drive, a network folder or a OneDrive folder.'
        );
      }
      try {
        await checkFolderWritable(folder);
      } catch (error) {
        throw new ApiError(400, 'FOLDER_NOT_WRITABLE', describeFsError(error, folder));
      }
      next.mirrorFolder = folder;
    }
  }

  await writeJsonAtomic(settingsFile, next);
  if (next.keepDays < current.keepDays) {
    // Apply at once: frees space now, rather than at the next backup (which
    // a full drive would stop)
    await rotateFolder(getFolders().backups, next);
  }
  return next;
}

function emptyStatus() {
  return { lastSuccess: {}, lastAttempt: {}, lastMirror: null, lastMirrorSuccessAt: null, lastRestore: null, preUpdate: null, notices: [] };
}

async function readStatus() {
  const { statusFile } = getFolders();
  const stored = await readJson(statusFile);
  const status = emptyStatus();
  if (stored && typeof stored === 'object') {
    for (const key of Object.keys(status)) {
      if (stored[key] !== undefined && stored[key] !== null) status[key] = stored[key];
    }
  }
  return status;
}

async function updateStatus(change) {
  try {
    const { statusFile } = getFolders();
    const status = await readStatus();
    change(status);
    await writeJsonAtomic(statusFile, status);
  } catch (error) {
    // Status is for display only; never fail a backup because of it
    log.warn({ err: error }, 'Could not record backup status');
  }
}

function addNotice(status, code, message) {
  status.notices = [{ at: new Date().toISOString(), code, message }, ...(status.notices || [])].slice(0, 5);
}

// ---------------------------------------------------------------------------
// Listing and retention

async function listBackupFiles(folder) {
  let names;
  try {
    names = await fsp.readdir(folder);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  const entries = [];
  for (const name of names) {
    const parsed = parseBackupName(name);
    if (!parsed) continue;
    const file = path.join(folder, name);
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile()) continue;
      entries.push({
        name,
        path: file,
        kind: parsed.kind,
        installId: parsed.installId,
        createdAt: parsed.createdAt.toISOString(),
        sizeBytes: stat.size,
      });
    } catch {
      // Deleted while listing
    }
  }
  return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
}

/**
 * The newest entry matching predicate that isn't dated in the future. A
 * backup named while the PC clock was ahead must not count as "the last
 * backup", or nothing would ever look due (or everything would, every time).
 */
export function newestNotInFuture(entries, predicate = () => true, now = new Date()) {
  const limit = now.getTime() + FUTURE_TOLERANCE_MS;
  return entries.find((entry) => predicate(entry) && new Date(entry.createdAt).getTime() <= limit) || null;
}

function localDayKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Which backups to delete (pure, for tests). entries: backups made by this
 * install in one folder. A file dated in the future (wrong PC clock) counts
 * as made now, so it is neither deleted early nor kept forever as "newest".
 */
export function selectBackupsToDelete(entries, { keepDays, now = new Date(), policy = LOCAL_RETENTION }) {
  const nowMs = now.getTime();
  const timeOf = (entry) => Math.min(new Date(entry.createdAt).getTime(), nowMs);
  const byKind = new Map();
  for (const entry of entries) {
    if (!byKind.has(entry.kind)) byKind.set(entry.kind, []);
    byKind.get(entry.kind).push(entry);
  }
  const toDelete = [];
  for (const [kind, list] of byKind) {
    const sorted = [...list].sort((a, b) => timeOf(b) - timeOf(a) || b.name.localeCompare(a.name));
    const keep = new Set();
    if (kind === 'auto') {
      sorted.slice(0, policy.keepNewestAuto).forEach((e) => keep.add(e.name));
      const recentCutoff = nowMs - policy.keepAllAutoHours * 3600 * 1000;
      const firstDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (keepDays - 1)).getTime();
      const daysSeen = new Set();
      for (const entry of sorted) {
        const created = timeOf(entry);
        if (created >= recentCutoff) keep.add(entry.name);
        const day = localDayKey(new Date(created));
        if (created >= firstDay && !daysSeen.has(day)) {
          daysSeen.add(day);
          keep.add(entry.name);
        }
      }
    } else if (kind === 'manual') {
      sorted.slice(0, policy.keepManual).forEach((e) => keep.add(e.name));
    } else {
      sorted.slice(0, policy.keepSafety).forEach((e) => keep.add(e.name));
      if (kind === 'pre-restore' && policy.keepPreRestoreDays) {
        const cutoff = nowMs - policy.keepPreRestoreDays * 24 * 3600 * 1000;
        sorted.filter((e) => timeOf(e) >= cutoff).forEach((e) => keep.add(e.name));
      }
    }
    toDelete.push(...sorted.filter((e) => !keep.has(e.name)));
  }
  return toDelete;
}

/**
 * protect: files to keep whatever their age (the backup just made, the one
 * being restored)
 */
async function rotateFolder(folder, settings, { protect = [], mirror = false } = {}) {
  const protectedPaths = protect.filter(Boolean).map((file) => path.resolve(file).toLowerCase());
  const entries = (await listBackupFiles(folder)).filter(
    (e) => e.installId === settings.installId && !protectedPaths.includes(path.resolve(e.path).toLowerCase())
  );
  const options = mirror
    ? { keepDays: MIRROR_KEEP_DAYS, policy: MIRROR_RETENTION }
    : { keepDays: settings.keepDays, policy: LOCAL_RETENTION };
  for (const entry of selectBackupsToDelete(entries, options)) {
    try {
      await retryFs(() => fsp.rm(entry.path, { force: true }));
      log.info({ file: entry.path }, 'Removed old backup');
    } catch (error) {
      log.warn({ err: error, file: entry.path }, 'Could not remove old backup');
    }
  }
}

async function removePartials(folder, { olderThanMs = 0, installId = null } = {}) {
  let names = [];
  try {
    names = await fsp.readdir(folder);
  } catch {
    return;
  }
  for (const name of names) {
    const suffix = PARTIAL_SUFFIXES.find((s) => name.endsWith(s));
    if (!suffix) continue;
    const parsed = parseBackupName(name.slice(0, -suffix.length));
    if (!parsed || (installId && parsed.installId !== installId)) continue;
    const file = path.join(folder, name);
    try {
      if (olderThanMs) {
        const stat = await fsp.stat(file);
        if (Date.now() - stat.mtimeMs < olderThanMs) continue;
      }
      await fsp.rm(file, { force: true });
    } catch {
      // Still in use or already gone
    }
  }
}

/**
 * Remove files left by a backup that was cut off (app closed, power cut).
 * Called at startup, before anything else touches the folders. Never touches
 * pharmacy.db-journal: that is SQLite's own recovery data.
 */
export async function cleanupPartialFiles() {
  let folders;
  try {
    folders = getFolders();
  } catch {
    return;
  }
  await removePartials(folders.backups);
  await removePartials(folders.safetyCopies);
  await fsp.rm(folders.staging, { recursive: true, force: true }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Database helpers (raw better-sqlite3 handles)

function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function listTables(connection) {
  return connection
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .pluck()
    .all();
}

function countRows(connection) {
  const counts = {};
  for (const table of listTables(connection)) {
    counts[table] = connection.prepare(`SELECT count(*) FROM ${quoteIdentifier(table)}`).pluck().get();
  }
  return counts;
}

function listAppliedMigrations(connection) {
  return connection.prepare('SELECT name FROM knex_migrations ORDER BY id').pluck().all();
}

function describeDifference(expected, actual) {
  const tables = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const table of tables) {
    if (expected[table] !== actual[table]) {
      return `${table}: expected ${expected[table] ?? 'no table'}, found ${actual[table] ?? 'no table'}`;
    }
  }
  return null;
}

/**
 * Snapshot the live database into file while holding the app's only pooled
 * connection, so no request can write in between. Returns the row counts and
 * migrations seen at that moment, to check the copy against.
 */
async function snapshotLiveDatabase(file) {
  const connection = await db.client.acquireConnection();
  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      // totalPages 0: another program held a lock and nothing was copied
      const result = await connection.backup(file, { progress: () => PAGES_PER_STEP });
      if (result.totalPages > 0) {
        return { counts: countRows(connection), migrations: listAppliedMigrations(connection) };
      }
      await fsp.rm(file, { force: true }).catch(() => {});
      await sleep(500 * attempt);
    }
    throw new ApiError(
      503,
      'DATABASE_BUSY',
      'Another program is using the database (for example a database viewer). Close it and try again.'
    );
  } finally {
    await db.client.releaseConnection(connection);
  }
}

/**
 * Make a copy a single self-contained file (no -wal/-shm), whatever journal
 * mode the live database uses
 */
function normalizeJournalMode(file) {
  const copy = new Database(file, { fileMustExist: true });
  try {
    copy.pragma('journal_mode = DELETE');
  } finally {
    copy.close();
  }
}

/**
 * Check a fresh copy in the worker: SQLite's quick check, and the same tables,
 * row counts and migrations as the database at the moment it was copied.
 * A failure here usually means the live database itself is damaged.
 */
async function verifyCopy(file, expected) {
  const result = await readDatabaseFile({ file, check: 'quick' });
  const problem =
    result.error?.message ||
    (result.integrity !== 'ok' ? result.integrity : null) ||
    describeDifference(expected.counts, result.counts || {}) ||
    ((result.migrations || []).join('\n') !== expected.migrations.join('\n') ? 'schema version differs' : null);
  if (problem) {
    log.error({ file, problem }, 'A fresh backup failed its check');
    throw new ApiError(
      500,
      'DATABASE_DAMAGED',
      'Adurofie found a problem in its database while checking a backup. Don\'t delete anything, and contact Adurofie support.'
    );
  }
}

// ---------------------------------------------------------------------------
// One job at a time (backups, restores, first-run setup)

let currentJob = null;

export function getCurrentJob() {
  return currentJob;
}

export async function withJobLock(kind, fn) {
  if (currentJob) {
    throw new ApiError(
      409,
      'JOB_IN_PROGRESS',
      currentJob === 'restore'
        ? 'A backup is being restored. Wait for it to finish.'
        : 'A backup is being made right now. Wait a minute and try again.'
    );
  }
  currentJob = kind;
  try {
    return await fn();
  } finally {
    currentJob = null;
  }
}

// ---------------------------------------------------------------------------
// Backups

async function nextFileName(folder, kind, installId, date = new Date()) {
  const base = `adurofie-${formatStamp(date)}-${kind}-${installId}`;
  for (let counter = 1; ; counter += 1) {
    const name = counter === 1 ? `${base}.db` : `${base}-${counter}.db`;
    const taken = await Promise.all(
      ['', ...PARTIAL_SUFFIXES].map((suffix) =>
        fsp.access(path.join(folder, name + suffix)).then(
          () => true,
          () => false
        )
      )
    );
    if (!taken.some(Boolean)) {
      return name;
    }
  }
}

async function describeFile(file) {
  const stat = await fsp.stat(file);
  const parsed = parseBackupName(path.basename(file));
  return {
    name: path.basename(file),
    path: file,
    kind: parsed?.kind || null,
    createdAt: (parsed?.createdAt || stat.mtime).toISOString(),
    sizeBytes: stat.size,
  };
}

/**
 * Copy a finished backup to the extra folder and check the copy byte for byte.
 * Never throws: a missing USB drive must not fail the backup itself.
 */
async function copyToMirror(file, settings) {
  const folder = settings.mirrorFolder;
  const target = path.join(folder, path.basename(file));
  const partial = target + '.partial';
  try {
    await checkFolderWritable(folder);
    const size = (await fsp.stat(file)).size;
    const free = await freeBytes(folder);
    if (free !== null && free < size + 64 * 1024 * 1024) {
      throw Object.assign(new Error('not enough space'), { code: 'ENOSPC' });
    }
    await removePartials(folder, { installId: settings.installId, olderThanMs: 60 * 60 * 1000 });
    await fsp.copyFile(file, partial);
    await syncFile(partial);
    const [original, copy] = await Promise.all([sha256(file), sha256(partial)]);
    if (original !== copy) {
      throw new Error('The copy doesn\'t match the original');
    }
    await retryFs(() => fsp.rename(partial, target));
    await rotateFolder(folder, settings, { protect: [target], mirror: true });
    return { ok: true, folder, file: target, error: null };
  } catch (error) {
    await fsp.rm(partial, { force: true }).catch(() => {});
    log.warn({ err: error, folder }, 'Could not copy the backup to the extra folder');
    return { ok: false, folder, file: null, error: describeFsError(error, folder) };
  }
}

/**
 * Does the extra folder need a copy of this backup? Every manual backup is
 * copied; automatic ones at most every few hours (cloud quotas, mobile data).
 */
async function mirrorNeedsCopy(settings, kind, now = new Date()) {
  if (!settings.mirrorFolder) return false;
  if (kind === 'manual') return true;
  let entries = [];
  try {
    entries = (await withTimeout(listBackupFiles(settings.mirrorFolder), FOLDER_RESPONSE_TIMEOUT_MS, new Error('timed out')))
      .filter((e) => e.installId === settings.installId);
  } catch {
    return true; // copyToMirror reports why the folder can't be used
  }
  const newest = newestNotInFuture(entries, () => true, now);
  return !newest || now.getTime() - new Date(newest.createdAt).getTime() >= MIRROR_MIN_HOURS_BETWEEN_COPIES * 3600 * 1000;
}

async function recordMirrorResult(mirror) {
  await updateStatus((status) => {
    status.lastMirror = { at: new Date().toISOString(), ...mirror };
    if (mirror.ok) status.lastMirrorSuccessAt = status.lastMirror.at;
  });
}

/**
 * protect: files rotation must keep whatever their age (the backup about to
 * be restored, which may itself be an old safety copy)
 */
async function createBackupUnlocked(kind, { protect = [] } = {}) {
  if (!BACKUP_KINDS.includes(kind)) {
    throw new Error(`Unknown backup kind: ${kind}`);
  }
  const startedAt = Date.now();
  const folders = getFolders();
  const settings = await loadSettings();
  const folder = SAFETY_KINDS.has(kind) ? folders.safetyCopies : folders.backups;
  let partial = null;
  try {
    await fsp.mkdir(folder, { recursive: true });
    // Old backups go first, so a full drive can recover (e.g. after lowering
    // keepDays) instead of failing before anything is deleted
    await rotateFolder(folder, settings, { protect });
    const liveSize = (await fsp.stat(folders.databaseFile)).size;
    await requireFreeSpace(folder, liveSize, 'a backup');

    const name = await nextFileName(folder, kind, settings.installId);
    const file = path.join(folder, name);
    partial = file + '.partial';

    const expected = await snapshotLiveDatabase(partial);
    normalizeJournalMode(partial);
    await verifyCopy(partial, expected);
    await retryFs(() => fsp.rename(partial, file));
    await fsp.rm(partial + '-journal', { force: true }).catch(() => {});
    partial = null;

    const backup = await describeFile(file);
    const mirror = !SAFETY_KINDS.has(kind) && (await mirrorNeedsCopy(settings, kind)) ? await copyToMirror(file, settings) : null;
    await rotateFolder(folder, settings, { protect: [file, ...protect] });
    const durationMs = Date.now() - startedAt;
    await updateStatus((status) => {
      const at = new Date().toISOString();
      status.lastSuccess[kind] = { at, name: backup.name, sizeBytes: backup.sizeBytes, durationMs };
      status.lastAttempt[kind] = { at, ok: true };
      if (mirror) {
        status.lastMirror = { at, ...mirror };
        if (mirror.ok) status.lastMirrorSuccessAt = at;
      }
    });
    log.info({ file, kind, sizeBytes: backup.sizeBytes, durationMs, mirror: mirror?.ok ?? null }, 'Backup created');
    return { backup, mirror };
  } catch (error) {
    if (partial) {
      await fsp.rm(partial, { force: true }).catch(() => {});
      await fsp.rm(partial + '-journal', { force: true }).catch(() => {});
    }
    const apiError = error instanceof ApiError ? error : new ApiError(500, 'BACKUP_FAILED', `The backup failed: ${describeFsError(error, folder)}`);
    await updateStatus((status) => {
      status.lastAttempt[kind] = { at: new Date().toISOString(), ok: false, code: apiError.code, message: apiError.message };
    });
    log.error({ err: error, kind }, 'Backup failed');
    throw apiError;
  }
}

export function createBackup(kind) {
  return withJobLock(kind, () => createBackupUnlocked(kind));
}

/**
 * At startup, before migrations change an existing database, keep a copy of
 * it. It must never stop the app from starting:
 * - a failure is logged and recorded, and the update goes ahead (no worse
 *   than having no copy, which was the case before);
 * - if the previous start was killed while copying or migrating (e.g. a slow
 *   PC hit the desktop app's 60 s startup timeout), the copy is skipped this
 *   time. initializeDatabase() clears the marker once migrations finished.
 */
export async function takePreUpdateSafetyCopy() {
  let completed;
  let pending;
  try {
    [completed, pending] = await db.migrate.list();
  } catch {
    // e.g. a database from a newer version: migrate.latest() reports it
    return { skipped: true };
  }
  if (!pending.length || !completed.length) {
    return { skipped: true };
  }

  const status = await readStatus();
  if (status.preUpdate?.startedAt) {
    // Kept until the migrations finish, so a start killed while migrating
    // doesn't spend its time on another copy either
    await updateStatus((s) =>
      addNotice(s, 'PRE_UPDATE_SKIPPED', 'The safety copy before the last update was skipped because the previous start didn\'t finish.')
    );
    log.warn('Previous start did not finish; updating without another safety copy');
    return { skipped: true };
  }

  await updateStatus((s) => {
    s.preUpdate = { startedAt: new Date().toISOString() };
  });
  try {
    const result = await createBackup('pre-update');
    log.info({ file: result.backup.path, pending: pending.length }, 'Safety copy taken before updating the database');
    return result;
  } catch (error) {
    log.error({ err: error }, 'Safety copy before the database update failed; updating anyway');
    await updateStatus((s) => addNotice(s, 'PRE_UPDATE_FAILED', `The safety copy before the last update failed: ${error.message}`));
    return { failed: true, error: error.message };
  }
}

/**
 * Called by initializeDatabase() once migrations have finished
 */
export async function clearPreUpdateMarker() {
  const status = await readStatus().catch(() => null);
  if (status?.preUpdate) {
    await updateStatus((s) => {
      s.preUpdate = null;
    });
  }
}

/**
 * Show a notice from a startup check with the backup notices (Settings >
 * Backup & Restore), or remove it when message is null. An identical notice
 * already shown is kept with its date, so a check that fails at every start
 * writes nothing. Never throws: it runs during startup, and a damaged status
 * file must not stop the app from starting.
 */
export async function setStartupNotice(code, message) {
  // A status file edited or damaged outside the app may hold anything
  const noticesOf = (status) => (Array.isArray(status.notices) ? status.notices : []).filter(Boolean);
  try {
    const shown = noticesOf(await readStatus()).filter((notice) => notice.code === code);
    if (message ? shown.length === 1 && shown[0].message === message : shown.length === 0) {
      return;
    }
    await updateStatus((s) => {
      s.notices = noticesOf(s).filter((notice) => notice.code !== code);
      if (message) addNotice(s, code, message);
    });
  } catch (error) {
    log.warn({ err: error, code }, 'Could not record a startup notice');
  }
}

// ---------------------------------------------------------------------------
// Inspecting a backup file

async function readHeader(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(100);
    const { bytesRead } = await handle.read(buffer, 0, 100, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * SQLite's header records the database size; a shorter file was cut off
 * while it was being copied
 */
function looksTruncated(header, fileSize) {
  if (header.length < 100) return false;
  const rawPageSize = header.readUInt16BE(16);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  const pageCount = header.readUInt32BE(28);
  const changeCounter = header.readUInt32BE(24);
  const versionValidFor = header.readUInt32BE(92);
  return pageCount > 0 && changeCounter === versionValidFor && pageCount * pageSize > fileSize;
}

async function isLiveDatabase(file, stat) {
  const liveFile = getDatabaseFile();
  if (!liveFile) return false;
  if (samePath(liveFile, file)) return true;
  try {
    const live = await fsp.stat(liveFile, { bigint: true });
    const chosen = stat || (await fsp.stat(file, { bigint: true }));
    return live.ino !== 0n && live.dev === chosen.dev && live.ino === chosen.ino;
  } catch {
    return false;
  }
}

function errorForReadFailure(error) {
  const code = String(error?.code || '');
  if (code === 'SQLITE_NOTADB') {
    return new ApiError(400, 'NOT_A_BACKUP', 'This file isn\'t an Adurofie PMS backup. Backups are named like adurofie-20261104-160200-auto-….db.');
  }
  if (code.startsWith('SQLITE_CORRUPT')) {
    return new ApiError(400, 'BACKUP_CORRUPT', 'This backup is damaged and can\'t be restored. Choose another backup. If several are damaged, the drive they are on may be failing.');
  }
  return new ApiError(
    400,
    'BACKUP_UNREADABLE',
    'Windows couldn\'t read the whole file. If it is in OneDrive or Google Drive, wait until it has finished downloading, or copy it to the Desktop and choose that copy.'
  );
}

/**
 * Check a file the user picked and describe what it contains. Read-only.
 * user: { username, passwordHash } of the person restoring, to warn them if
 * they won't be able to sign in afterwards.
 * Throws ApiError with a code the UI shows as a message.
 */
export async function inspectBackup(filePath, { user = null } = {}) {
  const chosen = await precheckBackupFile(filePath);
  return describeBackupFile(chosen.path, chosen, { user });
}

/**
 * The quick checks of a chosen file (no SQLite reads): is it there, is it a
 * SQLite file, is it complete, is it not the live database
 */
async function precheckBackupFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim() || !path.isAbsolute(filePath.trim())) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a backup file.');
  }
  const file = path.resolve(filePath.trim());

  if (/\.json$/i.test(file)) {
    throw new ApiError(
      400,
      'LEGACY_JSON_BACKUP',
      'This is an old-style backup (.json) from an earlier version of Adurofie. Those files are incomplete, so they can\'t be restored. ' +
        'Choose a backup whose name ends in .db. If this is your only backup, contact Adurofie support.'
    );
  }

  let stat;
  try {
    stat = await fsp.stat(file, { bigint: true });
  } catch {
    throw new ApiError(404, 'BACKUP_NOT_FOUND', 'The file can\'t be found. If it is on a USB drive or a network folder, connect it and choose the file again.');
  }
  if (!stat.isFile()) {
    throw new ApiError(400, 'NOT_A_BACKUP', 'Choose a backup file, not a folder.');
  }
  if (await isLiveDatabase(file, stat)) {
    throw new ApiError(400, 'IS_LIVE_DATABASE', 'That is the database Adurofie is using right now. Choose one of your backups instead.');
  }

  const size = Number(stat.size);
  let header;
  try {
    header = await readHeader(file);
  } catch (error) {
    throw errorForReadFailure(error);
  }
  if (header.subarray(0, 16).toString('latin1') !== SQLITE_HEADER) {
    throw errorForReadFailure({ code: 'SQLITE_NOTADB' });
  }
  if (looksTruncated(header, size)) {
    throw new ApiError(400, 'BACKUP_INCOMPLETE', 'This backup is incomplete: it may not have finished copying. Copy it again, or choose another backup.');
  }
  const parsed = parseBackupName(path.basename(file));
  return {
    name: path.basename(file),
    path: file,
    sizeBytes: size,
    modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
    createdAt: parsed ? parsed.createdAt.toISOString() : null,
    kind: parsed?.kind || null,
  };
}

/**
 * Read a database file in the worker (full integrity check) and describe it.
 * fileInfo: what precheckBackupFile found about the file the user chose.
 */
async function describeBackupFile(file, fileInfo, { user = null } = {}) {
  const result = await readDatabaseFile({ file, check: 'full', details: true, user });
  if (result.error) {
    throw errorForReadFailure(result.error);
  }
  if (result.integrity !== 'ok') {
    log.warn({ file, integrity: result.integrity }, 'Chosen backup failed its integrity check');
    throw errorForReadFailure({ code: 'SQLITE_CORRUPT' });
  }

  const tables = new Set(result.tables);
  if (REQUIRED_TABLES.some((table) => !tables.has(table)) || !result.details) {
    throw errorForReadFailure({ code: 'SQLITE_NOTADB' });
  }
  const known = new Set(getMigrationNames());
  if (result.migrations.some((name) => !known.has(name))) {
    throw new ApiError(
      409,
      'BACKUP_TOO_NEW',
      'This backup was made by a newer version of Adurofie PMS. Update Adurofie on this PC, then try again.'
    );
  }
  const { details } = result;
  if (!details.admins.length) {
    throw new ApiError(400, 'BACKUP_HAS_NO_ADMIN', 'No one could sign in after restoring this backup, because it has no active administrator account. Choose another backup.');
  }

  const organization = details.organizations[0] || null;
  return {
    file: fileInfo,
    organization: organization ? { id: organization.id, name: organization.name } : null,
    organizationCount: details.organizations.length,
    counts: {
      users: details.activeUsers,
      products: result.counts.products || 0,
      customers: result.counts.customers || 0,
      sales: result.counts.sales || 0,
    },
    admins: details.admins,
    lastSaleAt: details.lastSaleAt,
    dataAsOf: details.dataAsOf,
    plan: { tier: organization?.tier || null, backupsIncluded: details.backupsIncluded },
    schema: result.migrations.length === known.size ? 'same' : 'older',
    you: details.you,
  };
}

// ---------------------------------------------------------------------------
// Restore

/**
 * Replace the live database with sourceFile, in place, while holding the
 * app's connection: one SQLite write transaction, all or nothing. Then check
 * through the app's own connection that it now holds exactly the source.
 */
async function copyIntoLiveDatabase(sourceFile, { onCommitted = () => {} } = {}) {
  const liveFile = getDatabaseFile();
  const connection = await db.client.acquireConnection();
  let source = null;
  try {
    source = new Database(sourceFile, { readonly: true, fileMustExist: true });
    const expected = countRows(source);
    // If this throws part-way, SQLite rolls the live file back: nothing changed
    const result = await source.backup(liveFile, { progress: () => PAGES_PER_STEP });
    source.close();
    source = null;
    if (!result.totalPages) {
      // Another connection or program has the live file open: nothing was copied
      throw new ApiError(503, 'DATABASE_BUSY', 'Another program has the database open. Close it and try again. Nothing was changed.');
    }
    onCommitted();

    const integrity = connection.pragma('quick_check', { simple: true });
    const difference = integrity === 'ok' ? describeDifference(expected, countRows(connection)) : integrity;
    if (difference) {
      throw new Error(`The restored database doesn't match the backup (${difference})`);
    }
    // A backup taken while a migration was running, or a WAL-mode file,
    // must not stop the app from starting
    if (listTables(connection).includes('knex_migrations_lock')) {
      connection.prepare('UPDATE knex_migrations_lock SET is_locked = 0').run();
    }
    connection.pragma(`journal_mode = ${APP_JOURNAL_MODE}`);
  } finally {
    if (source) {
      source.close();
    }
    await db.client.releaseConnection(connection);
  }
}

async function writePendingRestore(marker) {
  const { pendingRestoreFile } = getFolders();
  await writeJsonAtomic(pendingRestoreFile, marker);
}

/**
 * Remove restore-pending.json. Never throws: the restore itself is already
 * decided, and a marker left behind is recognised as stale at the next start
 * (status.lastRestore is newer than it).
 */
async function clearPendingRestore() {
  try {
    const { pendingRestoreFile } = getFolders();
    await retryFs(() => fsp.rm(pendingRestoreFile, { force: true }));
  } catch (error) {
    log.error({ err: error }, 'Could not remove restore-pending.json');
  }
}

/**
 * The audit row goes into the restored database, under the restoring user if
 * they exist there, else the restored pharmacy's owner
 */
async function auditRestore({ preview, safetyCopy, actor }) {
  try {
    const organization = await db('organizations').orderBy('created_at').first('id');
    let user = actor?.id ? await db('users').where('id', actor.id).first('id') : null;
    if (!user) {
      user = await db('users')
        .where({ role: 'admin', is_active: 1 })
        .orderBy([{ column: 'is_deletable' }, { column: 'created_at' }])
        .first('id');
    }
    if (!organization || !user) return;
    await createAuditLog(db, {
      organizationId: organization.id,
      userId: user.id,
      entityType: 'backup',
      action: 'restore',
      description: actor?.username
        ? `Data restored from backup ${preview.file.name} by ${actor.username}`
        : `Data restored from backup ${preview.file.name} during first-run setup`,
      metadata: { file: preview.file.path, safetyCopy: safetyCopy?.path || null, actor: actor?.username || null },
    });
  } catch (error) {
    log.warn({ err: error }, 'Could not record the restore in the audit trail');
  }
}

/**
 * Restore a backup over the current data.
 * - actor: { id, username } of the signed-in user (Settings)
 * - user: { username, passwordHash }, to compare with the backup's accounts
 * - setupLogin: { username, password } that must match an administrator in
 *   the backup (first-run setup, so nobody restores a backup they can't use)
 * - beforeRestore: async check run inside the lock (first-run setup uses it
 *   to make sure the PC is still not set up)
 * - ownRequests: in-flight requests belonging to the caller (1 from a route)
 */
export async function restoreBackup(filePath, { actor = null, user = null, setupLogin = null, beforeRestore = null, ownRequests = 0 } = {}) {
  return withJobLock('restore', async () => {
    if (beforeRestore) {
      await beforeRestore();
    }
    const folders = getFolders();
    const chosen = await precheckBackupFile(filePath);

    // Work from a copy on this PC: the original can't change, disappear (USB
    // unplugged) or be rotated away while it is being restored
    const liveSize = (await fsp.stat(folders.databaseFile)).size;
    await requireFreeSpace(folders.dataDir, chosen.sizeBytes + 2 * liveSize + Math.max(0, chosen.sizeBytes - liveSize), 'a restore');
    await fsp.mkdir(folders.staging, { recursive: true });
    const staged = path.join(folders.staging, `${crypto.randomBytes(6).toString('hex')}.db`);
    try {
      try {
        await fsp.copyFile(chosen.path, staged);
      } catch (error) {
        throw errorForReadFailure(error);
      }
      const preview = await describeBackupFile(staged, chosen, { user });

      if (setupLogin) {
        await checkBackupLogin(staged, setupLogin);
      }

      return await runInMaintenance(
        async () => {
          // A PC with no users is a fresh install (first-run restore): its copy
          // is only needed to roll a failed restore back, not to undo one
          const users = await db('users').count('id as count').first();
          const firstRun = !Number(users?.count || 0);
          const safetyCopy = (await createBackupUnlocked('pre-restore', { protect: [chosen.path] })).backup;
          await writePendingRestore({ startedAt: new Date().toISOString(), source: chosen.path, safetyCopy: safetyCopy.path });

          let step = 'copy';
          let changed = false;
          try {
            await copyIntoLiveDatabase(staged, { onCommitted: () => { changed = true; } });
            step = 'update';
            await db.migrate.latest();
            step = 'sign-out';
            // Everyone signs in again; cached setup state and permissions are stale
            await db('sessions').delete();
          } catch (error) {
            if (!changed) {
              // The copy never committed (SQLite rolled it back): nothing changed
              await clearPendingRestore();
              log.warn({ err: error }, 'Restore did not start; nothing was changed');
              if (error instanceof ApiError) throw error;
              throw new ApiError(500, 'RESTORE_FAILED', 'The restore didn\'t finish, so nothing was changed. Your data is as it was before.');
            }
            log.error({ err: error, step }, 'Restore failed; putting the previous data back');
            try {
              await copyIntoLiveDatabase(safetyCopy.path);
              await db.migrate.latest();
            } catch (rollbackError) {
              log.fatal({ err: rollbackError, safetyCopy: safetyCopy.path }, 'Could not put the previous data back after a failed restore');
              throw new ApiError(
                500,
                'RESTORE_ROLLBACK_FAILED',
                'The restore failed and Adurofie couldn\'t put the previous data back automatically. Don\'t enter new data, and contact Adurofie support. ' +
                  `Your previous data is saved in ${safetyCopy.path}`
              );
            } finally {
              clearSetupCache();
              clearPermissionCache();
            }
            await clearPendingRestore();
            if (firstRun) {
              // A copy of an empty database: nothing anyone would restore
              await retryFs(() => fsp.rm(safetyCopy.path, { force: true })).catch(() => {});
            }
            throw new ApiError(
              500,
              'RESTORE_FAILED',
              step === 'update'
                ? 'This backup couldn\'t be updated to this version of Adurofie, so nothing was changed. Keep the backup file and contact Adurofie support.'
                : 'The restore didn\'t finish, so nothing was changed. Your data is as it was before.'
            );
          }

          clearSetupCache();
          clearPermissionCache();
          let keptCopy = safetyCopy;
          if (firstRun) {
            await retryFs(() => fsp.rm(safetyCopy.path, { force: true })).catch(() => {});
            keptCopy = null;
          }
          // Record the restore before removing the marker: a marker older than
          // lastRestore is known to be stale at the next start
          await auditRestore({ preview, safetyCopy: keptCopy, actor });
          await updateStatus((status) => {
            status.lastRestore = {
              at: new Date().toISOString(),
              from: { name: chosen.name, path: chosen.path, dataAsOf: preview.dataAsOf || chosen.createdAt },
              safetyCopy: keptCopy ? { name: keptCopy.name, path: keptCopy.path } : null,
              firstRun,
              by: actor?.username || null,
            };
          });
          await clearPendingRestore();
          log.info({ file: chosen.path, safetyCopy: keptCopy?.path || null }, 'Backup restored');
          return { restored: preview, safetyCopy: keptCopy };
        },
        { ownRequests }
      );
    } finally {
      await fsp.rm(staged, { force: true }).catch(() => {});
    }
  });
}

/**
 * First-run setup: the person restoring must sign in with an administrator
 * account from the backup, so nobody restores data they then can't open
 */
async function checkBackupLogin(file, { username, password }) {
  const failed = () =>
    new ApiError(
      401,
      'BACKUP_LOGIN_FAILED',
      'That user name and password don\'t match an administrator in this backup. If the password is forgotten, contact Adurofie support before restoring.'
    );
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
    throw failed();
  }
  const copy = new Database(file, { readonly: true, fileMustExist: true });
  let row;
  try {
    row = copy
      .prepare("SELECT password_hash FROM users WHERE lower(username) = lower(?) AND role = 'admin' AND is_active = 1")
      .get(username.trim());
  } finally {
    copy.close();
  }
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    throw failed();
  }
}

// ---------------------------------------------------------------------------
// Startup recovery after a restore was cut off (app closed, crash, power cut)

export async function readInterruptedRestore() {
  try {
    const { pendingRestoreFile } = getFolders();
    const marker = await readJson(pendingRestoreFile);
    if (!marker) return null;
    // A restore that finished, but whose marker couldn't be removed
    const status = await readStatus();
    if (status.lastRestore?.at && marker.startedAt && status.lastRestore.at >= marker.startedAt) {
      await clearPendingRestore();
      return null;
    }
    return marker;
  } catch {
    return null;
  }
}

/**
 * The database couldn't be updated after an interrupted restore: put the
 * pre-restore safety copy back so the app can start
 */
export async function undoInterruptedRestore(marker) {
  if (!marker?.safetyCopy || !fs.existsSync(marker.safetyCopy)) {
    return false;
  }
  await copyIntoLiveDatabase(marker.safetyCopy);
  await updateStatus((status) =>
    addNotice(status, 'RESTORE_UNDONE', 'A restore didn\'t finish because Adurofie was closed, so the previous data was put back.')
  );
  log.warn({ safetyCopy: marker.safetyCopy }, 'Put the previous data back after an interrupted restore');
  return true;
}

export async function finishInterruptedRestore(marker) {
  await db('sessions').delete();
  await updateStatus((status) =>
    addNotice(status, 'RESTORE_INTERRUPTED', 'A restore was interrupted when Adurofie closed. Everyone was signed out; check that the data is what you expect.')
  );
  await clearPendingRestore();
  log.warn({ marker }, 'Finished an interrupted restore');
}

// ---------------------------------------------------------------------------
// Licence and schedule

/**
 * Backups are a paid-tier feature: the same feature_config the UI reads
 * (system_settings, written when a licence is activated)
 */
export async function isBackupLicensed() {
  try {
    const row = await db('system_settings')
      .where('setting_key', 'feature_config')
      .orderBy('updated_at', 'desc')
      .first();
    if (!row) {
      return false;
    }
    const config = typeof row.setting_value === 'string' ? JSON.parse(row.setting_value) : row.setting_value;
    return config?.backupRestore === true;
  } catch (error) {
    log.warn({ err: error }, 'Could not read the licensed features');
    return false;
  }
}

const RETRY_AFTER_FAILURE_MS = 30 * 60 * 1000;

/**
 * Is an automatic backup due? (pure, for tests) A newest backup dated in the
 * future means the PC clock went back: back up rather than wait for the date.
 */
export function isBackupDue({ newestAutoAt, intervalHours, lastFailureAt = null, now = new Date() }) {
  const nowMs = now.getTime();
  if (lastFailureAt) {
    const sinceFailure = nowMs - new Date(lastFailureAt).getTime();
    if (sinceFailure >= 0 && sinceFailure < RETRY_AFTER_FAILURE_MS) {
      return false;
    }
  }
  if (!newestAutoAt) {
    return true;
  }
  const age = nowMs - new Date(newestAutoAt).getTime();
  return age >= intervalHours * 3600 * 1000 || age < -FUTURE_TOLERANCE_MS;
}

/**
 * Run an automatic backup if one is due, and bring the extra copy folder up
 * to date (a USB drive that was just plugged in). Returns what it did.
 */
export async function runScheduledBackupIfDue(now = new Date()) {
  if (currentJob || isInMaintenance()) {
    return { ran: false, reason: 'busy' };
  }
  // Be polite to the till: try again at the next check
  if (getInFlightCount() > 0) {
    return { ran: false, reason: 'busy' };
  }
  if (!getDatabaseFile()) {
    return { ran: false, reason: 'no-database-file' };
  }
  const users = await db('users').count('id as count').first();
  if (!Number(users?.count || 0)) {
    return { ran: false, reason: 'not-set-up' };
  }
  if (!(await isBackupLicensed())) {
    return { ran: false, reason: 'not-licensed' };
  }
  const settings = await loadSettings();
  if (!settings.automatic) {
    return { ran: false, reason: 'disabled' };
  }
  const { backups } = getFolders();
  const local = await listBackupFiles(backups);
  const newestAuto = newestNotInFuture(local, (entry) => entry.kind === 'auto' && entry.installId === settings.installId, now);
  const status = await readStatus();
  const lastAuto = status.lastAttempt.auto;
  const lastFailureAt = lastAuto && !lastAuto.ok ? lastAuto.at : null;
  if (isBackupDue({ newestAutoAt: newestAuto?.createdAt, intervalHours: settings.intervalHours, lastFailureAt, now })) {
    const result = await createBackup('auto');
    return { ran: true, result };
  }

  // Catch up the extra folder, e.g. a USB drive that was plugged in again
  const newestLocal = newestNotInFuture(local, (entry) => ['auto', 'manual'].includes(entry.kind) && entry.installId === settings.installId, now);
  if (newestLocal && settings.mirrorFolder && (await mirrorNeedsCopy(settings, newestLocal.kind, now))) {
    try {
      await fsp.access(path.join(settings.mirrorFolder, newestLocal.name));
    } catch {
      const mirror = await withJobLock('mirror', () => copyToMirror(newestLocal.path, settings));
      await recordMirrorResult(mirror);
      return { ran: false, reason: 'not-due', mirror };
    }
  }
  return { ran: false, reason: 'not-due' };
}

let schedulerTimer = null;

export function startBackupScheduler({ firstCheckMs = 2 * 60 * 1000, checkEveryMs = 10 * 60 * 1000 } = {}) {
  stopBackupScheduler();
  const schedule = (delay) => {
    schedulerTimer = setTimeout(async () => {
      try {
        const outcome = await runScheduledBackupIfDue();
        if (outcome.ran) {
          log.info({ file: outcome.result.backup.path }, 'Automatic backup finished');
        }
      } catch (error) {
        log.error({ err: error }, 'Automatic backup failed');
      } finally {
        if (schedulerTimer) {
          schedule(checkEveryMs);
        }
      }
    }, delay);
    schedulerTimer.unref?.();
  };
  schedule(firstCheckMs);
}

export function stopBackupScheduler() {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Health and overview for the Settings page and the banner

function isOnSameDrive(folder, dataDir) {
  const root = (p) => path.parse(path.resolve(p)).root.toLowerCase();
  if (root(folder) !== root(dataDir)) return false;
  // Cloud-synced folders on the same drive still leave the PC
  const cloudRoots = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial].filter(Boolean);
  return !cloudRoots.some((cloud) => isInside(path.resolve(folder).toLowerCase(), path.resolve(cloud).toLowerCase()));
}

/**
 * One answer for "are backups working?", shared by the Settings tab and the
 * banner: state is ok | warning | failed | damaged | off | unlicensed
 */
export function computeHealth({ licensed, settings, status, backups, mirrorEntriesNewest, freeBytesOnDrive, databaseSize, uptimeSeconds, now = new Date() }) {
  const reasons = [];
  const isRegular = (e) => e.kind === 'auto' || e.kind === 'manual';
  const newest = newestNotInFuture(backups, isRegular, now);
  const nowMs = now.getTime();
  if (!licensed) {
    return { state: 'unlicensed', reasons, newestBackupAt: newest?.createdAt || null };
  }

  const attempts = ['auto', 'manual']
    .map((kind) => ({ kind, ...(status.lastAttempt[kind] || {}) }))
    .filter((a) => a.at)
    .sort((a, b) => b.at.localeCompare(a.at));
  const latest = attempts[0];
  let state = 'ok';
  if (latest && !latest.ok) {
    state = latest.code === 'DATABASE_DAMAGED' ? 'damaged' : 'failed';
    reasons.push({ code: latest.code || 'BACKUP_FAILED', message: latest.message, at: latest.at });
  }
  if (!settings.automatic) {
    if (state === 'ok') state = 'off';
    reasons.push({ code: 'AUTOMATIC_OFF', message: 'Automatic backups are turned off.' });
  }

  const staleAfterMs = Math.max(2 * settings.intervalHours, 24) * 3600 * 1000;
  if (settings.automatic && uptimeSeconds > 15 * 60 && (!newest || nowMs - new Date(newest.createdAt).getTime() > staleAfterMs)) {
    if (state === 'ok') state = 'warning';
    reasons.push({
      code: 'STALE',
      message: backups.some(isRegular) ? 'No backup has been made for a while.' : 'No backup has been made on this PC yet.',
    });
  }
  const futureDated = backups.find((e) => isRegular(e) && new Date(e.createdAt).getTime() - nowMs > FUTURE_TOLERANCE_MS);
  if (futureDated) {
    if (state === 'ok') state = 'warning';
    reasons.push({
      code: 'CLOCK_WRONG',
      message: `A backup is dated ${new Date(futureDated.createdAt).toDateString()}, in the future, so this PC's date or time is (or was) wrong. Check the clock in Windows Settings > Time & language.`,
    });
  }
  if (settings.mirrorFolder) {
    const lastOk = status.lastMirrorSuccessAt ? new Date(status.lastMirrorSuccessAt).getTime() : null;
    const mirrorNewest = mirrorEntriesNewest ? new Date(mirrorEntriesNewest).getTime() : lastOk;
    if ((status.lastMirror && !status.lastMirror.ok && (!lastOk || nowMs - lastOk > 24 * 3600 * 1000)) || (mirrorNewest && nowMs - mirrorNewest > 3 * 24 * 3600 * 1000)) {
      if (state === 'ok') state = 'warning';
      reasons.push({
        code: 'MIRROR_BEHIND',
        message: `Backups haven't been copied to ${settings.mirrorFolder} recently. If it is a USB drive, plug it in and wait a few minutes.`,
      });
    }
  }
  if (freeBytesOnDrive !== null && freeBytesOnDrive < Math.max(2 * 1024 ** 3, 5 * databaseSize)) {
    if (state === 'ok') state = 'warning';
    reasons.push({ code: 'LOW_DISK_SPACE', message: `The drive with Adurofie's data has only ${formatSize(freeBytesOnDrive)} free.` });
  }
  return { state, reasons, newestBackupAt: newest?.createdAt || null };
}

function nextDueAt(newestAutoAt, intervalHours) {
  if (!newestAutoAt) {
    return new Date().toISOString();
  }
  return new Date(new Date(newestAutoAt).getTime() + intervalHours * 3600 * 1000).toISOString();
}

export async function getBackupOverview() {
  const folders = getFolders();
  const settings = await loadSettings();
  const [status, backups, safetyCopies, licensed, free] = await Promise.all([
    readStatus(),
    listBackupFiles(folders.backups),
    listBackupFiles(folders.safetyCopies),
    isBackupLicensed(),
    freeBytes(folders.dataDir),
  ]);
  const databaseSize = (await fsp.stat(folders.databaseFile)).size;
  let mirrorNewest = null;
  if (settings.mirrorFolder) {
    try {
      const entries = await withTimeout(listBackupFiles(settings.mirrorFolder), 5000, new Error('timed out'));
      mirrorNewest = newestNotInFuture(entries, (e) => e.installId === settings.installId)?.createdAt || null;
    } catch {
      mirrorNewest = null;
    }
  }
  const newestAuto = newestNotInFuture(backups, (entry) => entry.kind === 'auto' && entry.installId === settings.installId);
  const health = computeHealth({
    licensed,
    settings,
    status,
    backups,
    mirrorEntriesNewest: mirrorNewest,
    freeBytesOnDrive: free,
    databaseSize,
    uptimeSeconds: process.uptime(),
  });
  return {
    licensed,
    health,
    settings: {
      automatic: settings.automatic,
      intervalHours: settings.intervalHours,
      keepDays: settings.keepDays,
      mirrorFolder: settings.mirrorFolder,
    },
    choices: { intervalHours: INTERVAL_CHOICES, keepDays: KEEP_DAYS_RANGE },
    folders: { backups: folders.backups, safetyCopies: folders.safetyCopies },
    storage: {
      databaseBytes: databaseSize,
      backupsBytes: [...backups, ...safetyCopies].reduce((sum, e) => sum + e.sizeBytes, 0),
      freeBytes: free,
    },
    running: currentJob,
    lastSuccess: status.lastSuccess,
    lastAttempt: status.lastAttempt,
    lastMirror: status.lastMirror,
    lastMirrorSuccessAt: status.lastMirrorSuccessAt,
    lastRestore: status.lastRestore,
    notices: status.notices,
    mirror: settings.mirrorFolder
      ? { folder: settings.mirrorFolder, newestCopyAt: mirrorNewest, sameDrive: isOnSameDrive(settings.mirrorFolder, folders.dataDir) }
      : null,
    nextDueAt: licensed && settings.automatic ? nextDueAt(newestAuto?.createdAt, settings.intervalHours) : null,
    backups,
    safetyCopies,
  };
}
