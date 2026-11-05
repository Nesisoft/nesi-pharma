/**
 * Backups and restore of the SQLite database
 *
 * A backup is a complete, verified copy of pharmacy.db made with SQLite's
 * online backup API (better-sqlite3 db.backup()) on the app's own connection,
 * so it is a consistent snapshot even while the till is in use.
 *
 * On disk, per PC (outside pharmacy.db, so a restore never rewrites them):
 *   <data>/backups/              automatic and manual backups
 *   <data>/safety-copies/        copies taken before updates and restores
 *   <data>/backup-settings.json  schedule, retention, extra copy folder
 *   <data>/backup-status.json    last result of each kind, for display
 *
 * Restore copies a backup INTO the live database with the same backup API.
 * SQLite does that in one write transaction with a rollback journal, so a
 * crash or power cut part-way leaves the previous data intact.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import db, { getDatabaseFile, getMigrationNames } from '../config/database.js';
import { clearSetupCache } from '../middleware/setupGuard.js';
import { clearPermissionCache } from '../middleware/permissions.js';
import { runInMaintenance, isInMaintenance } from '../middleware/maintenance.js';
import { ApiError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('backups');

export const BACKUP_KINDS = ['auto', 'manual', 'pre-update', 'pre-restore'];
const SAFETY_KINDS = new Set(['pre-update', 'pre-restore']);
export const INTERVAL_CHOICES = [2, 4, 8, 12, 24];
export const KEEP_DAYS_RANGE = { min: 3, max: 90 };
const DEFAULT_SETTINGS = { automatic: true, intervalHours: 4, keepDays: 14, mirrorFolder: null };

// Retention
const KEEP_ALL_AUTO_HOURS = 48;
const KEEP_NEWEST_AUTO = 3;
const KEEP_MANUAL = 10;
const KEEP_SAFETY = 5;

// Pages copied per step of the backup API (4 KB pages: ~8 MB per step)
const PAGES_PER_STEP = 2000;

// adurofie-20261105-143012-auto-1a2b3c.db (a clash gets -2, -3, ...)
const FILE_PATTERN = /^adurofie-(\d{8})-(\d{6})-(auto|manual|pre-update|pre-restore)-([0-9a-f]{6})(?:-(\d+))?\.db$/;
const PARTIAL_SUFFIX = '.partial';
const SQLITE_HEADER = 'SQLite format 3\u0000';
const REQUIRED_TABLES = ['organizations', 'users', 'products', 'sales', 'knex_migrations'];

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
    settingsFile: path.join(dataDir, 'backup-settings.json'),
    statusFile: path.join(dataDir, 'backup-status.json'),
  };
}

// ---------------------------------------------------------------------------
// Small file helpers

async function retryFs(operation) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      // Antivirus scanners and cloud sync clients briefly lock new files
      if (!RETRYABLE_FS_CODES.has(error.code) || attempt >= 5) {
        throw error;
      }
      await sleep(200 * attempt);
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

async function writeJsonAtomic(file, value) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(temporary, JSON.stringify(value, null, 2));
  try {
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
      return `The folder ${folder} can't be found. If it is on a USB drive or a network folder, connect it and try again.`;
    case 'ENOSPC':
      return 'There isn\'t enough free space on the drive.';
    case 'EACCES':
    case 'EPERM':
      return `Adurofie PMS isn't allowed to write to ${folder}. Choose another folder.`;
    case 'EBUSY':
      return 'Another program is using the file. Try again in a moment.';
    default:
      return error?.message || 'Unknown error';
  }
}

// ---------------------------------------------------------------------------
// Settings and status

function normalizeSettings(stored) {
  const source = stored && typeof stored === 'object' ? stored : {};
  return {
    version: 1,
    installId: /^[0-9a-f]{6}$/.test(source.installId) ? source.installId : crypto.randomBytes(3).toString('hex'),
    automatic: typeof source.automatic === 'boolean' ? source.automatic : DEFAULT_SETTINGS.automatic,
    intervalHours: INTERVAL_CHOICES.includes(source.intervalHours) ? source.intervalHours : DEFAULT_SETTINGS.intervalHours,
    keepDays:
      Number.isInteger(source.keepDays) && source.keepDays >= KEEP_DAYS_RANGE.min && source.keepDays <= KEEP_DAYS_RANGE.max
        ? source.keepDays
        : DEFAULT_SETTINGS.keepDays,
    mirrorFolder: typeof source.mirrorFolder === 'string' && source.mirrorFolder ? source.mirrorFolder : null,
  };
}

export async function loadSettings() {
  const { dataDir, settingsFile } = getFolders();
  const stored = await readJson(settingsFile);
  const settings = normalizeSettings(stored);
  if (!stored || stored.installId !== settings.installId) {
    // Keep the generated install id: backups made here are named with it
    await fsp.mkdir(dataDir, { recursive: true });
    await writeJsonAtomic(settingsFile, settings);
  }
  return settings;
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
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
      if (isInside(folder, dataDir)) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Choose a folder outside the app\'s data folder, ideally on a USB drive, a network folder or a OneDrive folder.'
        );
      }
      try {
        const stat = await fsp.stat(folder);
        if (!stat.isDirectory()) {
          throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
        }
        // Prove we can write there
        const probe = path.join(folder, `.adurofie-write-test-${crypto.randomBytes(4).toString('hex')}`);
        await fsp.writeFile(probe, 'ok');
        await fsp.rm(probe, { force: true });
      } catch (error) {
        throw new ApiError(400, 'FOLDER_NOT_WRITABLE', describeFsError(error, folder));
      }
      next.mirrorFolder = folder;
    }
  }

  await writeJsonAtomic(settingsFile, next);
  return next;
}

async function readStatus() {
  const { statusFile } = getFolders();
  const stored = await readJson(statusFile);
  return {
    lastSuccess: stored?.lastSuccess && typeof stored.lastSuccess === 'object' ? stored.lastSuccess : {},
    lastFailure: stored?.lastFailure || null,
    lastMirror: stored?.lastMirror || null,
  };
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

function localDayKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Which backups to delete (pure, for tests). entries: backups made by this
 * install in one folder. Keeps:
 * - automatic: everything from the last 48 hours, the newest one of each day
 *   for keepDays days, and always the newest 3 (a PC that was off for weeks
 *   keeps its last backups);
 * - manual: the newest 10;
 * - safety copies: the newest 5 of each kind.
 */
export function selectBackupsToDelete(entries, { keepDays, now = new Date() }) {
  const byKind = new Map();
  for (const entry of entries) {
    if (!byKind.has(entry.kind)) byKind.set(entry.kind, []);
    byKind.get(entry.kind).push(entry);
  }
  const toDelete = [];
  for (const [kind, list] of byKind) {
    const sorted = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
    if (kind === 'auto') {
      const keep = new Set(sorted.slice(0, KEEP_NEWEST_AUTO).map((e) => e.name));
      const recentCutoff = now.getTime() - KEEP_ALL_AUTO_HOURS * 3600 * 1000;
      const firstDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (keepDays - 1));
      const daysSeen = new Set();
      for (const entry of sorted) {
        const created = new Date(entry.createdAt);
        if (created.getTime() >= recentCutoff) {
          keep.add(entry.name);
        }
        const day = localDayKey(created);
        if (created >= firstDay && !daysSeen.has(day)) {
          daysSeen.add(day);
          keep.add(entry.name);
        }
      }
      toDelete.push(...sorted.filter((e) => !keep.has(e.name)));
    } else {
      const limit = kind === 'manual' ? KEEP_MANUAL : KEEP_SAFETY;
      toDelete.push(...sorted.slice(limit));
    }
  }
  return toDelete;
}

async function rotateFolder(folder, settings, { protect = [] } = {}) {
  const protectedPaths = new Set(protect.map((file) => path.resolve(file).toLowerCase()));
  const entries = (await listBackupFiles(folder)).filter(
    (e) => e.installId === settings.installId && !protectedPaths.has(path.resolve(e.path).toLowerCase())
  );
  for (const entry of selectBackupsToDelete(entries, { keepDays: settings.keepDays })) {
    try {
      await retryFs(() => fsp.rm(entry.path, { force: true }));
      log.info({ file: entry.path }, 'Removed old backup');
    } catch (error) {
      log.warn({ err: error, file: entry.path }, 'Could not remove old backup');
    }
  }
}

/**
 * Remove *.partial files left by a backup that was cut off (app closed, power
 * cut). Called at startup, before anything else touches the folders.
 */
export async function cleanupPartialFiles() {
  let folders;
  try {
    folders = getFolders();
  } catch {
    return;
  }
  for (const folder of [folders.backups, folders.safetyCopies]) {
    let names = [];
    try {
      names = await fsp.readdir(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.endsWith(PARTIAL_SUFFIX) && parseBackupName(name.slice(0, -PARTIAL_SUFFIX.length))) {
        await fsp.rm(path.join(folder, name), { force: true }).catch(() => {});
      }
    }
  }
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
 * Copy the source database into destinationFile with the backup API.
 * Retries when SQLite reports the source busy on the first step, in which
 * case better-sqlite3 resolves with totalPages 0 having copied nothing.
 */
async function copyWithBackupApi(source, destinationFile) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = await source.backup(destinationFile, { progress: () => PAGES_PER_STEP });
    if (result.totalPages > 0) {
      return result;
    }
    await sleep(250 * attempt);
  }
  throw new ApiError(503, 'DATABASE_BUSY', 'The database was busy. Try again in a moment.');
}

/**
 * Snapshot the live database into file while holding the app's only pooled
 * connection, so no request can write in between. Returns the row counts and
 * migrations seen at that moment, to verify the copy against.
 */
async function snapshotLiveDatabase(file) {
  const connection = await db.client.acquireConnection();
  try {
    await copyWithBackupApi(connection, file);
    return { counts: countRows(connection), migrations: listAppliedMigrations(connection) };
  } finally {
    await db.client.releaseConnection(connection);
  }
}

/**
 * Open a copy read-only and check it: SQLite integrity check, and the same
 * tables, row counts and migrations as the original
 */
function verifyCopy(file, expected) {
  const copy = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = copy.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new ApiError(500, 'VERIFY_FAILED', `The backup failed its integrity check: ${integrity}`);
    }
    const difference = describeDifference(expected.counts, countRows(copy));
    if (difference) {
      throw new ApiError(500, 'VERIFY_FAILED', `The backup doesn't match the database (${difference})`);
    }
    if (listAppliedMigrations(copy).join('\n') !== expected.migrations.join('\n')) {
      throw new ApiError(500, 'VERIFY_FAILED', 'The backup doesn\'t match the database (schema version)');
    }
  } finally {
    copy.close();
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
        : 'A backup is already running. Try again in a moment.'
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
    try {
      await fsp.access(path.join(folder, name));
    } catch {
      try {
        await fsp.access(path.join(folder, name + PARTIAL_SUFFIX));
      } catch {
        return name;
      }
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
  const partial = target + PARTIAL_SUFFIX;
  try {
    const stat = await fsp.stat(folder);
    if (!stat.isDirectory()) {
      throw Object.assign(new Error(`${folder} is not a folder`), { code: 'ENOTDIR' });
    }
    await fsp.copyFile(file, partial);
    const [original, copy] = await Promise.all([sha256(file), sha256(partial)]);
    if (original !== copy) {
      throw new Error('The copy doesn\'t match the original');
    }
    await retryFs(() => fsp.rename(partial, target));
    await rotateFolder(folder, settings);
    return { ok: true, folder, file: target, error: null };
  } catch (error) {
    await fsp.rm(partial, { force: true }).catch(() => {});
    log.warn({ err: error, folder }, 'Could not copy the backup to the extra folder');
    return { ok: false, folder, file: null, error: describeFsError(error, folder) };
  }
}

/**
 * protect: files rotation must keep whatever their age (the backup about to
 * be restored, which may itself be an old safety copy)
 */
async function createBackupUnlocked(kind, { protect = [] } = {}) {
  if (!BACKUP_KINDS.includes(kind)) {
    throw new Error(`Unknown backup kind: ${kind}`);
  }
  const folders = getFolders();
  const settings = await loadSettings();
  const folder = SAFETY_KINDS.has(kind) ? folders.safetyCopies : folders.backups;
  let partial = null;
  try {
    await fsp.mkdir(folder, { recursive: true });
    const name = await nextFileName(folder, kind, settings.installId);
    const file = path.join(folder, name);
    partial = file + PARTIAL_SUFFIX;

    const expected = await snapshotLiveDatabase(partial);
    verifyCopy(partial, expected);
    await retryFs(() => fsp.rename(partial, file));
    partial = null;

    const backup = await describeFile(file);
    const mirror = !SAFETY_KINDS.has(kind) && settings.mirrorFolder ? await copyToMirror(file, settings) : null;
    await rotateFolder(folder, settings, { protect });
    await updateStatus((status) => {
      status.lastSuccess[kind] = { at: new Date().toISOString(), name: backup.name, sizeBytes: backup.sizeBytes };
      if (status.lastFailure?.kind === kind) {
        status.lastFailure = null;
      }
      if (mirror) {
        status.lastMirror = { at: new Date().toISOString(), ...mirror };
      }
    });
    log.info({ file, kind, sizeBytes: backup.sizeBytes, mirror: mirror?.ok ?? null }, 'Backup created');
    return { backup, mirror };
  } catch (error) {
    if (partial) {
      await fsp.rm(partial, { force: true }).catch(() => {});
    }
    const message = error instanceof ApiError ? error.message : describeFsError(error, folder);
    await updateStatus((status) => {
      status.lastFailure = { at: new Date().toISOString(), kind, code: error.code || 'BACKUP_FAILED', message };
    });
    log.error({ err: error, kind }, 'Backup failed');
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(500, 'BACKUP_FAILED', `The backup failed: ${message}`);
  }
}

export function createBackup(kind) {
  return withJobLock(kind, () => createBackupUnlocked(kind));
}

/**
 * At startup, before migrations change an existing database, keep a copy of
 * it. A failure is logged and recorded but does not stop the app from
 * starting (it is no worse than having no copy, which was the case before).
 */
export async function takePreUpdateSafetyCopy() {
  let completed;
  let pending;
  try {
    [completed, pending] = await db.migrate.list();
  } catch (error) {
    // e.g. a database from a newer version: migrate.latest() reports it
    return { skipped: true };
  }
  if (!pending.length || !completed.length) {
    return { skipped: true };
  }
  try {
    const result = await createBackup('pre-update');
    log.info({ file: result.backup.path, pending: pending.length }, 'Safety copy taken before updating the database');
    return result;
  } catch (error) {
    log.error({ err: error }, 'Safety copy before the database update failed; updating anyway');
    return { failed: true, error: error.message };
  }
}

// ---------------------------------------------------------------------------
// Inspecting a backup file

async function readHeader(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buffer, 0, 16, 0);
    return buffer.subarray(0, bytesRead).toString('latin1');
  } finally {
    await handle.close();
  }
}

/**
 * Check a file the user picked and describe what it contains. Read-only.
 * Throws ApiError with a code the UI turns into a message.
 */
export async function inspectBackup(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim() || !path.isAbsolute(filePath.trim())) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a backup file.');
  }
  const file = path.resolve(filePath.trim());

  if (/\.json$/i.test(file)) {
    throw new ApiError(
      400,
      'LEGACY_JSON_BACKUP',
      'This is an old .json backup from an earlier version. Those files are incomplete and can\'t be restored. Choose a .db backup instead.'
    );
  }
  const liveFile = getDatabaseFile();
  if (liveFile && path.resolve(liveFile).toLowerCase() === file.toLowerCase()) {
    throw new ApiError(400, 'NOT_A_BACKUP', 'That is the database the app is using now. Choose a backup file.');
  }

  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw new ApiError(404, 'BACKUP_NOT_FOUND', `The file ${file} can't be found. If it is on a USB drive, connect it and try again.`);
  }
  if (!stat.isFile()) {
    throw new ApiError(400, 'NOT_A_BACKUP', 'Choose a backup file, not a folder.');
  }
  if ((await readHeader(file)) !== SQLITE_HEADER) {
    throw new ApiError(400, 'NOT_A_BACKUP', 'This file isn\'t an Adurofie PMS backup.');
  }

  let copy;
  try {
    copy = new Database(file, { readonly: true, fileMustExist: true });
  } catch (error) {
    throw new ApiError(400, 'BACKUP_CORRUPT', `This backup can't be opened (${error.message}). Choose another backup.`);
  }
  try {
    let integrity;
    try {
      integrity = copy.pragma('integrity_check', { simple: true });
    } catch (error) {
      integrity = error.message;
    }
    if (integrity !== 'ok') {
      throw new ApiError(400, 'BACKUP_CORRUPT', 'This backup is damaged and can\'t be restored. Choose another backup.');
    }

    const tables = new Set(listTables(copy));
    if (REQUIRED_TABLES.some((table) => !tables.has(table))) {
      throw new ApiError(400, 'NOT_A_BACKUP', 'This file isn\'t an Adurofie PMS backup.');
    }

    const applied = listAppliedMigrations(copy);
    const known = new Set(getMigrationNames());
    if (applied.some((name) => !known.has(name))) {
      throw new ApiError(
        409,
        'BACKUP_TOO_NEW',
        'This backup was made by a newer version of Adurofie PMS. Update the app on this PC first, then restore it.'
      );
    }

    const activeAdmins = copy
      .prepare("SELECT count(*) FROM users WHERE role = 'admin' AND is_active = 1")
      .pluck()
      .get();
    if (!activeAdmins) {
      throw new ApiError(400, 'BACKUP_HAS_NO_ADMIN', 'This backup has no active administrator account, so nobody could sign in after restoring it.');
    }

    const organizations = copy.prepare('SELECT id, name FROM organizations ORDER BY created_at').all();
    const count = (table, where = '') =>
      tables.has(table) ? copy.prepare(`SELECT count(*) FROM ${quoteIdentifier(table)} ${where}`).pluck().get() : 0;
    const lastSaleAt = copy.prepare('SELECT max(created_at) FROM sales').pluck().get() || null;
    const parsed = parseBackupName(path.basename(file));

    return {
      file: {
        name: path.basename(file),
        path: file,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        createdAt: parsed ? parsed.createdAt.toISOString() : null,
        kind: parsed?.kind || null,
      },
      organization: organizations[0] ? { id: organizations[0].id, name: organizations[0].name } : null,
      organizationCount: organizations.length,
      counts: {
        users: count('users', 'WHERE is_active = 1'),
        products: count('products'),
        customers: count('customers'),
        sales: count('sales'),
      },
      lastSaleAt,
      schema: applied.length === known.size ? 'same' : 'older',
    };
  } finally {
    copy.close();
  }
}

// ---------------------------------------------------------------------------
// Restore

/**
 * Replace the live database with sourceFile, in place, while holding the
 * app's connection. One SQLite write transaction: all or nothing.
 */
async function copyIntoLiveDatabase(sourceFile) {
  const liveFile = getDatabaseFile();
  const connection = await db.client.acquireConnection();
  let source = null;
  try {
    source = new Database(sourceFile, { readonly: true, fileMustExist: true });
    const expected = countRows(source);
    await copyWithBackupApi(source, liveFile);
    source.close();
    source = null;

    // Check through the app's own connection that it now sees the backup
    const integrity = connection.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new ApiError(500, 'RESTORE_FAILED', `The restored database failed its integrity check: ${integrity}`);
    }
    const difference = describeDifference(expected, countRows(connection));
    if (difference) {
      throw new ApiError(500, 'RESTORE_FAILED', `The restored database doesn't match the backup (${difference})`);
    }
  } finally {
    if (source) {
      source.close();
    }
    await db.client.releaseConnection(connection);
  }
}

/**
 * Restore a backup over the current data.
 * - beforeRestore: async check run inside the lock (first-run setup uses it
 *   to make sure the PC is still not set up)
 * - ownRequests: in-flight requests belonging to the caller (1 from a route)
 */
export async function restoreBackup(filePath, { beforeRestore = null, ownRequests = 0 } = {}) {
  return withJobLock('restore', () =>
    runInMaintenance(
      async () => {
        if (beforeRestore) {
          await beforeRestore();
        }
        const preview = await inspectBackup(filePath);

        // Keep what is there now, unless this is a fresh install with no data
        const users = await db('users').count('id as count').first();
        let safetyCopy = null;
        if (Number(users?.count || 0) > 0) {
          safetyCopy = (await createBackupUnlocked('pre-restore', { protect: [preview.file.path] })).backup;
        }

        await copyIntoLiveDatabase(preview.file.path);

        try {
          await db.migrate.latest();
        } catch (error) {
          log.error({ err: error }, 'Migrations failed after restore');
          if (safetyCopy) {
            await copyIntoLiveDatabase(safetyCopy.path);
            log.warn({ file: safetyCopy.path }, 'Put the previous data back after a failed restore');
          }
          throw new ApiError(
            500,
            'RESTORE_MIGRATION_FAILED',
            safetyCopy
              ? 'The backup couldn\'t be updated to this version, so nothing was changed.'
              : 'The backup couldn\'t be updated to this version.'
          );
        }

        // Everyone signs in again; cached setup state and permissions are stale
        await db('sessions').delete();
        clearSetupCache();
        clearPermissionCache();

        log.info({ file: preview.file.path, safetyCopy: safetyCopy?.path || null }, 'Backup restored');
        return { restored: preview, safetyCopy };
      },
      { ownRequests }
    )
  );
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
 * Is an automatic backup due? (pure, for tests)
 */
export function isBackupDue({ newestAutoAt, intervalHours, lastFailureAt = null, now = new Date() }) {
  if (lastFailureAt && now.getTime() - new Date(lastFailureAt).getTime() < RETRY_AFTER_FAILURE_MS) {
    return false;
  }
  if (!newestAutoAt) {
    return true;
  }
  return now.getTime() - new Date(newestAutoAt).getTime() >= intervalHours * 3600 * 1000;
}

function nextDueAt(newestAutoAt, intervalHours) {
  if (!newestAutoAt) {
    return new Date().toISOString();
  }
  return new Date(new Date(newestAutoAt).getTime() + intervalHours * 3600 * 1000).toISOString();
}

/**
 * Run an automatic backup if one is due. Returns why it did or didn't run.
 */
export async function runScheduledBackupIfDue(now = new Date()) {
  if (currentJob || isInMaintenance()) {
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
  const newestAuto = (await listBackupFiles(backups)).find(
    (entry) => entry.kind === 'auto' && entry.installId === settings.installId
  );
  const status = await readStatus();
  const lastFailureAt = status.lastFailure?.kind === 'auto' ? status.lastFailure.at : null;
  if (!isBackupDue({ newestAutoAt: newestAuto?.createdAt, intervalHours: settings.intervalHours, lastFailureAt, now })) {
    return { ran: false, reason: 'not-due' };
  }
  const result = await createBackup('auto');
  return { ran: true, result };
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
// Overview for the Settings page

export async function getBackupOverview() {
  const folders = getFolders();
  const settings = await loadSettings();
  const [status, backups, safetyCopies, licensed] = await Promise.all([
    readStatus(),
    listBackupFiles(folders.backups),
    listBackupFiles(folders.safetyCopies),
    isBackupLicensed(),
  ]);
  const newestAuto = backups.find((entry) => entry.kind === 'auto' && entry.installId === settings.installId);
  return {
    licensed,
    settings: {
      automatic: settings.automatic,
      intervalHours: settings.intervalHours,
      keepDays: settings.keepDays,
      mirrorFolder: settings.mirrorFolder,
    },
    choices: { intervalHours: INTERVAL_CHOICES, keepDays: KEEP_DAYS_RANGE },
    folders: { backups: folders.backups, safetyCopies: folders.safetyCopies },
    running: currentJob,
    lastSuccess: status.lastSuccess,
    lastFailure: status.lastFailure,
    lastMirror: status.lastMirror,
    nextDueAt: licensed && settings.automatic ? nextDueAt(newestAuto?.createdAt, settings.intervalHours) : null,
    backups,
    safetyCopies,
  };
}
