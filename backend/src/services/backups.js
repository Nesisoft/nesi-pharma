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
 *   <data>/backup-key.json        the key of encrypted copies (backupEncryption.js)
 *   <data>/attachments/           photos and scans (services/attachments.js)
 *
 * Attachments have a backup track of their own (1.5.0, owner's decision):
 * their files never change, so each is copied once, encrypted, to
 * <extra folder>/adurofie-attachments/<installId>/<name>.enc (with every
 * backup, the scheduled checks and the backup at closing, a time-limited
 * share at a time), and a restore brings back the files the restored
 * database names (bringBackAttachments) from the extra folder it came from
 * or from another PC's data folder. Backups on this PC hold the database only.
 *
 * Copies in the extra folder are encrypted (1.5.0, owner's decision): none
 * is made there until a backup password is set (BACKUP_PASSWORD_REQUIRED),
 * and an encrypted copy (name ending .db.enc) is restored by decrypting it
 * into restore-staging first, with this PC's key or the backup password /
 * recovery key of the PC that made it (backup_password). Backups on this PC
 * and safety copies stay plain .db files.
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
import { checkMoneyStorage } from '../utils/moneyDb.js';
import db, { getDatabaseFile, getMigrationNames } from '../config/database.js';
import { pauseCapture, ensureChangeCapture } from '../sync/changeCapture.js';
import { recordsForCloud } from '../sync/cloudLinkFile.js';
import { clearSetupCache } from '../middleware/setupGuard.js';
import { clearPermissionCache } from '../middleware/permissions.js';
import { runInMaintenance, isInMaintenance, getInFlightCount } from '../middleware/maintenance.js';
import { ApiError, createAuditLog } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';
import { effectiveFeatures } from './entitlement.js';
import {
  ENCRYPTED_SUFFIX,
  isEncryptedHeader,
  loadBackupKey,
  setUpBackupKey,
  changeBackupPassword as changeKeyPassword,
  renewRecoveryKey,
  encryptBackupFile,
  readEncryptedHeader,
  keyForBackup,
  decryptBackupFile,
  decryptedSha256,
} from './backupEncryption.js';
import { listStoredFiles, referencedFiles, placeStoredFile, hasStoredFile, storedName, storedPath } from './attachments.js';

const log = createLogger('backups');

export const BACKUP_KINDS = ['auto', 'manual', 'pre-update', 'pre-restore'];
const SAFETY_KINDS = new Set(['pre-update', 'pre-restore']);
export const INTERVAL_CHOICES = [2, 4, 8, 12, 24];
export const KEEP_DAYS_RANGE = { min: 3, max: 90 };
// onClose: also back up when the app closes (only while automatic is on)
const DEFAULT_SETTINGS = { automatic: true, onClose: true, intervalHours: 2, keepDays: 14, mirrorFolder: null };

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

// The backup made when the app closes: the extra folder gets it if its newest
// copy is over an hour old, and a folder that doesn't answer within 3 s is
// skipped (an offline network folder must not hold the closing window)
const CLOSE_MIRROR_MIN_HOURS = 1;
const CLOSE_FOLDER_TIMEOUT_MS = 3 * 1000;
// How long the backup at closing waits for another backup that is running
const CLOSE_WAIT_FOR_JOB_MS = 60 * 1000;

// Attachments in the extra folder: <folder>/adurofie-attachments/<installId>/.
// Each run copies for at most this long; what is left goes next time.
export const MIRROR_ATTACHMENTS_DIR = 'adurofie-attachments';
const ATTACHMENT_COPY_LIMIT_MS = 2 * 60 * 1000;
const CLOSE_ATTACHMENT_COPY_LIMIT_MS = 20 * 1000;

// Free space to leave on the drive besides the copy itself
const SPACE_MARGIN_BYTES = 512 * 1024 * 1024;

// Pages copied per step of the backup API (4 KB pages: ~8 MB per step).
// Tests that stop the backend in the middle of a backup make the steps tiny
// (ADUROFIE_TEST_BACKUP_PAGES_PER_STEP), so the backup is still running on a
// fast PC when they stop it.
const PAGES_PER_STEP = Number.parseInt(process.env.ADUROFIE_TEST_BACKUP_PAGES_PER_STEP, 10) || 2000;
// The journal mode the app runs the live database in (ROADMAP 1.4 may change it)
const APP_JOURNAL_MODE = 'delete';

// adurofie-20261105-143012-auto-1a2b3c.db (a clash gets -2, -3, ...); an
// encrypted copy in the extra folder adds .enc
const FILE_PATTERN = /^adurofie-(\d{8})-(\d{6})-(auto|manual|pre-update|pre-restore)-([0-9a-f]{6})(?:-(\d+))?\.db(\.enc)?$/;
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
    keyFile: path.join(dataDir, 'backup-key.json'),
    attachments: path.join(dataDir, 'attachments'),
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
  const [, day, time, kind, installId, , encrypted] = match;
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
  return { kind, installId, createdAt, encrypted: Boolean(encrypted) };
}

// What Windows reports for a network folder or drive that doesn't answer
// (an offline \\server\share gives "UNKNOWN: unknown error")
const UNREACHABLE_CODES = new Set(['UNKNOWN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED', 'ECONNRESET', 'EIO']);

function isNetworkPath(folder) {
  return typeof folder === 'string' && /^(\\\\|\/\/)[^\\/]/.test(folder);
}

/**
 * Plain-language reason for a file system error
 */
export function describeFsError(error, folder) {
  const unreachable = `The folder ${folder} can't be reached. Check that the network folder or drive is connected.`;
  if (UNREACHABLE_CODES.has(error?.code)) {
    return unreachable;
  }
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
      // Any other system error on \\server\share is most likely the network
      return error?.code && isNetworkPath(folder) ? unreachable : error?.message || 'Unknown error';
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
    onClose: typeof source.onClose === 'boolean' ? source.onClose : DEFAULT_SETTINGS.onClose,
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

const folderTimedOut = () => Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });

async function probeFolder(folder) {
  const stat = await fsp.stat(folder);
  if (!stat.isDirectory()) {
    throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
  }
  const probe = path.join(folder, `.adurofie-write-test-${crypto.randomBytes(4).toString('hex')}`);
  await fsp.writeFile(probe, 'ok');
  await fsp.rm(probe, { force: true });
}

// Tests replace the probe to stand in for a network folder that never answers
let folderProbe = probeFolder;
export function setFolderProbeForTests(probe) {
  folderProbe = probe || probeFolder;
}

/**
 * Can the app write in folder? A folder that doesn't answer within timeoutMs
 * (an offline network folder, a sleeping drive) fails with ETIMEDOUT.
 */
async function checkFolderWritable(folder, { timeoutMs = FOLDER_RESPONSE_TIMEOUT_MS } = {}) {
  await withTimeout(folderProbe(folder), timeoutMs, folderTimedOut());
}

/**
 * The settings the Settings page shows and edits
 */
export function publicSettings(settings) {
  return {
    automatic: settings.automatic,
    onClose: settings.onClose,
    intervalHours: settings.intervalHours,
    keepDays: settings.keepDays,
    mirrorFolder: settings.mirrorFolder,
  };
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
  if (patch.onClose !== undefined) {
    if (typeof patch.onClose !== 'boolean') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'onClose must be true or false');
    }
    next.onClose = patch.onClose;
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
      if (!(await loadBackupKey(getFolders().keyFile))) {
        throw new ApiError(409, 'BACKUP_PASSWORD_REQUIRED', 'Set a backup password first: copies in the extra folder are encrypted with it.');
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

/**
 * readStatus() keeps only these keys, so a new one must be added here.
 * lastClose: the backup when the app last closed, { startedAt, ok: null }
 * while it runs (still null at the next start: the app was closed before it
 * finished), then { at, ran, ok, reason, name, durationMs, mirror }.
 */
function emptyStatus() {
  return {
    lastSuccess: {},
    lastAttempt: {},
    lastMirror: null,
    lastMirrorSuccessAt: null,
    lastRestore: null,
    lastClose: null,
    preUpdate: null,
    notices: [],
    // Attachments: the last copy to the extra folder, how many files it holds
    // ({ folder, installId, count }) and the last bring-back after a restore
    lastAttachmentMirror: null,
    attachmentsInMirror: null,
    lastAttachmentRestore: null,
  };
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
        encrypted: parsed.encrypted,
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

// SQLite's total_changes(): rows this connection has inserted, updated or
// deleted since it opened. O(1), no table is read.
function totalChanges(connection) {
  return connection.prepare('SELECT total_changes()').pluck().get();
}

/**
 * Snapshot the live database into file while holding the app's only pooled
 * connection, so no request can write in between. Returns the row counts and
 * migrations seen at that moment, to check the copy against, and the change
 * count the copy holds (see changedSinceLastBackup). before(connection):
 * run on that connection right before the copy (copyDatabaseForCloud).
 */
async function snapshotLiveDatabase(file, { before = null } = {}) {
  const connection = await db.client.acquireConnection();
  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (before) before(connection);
      // totalPages 0: another program held a lock and nothing was copied
      const result = await connection.backup(file, { progress: () => PAGES_PER_STEP });
      if (result.totalPages > 0) {
        return {
          counts: countRows(connection),
          migrations: listAppliedMigrations(connection),
          changes: { connection, count: totalChanges(connection) },
        };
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

// The job running now (auto, manual, pre-update, pre-restore, restore,
// mirror, setup) and, for a restore, its phase: 'checking' (the backup is
// copied here and checked; nothing has changed yet), 'replacing' (inside
// maintenance: the safety copy, then the copy into the live file) and
// 'finishing' (the copy committed; migrations and records). The desktop app
// follows these (src/index.js forwards them) to decide what closing does.
let currentJob = null;
let currentPhase = null;
let currentJobDone = null;
const jobListeners = new Set();

export function getCurrentJob() {
  return currentJob;
}

export function getJobState() {
  return { job: currentJob, phase: currentPhase };
}

/**
 * Call listener({ job, phase }) whenever a job starts, changes phase or ends.
 * Returns a function that stops listening.
 */
export function onJobChange(listener) {
  jobListeners.add(listener);
  return () => jobListeners.delete(listener);
}

function publishJobState() {
  const state = getJobState();
  for (const listener of jobListeners) {
    try {
      listener(state);
    } catch (error) {
      log.warn({ err: error }, 'A job listener failed');
    }
  }
}

function setJobPhase(phase) {
  if (currentJob && currentPhase !== phase) {
    currentPhase = phase;
    publishJobState();
  }
}

/**
 * Resolves when no job is running (at once if none is)
 */
export function waitForCurrentJob() {
  return currentJobDone || Promise.resolve();
}

export async function withJobLock(kind, fn, { phase = null } = {}) {
  if (currentJob) {
    throw new ApiError(
      409,
      'JOB_IN_PROGRESS',
      currentJob === 'restore'
        ? 'A backup is being restored. Wait for it to finish.'
        : currentJob === 'cloud'
          ? "The pharmacy's data is being copied for the cloud. Wait a minute and try again."
          : 'A backup is being made right now. Wait a minute and try again.'
    );
  }
  currentJob = kind;
  currentPhase = phase;
  let done;
  currentJobDone = new Promise((resolve) => {
    done = resolve;
  });
  publishJobState();
  try {
    return await fn();
  } finally {
    currentJob = null;
    currentPhase = null;
    currentJobDone = null;
    done();
    publishJobState();
  }
}

// ---------------------------------------------------------------------------
// What changed since the last backup (for the backup when the app closes)
//
// The app has one pooled connection, so the same connection with the same
// total_changes() as when the last backup was taken means nothing was saved
// since. null: unknown (treated as changed). A new connection counts as
// changed too.
let backedUpState = null;
// The data this start found was saved after the newest backup (the PC was
// switched off with Adurofie open, "Close now" or the time limit cut the
// backup at closing short, the app crashed): the first scheduled check backs
// it up, however recent the last automatic backup is
let earlierWorkNotBackedUp = false;

async function readChangeState() {
  const connection = await db.client.acquireConnection();
  try {
    return { connection, count: totalChanges(connection) };
  } finally {
    await db.client.releaseConnection(connection);
  }
}

/**
 * Has anything been saved since the last automatic or manual backup made by
 * this run of the app (or since a start whose data was already backed up)?
 * A sign-in or the licence check count too: when in doubt, back up.
 */
export async function changedSinceLastBackup() {
  if (!backedUpState) {
    return true;
  }
  const { connection, count } = await readChangeState();
  return connection !== backedUpState.connection || count !== backedUpState.count;
}

/**
 * Called by initializeDatabase() once the app has started. Data saved in an
 * earlier run counts as backed up only if the newest backup on this PC was
 * started after pharmacy.db was last written (its time, read before this
 * start wrote to the file). Otherwise - the PC was switched off with
 * Adurofie open, "Close now" was used, the app crashed - the first scheduled
 * check backs it up (runScheduledBackupIfDue), and so does closing.
 */
export async function recordStartupBaseline({ databaseModifiedMs = null, now = new Date() } = {}) {
  backedUpState = null;
  earlierWorkNotBackedUp = false;
  if (!databaseModifiedMs) {
    return false;
  }
  try {
    const { backups, settingsFile } = getFolders();
    const installId = (await readJson(settingsFile))?.installId || null;
    const newest = newestNotInFuture(
      await listBackupFiles(backups),
      (entry) => ['auto', 'manual'].includes(entry.kind) && (!installId || entry.installId === installId),
      now
    );
    // A backup's name records when it started, to the second, rounded down:
    // anything written before then is in it
    if (!newest || new Date(newest.createdAt).getTime() <= databaseModifiedMs) {
      earlierWorkNotBackedUp = true;
      return false;
    }
    backedUpState = await readChangeState();
    return true;
  } catch (error) {
    log.warn({ err: error }, 'Could not tell whether the data was backed up before this start');
    return false;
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
 * folderTimeoutMs bounds each look at the folder (not the copy itself).
 */
async function copyToMirror(file, settings, { folderTimeoutMs = FOLDER_RESPONSE_TIMEOUT_MS } = {}) {
  const folder = settings.mirrorFolder;
  const target = path.join(folder, path.basename(file) + ENCRYPTED_SUFFIX);
  const partial = target + '.partial';
  // Encrypted with this PC's key: none until a backup password is set
  const key = await loadBackupKey(getFolders().keyFile);
  if (!key) {
    return { ok: false, folder, file: null, code: 'BACKUP_PASSWORD_REQUIRED', error: 'Set a backup password in Settings > Backup: copies in the extra folder are encrypted with it.' };
  }
  try {
    await checkFolderWritable(folder, { timeoutMs: folderTimeoutMs });
    const size = (await fsp.stat(file)).size;
    const free = await withTimeout(freeBytes(folder), folderTimeoutMs, folderTimedOut());
    if (free !== null && free < size + 64 * 1024 * 1024) {
      throw Object.assign(new Error('not enough space'), { code: 'ENOSPC' });
    }
    await withTimeout(
      removePartials(folder, { installId: settings.installId, olderThanMs: 60 * 60 * 1000 }),
      folderTimeoutMs,
      folderTimedOut()
    );
    await encryptBackupFile(file, partial, key, { name: path.basename(file) });
    await syncFile(partial);
    // The copy decrypts to the backup, byte for byte
    const [original, copy] = await Promise.all([sha256(file), decryptedSha256(partial, key.dataKey)]);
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

// ---------------------------------------------------------------------------
// Attachments in the extra folder

/** This PC's attachments in the extra folder */
const mirrorAttachmentsFolder = (settings) => path.join(settings.mirrorFolder, MIRROR_ATTACHMENTS_DIR, settings.installId);

/**
 * Copy the attachments the extra folder doesn't have yet, each encrypted
 * like a backup copy and checked against its name (the SHA-256 of the
 * photo), for at most limitMs. Never throws. Returns null when there is
 * nothing to do (no extra folder, no attachments), else { ok, folder,
 * copied, pending, total, damaged, error }.
 */
async function copyAttachmentsToMirror(settings, { folderTimeoutMs = FOLDER_RESPONSE_TIMEOUT_MS, limitMs = ATTACHMENT_COPY_LIMIT_MS } = {}) {
  const folder = settings.mirrorFolder;
  if (!folder) return null;
  const folders = getFolders();
  let stored;
  try {
    stored = await listStoredFiles(folders.attachments);
  } catch (error) {
    log.warn({ err: error }, 'Could not list the attachments on this PC');
    return null;
  }
  if (!stored.length) return null;
  const total = stored.length;
  const key = await loadBackupKey(folders.keyFile);
  if (!key) {
    return { ok: false, folder, copied: 0, pending: total, total, damaged: 0, code: 'BACKUP_PASSWORD_REQUIRED', error: 'Set a backup password in Settings > Backup: copies in the extra folder are encrypted with it.' };
  }
  const deadline = Date.now() + limitMs;
  const target = mirrorAttachmentsFolder(settings);
  let copied = 0;
  let pending = total;
  let damaged = 0;
  try {
    await checkFolderWritable(folder, { timeoutMs: folderTimeoutMs });
    await withTimeout(fsp.mkdir(target, { recursive: true }), folderTimeoutMs, folderTimedOut());
    const there = new Set(await withTimeout(fsp.readdir(target), folderTimeoutMs, folderTimedOut()));
    // A copy cut off last time
    for (const name of there) {
      if (name.endsWith('.partial')) await fsp.rm(path.join(target, name), { force: true }).catch(() => {});
    }
    const missing = stored.filter((file) => !there.has(file.name + ENCRYPTED_SUFFIX));
    pending = missing.length;
    if (missing.length) {
      const needed = missing.reduce((sum, file) => sum + file.sizeBytes, 0);
      const free = await withTimeout(freeBytes(folder), folderTimeoutMs, folderTimedOut());
      if (free !== null && free < needed + 64 * 1024 * 1024) {
        throw Object.assign(new Error('not enough space'), { code: 'ENOSPC' });
      }
    }
    for (const file of missing) {
      if (Date.now() > deadline) break;
      // A file on this PC that no longer matches its name is damaged: never copy it
      const original = await sha256(file.path);
      if (original !== file.sha256) {
        damaged += 1;
        log.error({ file: file.path }, 'An attachment on this PC is damaged: it no longer matches its name');
        continue;
      }
      const copy = path.join(target, file.name + ENCRYPTED_SUFFIX);
      const partial = copy + '.partial';
      try {
        await encryptBackupFile(file.path, partial, key, { name: file.name });
        await syncFile(partial);
        if ((await decryptedSha256(partial, key.dataKey)) !== original) {
          throw new Error('The copy doesn\'t match the original');
        }
        await retryFs(() => fsp.rename(partial, copy));
      } catch (error) {
        await fsp.rm(partial, { force: true }).catch(() => {});
        throw error;
      }
      copied += 1;
      pending -= 1;
    }
    return { ok: damaged === 0, folder, copied, pending, total, damaged, error: damaged ? `${damaged} photo(s) on this PC are damaged and weren't copied.` : null };
  } catch (error) {
    log.warn({ err: error, folder }, 'Could not copy the attachments to the extra folder');
    return { ok: false, folder, copied, pending, total, damaged, error: describeFsError(error, folder) };
  }
}

// Record a copy of attachments: the result, and how many the folder now holds
function recordAttachmentMirrorIn(status, settings, result, at = new Date().toISOString()) {
  if (!result) return;
  status.lastAttachmentMirror = { at, ...result };
  status.attachmentsInMirror = { folder: settings.mirrorFolder, installId: settings.installId, count: result.total - result.pending - (result.damaged || 0), at };
}

/**
 * Does the extra folder lack attachments this PC has? From the last copy's
 * record, so a scheduled check doesn't read the folder when nothing is new.
 */
async function attachmentsBehind(settings, status) {
  if (!settings.mirrorFolder) return false;
  let stored;
  try {
    stored = await listStoredFiles(getFolders().attachments);
  } catch {
    return false;
  }
  if (!stored.length) return false;
  const known = status.attachmentsInMirror;
  const sameFolder = known && known.installId === settings.installId && samePath(known.folder, settings.mirrorFolder);
  return !sameFolder || stored.length > known.count || Boolean(status.lastAttachmentMirror && !status.lastAttachmentMirror.ok);
}

// The bring-back running after a restore (one at a time)
let attachmentRestoreJob = null;

/**
 * The folders a restore of `backupFile` may find its attachments in: the
 * folder it is in (an extra folder: adurofie-attachments/), the data folder
 * it came from (a backups/ or safety-copies/ folder of another PC's data,
 * with attachments/ beside it), and this PC's extra folder.
 */
async function attachmentSourcesFor(backupFile) {
  const sources = [];
  if (backupFile) {
    const folder = path.dirname(path.resolve(backupFile));
    sources.push(folder);
    if (['backups', 'safety-copies'].includes(path.basename(folder).toLowerCase())) sources.push(path.dirname(folder));
  }
  const settings = await loadSettings().catch(() => null);
  if (settings?.mirrorFolder) sources.push(settings.mirrorFolder);
  return sources;
}

/**
 * Where attachments can be in these folders: encrypted copies
 * (adurofie-attachments/<id>/, or such a folder chosen itself) and plain
 * stores (a data folder's attachments/, or an attachments folder itself).
 * This PC's own store is never a source.
 */
async function attachmentLocations(sources) {
  const own = getFolders().attachments;
  const encrypted = [];
  const plain = [];
  const isDir = async (dir) => (await fsp.stat(dir).catch(() => null))?.isDirectory() || false;
  const subfolders = async (dir) => (await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  for (const source of [...new Set(sources.filter(Boolean).map((s) => path.resolve(s)))]) {
    if (!(await isDir(source))) continue;
    const mirrorRoot = path.join(source, MIRROR_ATTACHMENTS_DIR);
    if (await isDir(mirrorRoot)) encrypted.push(...(await subfolders(mirrorRoot)));
    if (path.basename(source).toLowerCase() === MIRROR_ATTACHMENTS_DIR) encrypted.push(...(await subfolders(source)));
    if (path.basename(path.dirname(source)).toLowerCase() === MIRROR_ATTACHMENTS_DIR) encrypted.push(source);
    for (const store of [path.join(source, 'attachments'), source]) {
      if (!samePath(store, own) && (await isDir(store))) plain.push(store);
    }
  }
  return { encrypted: [...new Set(encrypted)], plain: [...new Set(plain)] };
}

/**
 * Bring back the attachment files the database names and this PC doesn't
 * have, from these folders (sources). Encrypted copies open with this PC's
 * key, else `secret` (the backup password or recovery key of the PC that
 * made them); each file is checked against its name before it is kept.
 * Records status.lastAttachmentRestore. Returns { restored, missing, code?,
 * message? } (code BACKUP_PASSWORD_NEEDED / BACKUP_PASSWORD_WRONG when the
 * copies need another password).
 */
export async function bringBackAttachments({ sources = [], secret = null } = {}) {
  const folders = getFolders();
  const wanted = [];
  for (const file of await referencedFiles(db)) {
    if (!(await hasStoredFile(file.sha256, file.ext, folders.attachments))) wanted.push(file);
  }
  let restored = 0;
  let problem = null;
  if (wanted.length) {
    const { encrypted, plain } = await attachmentLocations(sources);
    const localKey = await loadBackupKey(folders.keyFile);
    const keys = new Map();
    for (const file of wanted) {
      const name = storedName(file.sha256, file.ext);
      let found = false;
      for (const store of plain) {
        const from = storedPath(file.sha256, file.ext, store);
        if (!(await fsp.stat(from).catch(() => null))?.isFile()) continue;
        try {
          await placeStoredFile(file.sha256, file.ext, (temporary) => fsp.copyFile(from, temporary), folders.attachments);
          found = true;
          break;
        } catch (error) {
          log.warn({ err: error, file: from }, 'Could not bring an attachment back');
        }
      }
      if (!found && !problem) {
        for (const dir of encrypted) {
          const from = path.join(dir, name + ENCRYPTED_SUFFIX);
          if (!(await fsp.stat(from).catch(() => null))?.isFile()) continue;
          try {
            const { header, prefixBytes, size } = await readEncryptedHeader(from);
            let dataKey = keys.get(header.keyId);
            if (!dataKey) {
              dataKey = await keyForBackup(header, { localKey, secret });
              keys.set(header.keyId, dataKey);
            }
            await placeStoredFile(file.sha256, file.ext, (temporary) => decryptBackupFile(from, temporary, { dataKey, header, prefixBytes, size }), folders.attachments);
            found = true;
            break;
          } catch (error) {
            if (['BACKUP_PASSWORD_NEEDED', 'BACKUP_PASSWORD_WRONG'].includes(error.code)) {
              problem = { code: error.code, message: error.code === 'BACKUP_PASSWORD_NEEDED'
                ? 'The photos in the backup folder are encrypted. Enter the backup password, or the recovery key, of the pharmacy that made them.'
                : error.message };
              break;
            }
            log.warn({ err: error, file: from }, 'Could not bring an attachment back');
          }
        }
      }
      if (found) restored += 1;
    }
  }
  const result = { restored, missing: wanted.length - restored, ...(problem || {}) };
  await updateStatus((status) => {
    status.lastAttachmentRestore = { at: new Date().toISOString(), ...result };
  });
  if (wanted.length) log.info({ restored, missing: result.missing }, 'Brought attachments back');
  return result;
}

/**
 * Bring attachments back in the background after a restore (the restore
 * itself is done; files still missing are shown on Settings > Backup).
 */
function startBringingBackAttachments(backupFile, secret) {
  if (attachmentRestoreJob) return false;
  attachmentRestoreJob = (async () => {
    try {
      await bringBackAttachments({ sources: await attachmentSourcesFor(backupFile), secret });
    } catch (error) {
      log.error({ err: error }, 'Could not bring the attachments back after a restore');
    } finally {
      attachmentRestoreJob = null;
    }
  })();
  return true;
}

/** Wait for the bring-back started by a restore (tests, and the route) */
export async function waitForAttachmentRestore() {
  if (attachmentRestoreJob) await attachmentRestoreJob;
}

/**
 * Bring attachments back now (Settings > Backup): from `folder` (or this
 * PC's extra folder, or where the last restore came from) with `secret`
 * when its copies were made on another PC
 */
export async function bringBackAttachmentsNow({ folder = null, secret = null } = {}) {
  if (attachmentRestoreJob) throw new ApiError(409, 'JOB_IN_PROGRESS', 'Photos are already being brought back. Wait a moment.');
  if (folder !== null && (typeof folder !== 'string' || !path.isAbsolute(folder))) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Choose the folder with the backups.');
  }
  const status = await readStatus();
  const sources = folder ? [folder] : await attachmentSourcesFor(status.lastRestore?.from?.path || null);
  let result;
  attachmentRestoreJob = (async () => {
    result = await bringBackAttachments({ sources, secret });
  })();
  try {
    await attachmentRestoreJob;
  } finally {
    attachmentRestoreJob = null;
  }
  return result;
}

/** The attachments for Settings > Backup and the health card */
async function attachmentsOverview(settings, status) {
  const folders = getFolders();
  let stored = [];
  try {
    stored = await listStoredFiles(folders.attachments);
  } catch {
    stored = [];
  }
  const storedNames = new Set(stored.map((file) => file.name));
  const referenced = await referencedFiles(db).catch(() => []);
  const missingOnThisPc = referenced.filter((file) => !storedNames.has(storedName(file.sha256, file.ext))).length;
  const count = Number((await db('attachments').whereNull('removed_at').count('id as count').first().catch(() => null))?.count || 0);
  const known = status.attachmentsInMirror;
  const inMirror = settings.mirrorFolder && known && known.installId === settings.installId && samePath(known.folder, settings.mirrorFolder) ? known.count : 0;
  return {
    count,
    files: stored.length,
    bytes: stored.reduce((sum, file) => sum + file.sizeBytes, 0),
    missingOnThisPc,
    notInExtraFolder: settings.mirrorFolder ? Math.max(0, stored.length - inMirror) : null,
    lastCopy: status.lastAttachmentMirror,
    lastBringBack: status.lastAttachmentRestore,
    bringingBack: Boolean(attachmentRestoreJob),
  };
}

/**
 * Does the extra folder need a copy of this backup? Every manual backup is
 * copied; automatic ones at most every few hours (cloud quotas, mobile data),
 * or every minHours (the backup when the app closes: 1 hour).
 */
async function mirrorNeedsCopy(settings, kind, now = new Date(), {
  minHours = MIRROR_MIN_HOURS_BETWEEN_COPIES,
  folderTimeoutMs = FOLDER_RESPONSE_TIMEOUT_MS,
} = {}) {
  if (!settings.mirrorFolder) return false;
  if (kind === 'manual') return true;
  let entries = [];
  try {
    entries = (await withTimeout(listBackupFiles(settings.mirrorFolder), folderTimeoutMs, folderTimedOut()))
      .filter((e) => e.installId === settings.installId);
  } catch {
    return true; // copyToMirror reports why the folder can't be used
  }
  const newest = newestNotInFuture(entries, () => true, now);
  return !newest || now.getTime() - new Date(newest.createdAt).getTime() >= minHours * 3600 * 1000;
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
 * mirror: { minHours, folderTimeoutMs, onStart } for the copy to the extra
 * folder (the backup when the app closes). onStart(backup) is awaited before
 * the copy starts, once the backup on this PC is complete.
 */
async function createBackupUnlocked(kind, { protect = [], mirror: mirrorOptions = {} } = {}) {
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

    // Everything saved up to the snapshot is in a backup now
    if (kind === 'auto' || kind === 'manual') {
      backedUpState = expected.changes;
    }

    const backup = await describeFile(file);
    const { minHours, folderTimeoutMs, onStart, attachmentsLimitMs } = mirrorOptions;
    let mirror = null;
    if (!SAFETY_KINDS.has(kind) && (await mirrorNeedsCopy(settings, kind, new Date(), { minHours, folderTimeoutMs }))) {
      await onStart?.(backup);
      mirror = await copyToMirror(file, settings, { folderTimeoutMs });
    }
    // New attachments go to the extra folder with every backup (their own track)
    const attachments = SAFETY_KINDS.has(kind) ? null : await copyAttachmentsToMirror(settings, { folderTimeoutMs, limitMs: attachmentsLimitMs });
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
      recordAttachmentMirrorIn(status, settings, attachments, at);
    });
    log.info({ file, kind, sizeBytes: backup.sizeBytes, durationMs, mirror: mirror?.ok ?? null, attachments: attachments ? attachments.copied : null }, 'Backup created');
    return { backup, mirror, attachments };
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

/**
 * Sync's record of changes (cloud phase 3) after the data was replaced: the
 * triggers made again from the restored tables, and recording on for a PC
 * that joined the cloud (a backup from before it joined has it off; such a PC
 * refuses restores since phase 3 step 3, so this is a second guard). Logged,
 * not thrown, as at the start: sync checks they are there before it sends.
 */
async function remakeChangeCapture() {
  try {
    await ensureChangeCapture(db, recordsForCloud(getDataDir()) ? { capture: true } : {});
  } catch (error) {
    log.error({ err: error }, "Could not make sync's change records after the restore");
  }
}

/** Restores are refused on a PC that joined the cloud (restoreBackup) */
export function cloudJoinedRefusal() {
  return new ApiError(
    409,
    'CLOUD_JOINED',
    "This PC sends its data to the Adurofie cloud, which has newer data than any backup, so a backup can't be restored here. Backups are still made. If this PC's data is damaged, contact Adurofie support."
  );
}

/**
 * A checked copy of the live database in `file`, for the cloud (phase 3: the
 * main PC joining, services/cloudLink.js). before(connection) runs on the
 * app's only pooled connection right before the copy, so nothing is saved in
 * between: joining turns on sync's record of changes there, so every change
 * after the copy is recorded. Under the job lock (kind 'cloud', a few
 * seconds), so no backup or restore runs meanwhile; it is not a backup and
 * leaves no backup records.
 */
export function copyDatabaseForCloud(file, { before = null } = {}) {
  return withJobLock('cloud', async () => {
    const expected = await snapshotLiveDatabase(file, { before });
    normalizeJournalMode(file);
    await verifyCopy(file, expected);
  });
}

export function createBackup(kind) {
  return withJobLock(kind, () => createBackupUnlocked(kind));
}

/**
 * A PC that stopped syncing taking the cloud's copy in place of its data
 * (services/cloudCopy.js): fn(safetyCopy) runs under the 'cloud' job lock
 * (no backup or restore meanwhile) once a safety copy of the whole database
 * is made ('pre-restore': Settings lists it with the restores' copies, kept
 * as long). Without a database file (tests in memory) there is no copy:
 * safetyCopy null.
 */
export function withCloudCopySafety(fn) {
  return withJobLock('cloud', async () => {
    const safetyCopy = getDatabaseFile() ? (await createBackupUnlocked('pre-restore')).backup : null;
    return fn(safetyCopy);
  });
}

// ---------------------------------------------------------------------------
// The backup when the app closes

async function recordClose(lastClose) {
  await updateStatus((status) => {
    status.lastClose = lastClose;
  });
}

/**
 * Why no backup is needed at closing, or null if one is
 */
async function closeBackupSkipReason() {
  const users = await db('users').count('id as count').first();
  if (!Number(users?.count || 0)) {
    return 'not-set-up';
  }
  // The free plan: no backup and nothing said, as for the automatic ones
  if (!(await isBackupLicensed())) {
    return 'not-licensed';
  }
  const settings = await loadSettings();
  if (!settings.automatic || !settings.onClose) {
    return 'disabled';
  }
  if (!(await changedSinceLastBackup())) {
    return 'no-changes';
  }
  return null;
}

async function closeBackupLocked({ onStage, mirrorMinHours, folderTimeoutMs }) {
  const startedAt = new Date();
  // Still { ok: null } at the next start if the app was closed before the end
  await recordClose({ startedAt: startedAt.toISOString(), ok: null });
  onStage('backup');
  try {
    const { backup, mirror } = await createBackupUnlocked('auto', {
      mirror: {
        minHours: mirrorMinHours,
        folderTimeoutMs,
        // New attachments for a short while only: the rest go next time
        attachmentsLimitMs: CLOSE_ATTACHMENT_COPY_LIMIT_MS,
        // The backup on this PC is complete: record it before the copy to the
        // extra folder, which "Close now" may cut off
        onStart: async (made) => {
          const folder = (await loadSettings()).mirrorFolder;
          await recordClose({
            startedAt: startedAt.toISOString(),
            at: new Date().toISOString(),
            ran: true,
            ok: true,
            name: made.name,
            durationMs: Date.now() - startedAt.getTime(),
            mirror: { ok: null, folder },
          });
          onStage('mirror', { folder });
        },
      },
    });
    const durationMs = Date.now() - startedAt.getTime();
    const mirrorResult = mirror ? { ok: mirror.ok, folder: mirror.folder, error: mirror.error } : null;
    await recordClose({
      startedAt: startedAt.toISOString(),
      at: new Date().toISOString(),
      ran: true,
      ok: true,
      name: backup.name,
      durationMs,
      mirror: mirrorResult,
    });
    log.info({ file: backup.path, durationMs, mirror: mirror?.ok ?? null }, 'Backup at closing finished');
    return { ran: true, ok: true, name: backup.name, path: backup.path, durationMs, mirror: mirrorResult };
  } catch (error) {
    // createBackupUnlocked has recorded and logged the failure itself
    const durationMs = Date.now() - startedAt.getTime();
    await recordClose({
      startedAt: startedAt.toISOString(),
      at: new Date().toISOString(),
      ran: true,
      ok: false,
      reason: 'failed',
      code: error.code || 'BACKUP_FAILED',
      message: error.message,
      durationMs,
    });
    return { ran: true, ok: false, reason: 'failed', code: error.code || 'BACKUP_FAILED', message: error.message, durationMs };
  }
}

/**
 * The backup made when the app closes (the desktop app asks for it over IPC,
 * see src/index.js and electron/closeFlow.js). It is an automatic backup -
 * same file name, rotation and extra copy rules (the extra folder gets it if
 * its newest copy is over an hour old) - made only if something was saved
 * since the last backup, on a plan with backups, with automatic backups and
 * "Also back up when Adurofie closes" on. status.lastClose records it.
 *
 * Another backup that is running is waited for (it may already hold
 * everything); a restore is not: the result says so, and the desktop app
 * decides. onStage(stage, details) tells the app when there is something to
 * wait for, so it shows its window only then: 'waiting' (another backup is
 * running; details.job), 'backup' (a backup starts) and 'mirror' (the backup
 * on this PC is done and is being copied to details.folder).
 *
 * Resolves with { ran, ok, reason, name, path, durationMs, mirror, job, phase }.
 */
export async function runCloseBackup({
  onStage = () => {},
  waitForJobMs = CLOSE_WAIT_FOR_JOB_MS,
  mirrorMinHours = CLOSE_MIRROR_MIN_HOURS,
  folderTimeoutMs = CLOSE_FOLDER_TIMEOUT_MS,
} = {}) {
  if (!getDatabaseFile()) {
    return { ran: false, reason: 'no-database-file' };
  }
  const deadline = Date.now() + waitForJobMs;
  let saidWaiting = false;
  for (;;) {
    if (currentJob === 'restore' || isInMaintenance()) {
      return { ran: false, reason: 'restore-running', job: 'restore', phase: currentPhase };
    }
    if (currentJob) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return { ran: false, reason: 'busy', job: currentJob };
      }
      if (!saidWaiting) {
        saidWaiting = true;
        onStage('waiting', { job: currentJob });
      }
      await withTimeout(waitForCurrentJob(), remaining, new Error('timed out')).catch(() => {});
      continue;
    }

    const skip = await closeBackupSkipReason();
    if (skip) {
      if (skip === 'no-changes') {
        await recordClose({ at: new Date().toISOString(), ran: false, ok: true, reason: 'no-changes' });
      }
      return { ran: false, reason: skip };
    }
    try {
      return await withJobLock('auto', () => closeBackupLocked({ onStage, mirrorMinHours, folderTimeoutMs }));
    } catch (error) {
      // closeBackupLocked never throws: another job took the lock after the
      // checks above (e.g. the scheduler). Wait for it and look again.
      if (error.code !== 'JOB_IN_PROGRESS') throw error;
    }
  }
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
    const earlierCopy = status.preUpdate.copy?.path;
    if (earlierCopy && fs.existsSync(earlierCopy)) {
      // The previous start finished its copy and was closed while migrating:
      // migrations run in one transaction, so that copy still holds this data
      log.info({ file: earlierCopy }, 'Previous start did not finish; its safety copy is kept for this update');
      return { skipped: true, copy: earlierCopy };
    }
    await updateStatus((s) =>
      addNotice(s, 'PRE_UPDATE_SKIPPED', 'The safety copy before the last update was skipped because the previous start didn\'t finish.')
    );
    log.warn('Previous start did not finish; updating without another safety copy');
    return { skipped: true };
  }

  const startedAt = new Date().toISOString();
  await updateStatus((s) => {
    s.preUpdate = { startedAt };
  });
  try {
    const result = await createBackup('pre-update');
    log.info({ file: result.backup.path, pending: pending.length }, 'Safety copy taken before updating the database');
    await updateStatus((s) => {
      s.preUpdate = { startedAt, copy: { name: result.backup.name, path: result.backup.path } };
    });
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

/**
 * The desktop app restored a backup while this backend could not start
 * (electron/startupRestore.js writes startup-restore.json): once the
 * restored data has started, say so with the backup notices, naming the
 * safety copy that undoes it, and remove the file. Never throws.
 */
export async function noteStartupRestore() {
  let file;
  try {
    file = path.join(getFolders().dataDir, 'startup-restore.json');
  } catch {
    return;
  }
  let marker;
  try {
    marker = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      log.warn({ err: error }, 'Could not read startup-restore.json');
      await fsp.rm(file, { force: true }).catch(() => {});
    }
    return;
  }
  const backup = typeof marker?.backup === 'string' ? marker.backup : 'a backup';
  const when = Number.isFinite(Date.parse(marker?.at)) ? new Date(marker.at).toLocaleString() : 'start-up';
  const undo = typeof marker?.keptAs === 'string' && marker.keptAs
    ? ` The data from before is kept as the safety copy ${marker.keptAs}: restore it here to undo.`
    : '';
  log.info({ backup, keptAs: marker?.keptAs || null }, 'Started on data restored while the app could not start');
  try {
    await updateStatus((s) => {
      addNotice(s, 'STARTUP_RESTORE', `Adurofie could not start, so the data was replaced with ${backup} (${when}).${undo}`);
    });
  } catch (error) {
    log.warn({ err: error }, 'Could not record the restore at start-up');
  }
  await fsp.rm(file, { force: true }).catch(() => {});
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
export async function inspectBackup(filePath, { user = null, backupPassword = null } = {}) {
  const chosen = await precheckBackupFile(filePath);
  if (!chosen.encrypted) {
    return describeBackupFile(chosen.path, chosen, { user });
  }
  // Encrypted: read a decrypted copy in restore-staging, then remove it
  const { staging } = getFolders();
  await fsp.mkdir(staging, { recursive: true });
  const temp = path.join(staging, `inspect-${crypto.randomBytes(6).toString('hex')}.db`);
  try {
    await decryptChosenBackup(chosen, temp, backupPassword);
    return await describeBackupFile(temp, chosen, { user });
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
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
  if (isEncryptedHeader(header)) {
    const { header: encryption } = await readEncryptedHeader(file);
    const parsedName = parseBackupName(path.basename(file));
    return {
      name: path.basename(file),
      path: file,
      sizeBytes: size,
      modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
      createdAt: parsedName ? parsedName.createdAt.toISOString() : encryption.createdAt || null,
      kind: parsedName?.kind || null,
      encrypted: true,
    };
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
    encrypted: false,
  };
}

/**
 * Decrypt an encrypted backup into `target` (a plain .db file): with this
 * PC's key if it made it, else with backupPassword (the backup password or
 * the recovery key of the PC that did)
 */
async function decryptChosenBackup(chosen, target, backupPassword) {
  const folders = getFolders();
  const { header, prefixBytes, size } = await readEncryptedHeader(chosen.path);
  const dataKey = await keyForBackup(header, { localKey: await loadBackupKey(folders.keyFile), secret: backupPassword });
  await requireFreeSpace(path.dirname(target), size, 'opening an encrypted backup');
  await decryptBackupFile(chosen.path, target, { dataKey, header, prefixBytes, size });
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

// ---------------------------------------------------------------------------
// The restore marker (restore-pending.json)
//
// Written when a restore starts. While the backup is copied here and checked
// it says only that ({ phase: 'checking' }): nothing has changed yet. Before
// the live file is touched it is rewritten with what the next start needs if
// the app is closed (or the PC switched off) part-way: { phase: 'replacing',
// token, source, safetyCopy, firstRun, actor, ... }.
//
// token is a random number written into the staged copy's header (PRAGMA
// user_version, which the app doesn't otherwise use). The live file holds it
// exactly when the copy committed - also after SQLite rolled back a copy cut
// off part-way, or after the safety copy was put back - so the next start
// can tell "restored" from "nothing changed" without guessing from the data.

async function writePendingRestore(marker) {
  const { pendingRestoreFile } = getFolders();
  await writeJsonAtomic(pendingRestoreFile, marker);
}

/**
 * Write a new token into the staged copy. Returns it, or null if the copy
 * can't be written to (an interrupted restore is then reported in general
 * terms, as before).
 */
async function stampRestoreToken(staged) {
  const token = crypto.randomInt(1, 2 ** 31 - 1);
  try {
    // A copy of a read-only file is read-only too
    await fsp.chmod(staged, 0o666);
    const copy = new Database(staged, { fileMustExist: true });
    try {
      copy.pragma(`user_version = ${token}`);
    } finally {
      copy.close();
    }
    return token;
  } catch (error) {
    log.warn({ err: error }, 'Could not mark the staged backup for the restore');
    return null;
  }
}

async function readLiveRestoreToken() {
  const rows = await db.raw('PRAGMA user_version');
  return Number(rows?.[0]?.user_version);
}

/**
 * Remove the token from the live file once the restore is recorded. Never
 * throws: a token left behind only matters if a later restore drew the same
 * random number.
 */
async function clearRestoreToken() {
  try {
    await db.raw('PRAGMA user_version = 0');
  } catch (error) {
    log.warn({ err: error }, 'Could not clear the restore mark');
  }
}

function restoredFileName(marker) {
  return marker?.sourceName || marker?.source || 'a backup';
}

function restoreCancelledMessage(marker) {
  return `Adurofie was closed before the restore of ${restoredFileName(marker)} replaced your data, so nothing was changed. ` +
    'Restore the backup again if you still need it.';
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
async function auditRestore({ preview, safetyCopy, actor, finishedAtStart = false }) {
  const when = finishedAtStart ? ' (finished when Adurofie started again)' : '';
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
        ? `Data restored from backup ${preview.file.name} by ${actor.username}${when}`
        : `Data restored from backup ${preview.file.name} during first-run setup${when}`,
      metadata: {
        file: preview.file.path,
        safetyCopy: safetyCopy?.path || null,
        actor: actor?.username || null,
        ...(finishedAtStart ? { finishedAtStart: true } : {}),
      },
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
export async function restoreBackup(filePath, { actor = null, user = null, setupLogin = null, beforeRestore = null, ownRequests = 0, backupPassword = null } = {}) {
  return withJobLock('restore', async () => {
    // A PC that joined the cloud (or is joining) never goes back to a backup:
    // the cloud has every change since, and would no longer match it (owner's
    // decision 2026-12-08). Only the restore when the app can't start
    // (electron/startupRestore.js) remains; sync then stops until Adurofie
    // support checks it (services/cloudSync.js)
    if (recordsForCloud(getDataDir())) throw cloudJoinedRefusal();
    if (beforeRestore) {
      await beforeRestore();
    }
    const folders = getFolders();
    const chosen = await precheckBackupFile(filePath);

    // Recorded while the backup is still being checked too, so a restore cut
    // off now is reported at the next start ("nothing was changed")
    const startedAt = new Date().toISOString();
    await writePendingRestore({ phase: 'checking', startedAt, source: chosen.path, sourceName: chosen.name });
    // Set once the marker describes the replacement: from then on the steps
    // below remove it, or leave it for the next start to recover
    let markerHandedOver = false;
    let staged = null;
    try {
      // Work from a copy on this PC: the original can't change, disappear (USB
      // unplugged) or be rotated away while it is being restored
      const liveSize = (await fsp.stat(folders.databaseFile)).size;
      await requireFreeSpace(folders.dataDir, chosen.sizeBytes + 2 * liveSize + Math.max(0, chosen.sizeBytes - liveSize), 'a restore');
      await fsp.mkdir(folders.staging, { recursive: true });
      staged = path.join(folders.staging, `${crypto.randomBytes(6).toString('hex')}.db`);
      if (chosen.encrypted) {
        await decryptChosenBackup(chosen, staged, backupPassword);
      } else {
        try {
          await fsp.copyFile(chosen.path, staged);
        } catch (error) {
          throw errorForReadFailure(error);
        }
      }
      const preview = await describeBackupFile(staged, chosen, { user });

      if (setupLogin) {
        await checkBackupLogin(staged, setupLogin);
      }
      const token = await stampRestoreToken(staged);

      return await runInMaintenance(
        async () => {
          setJobPhase('replacing');
          // A PC with no users is a fresh install (first-run restore): its copy
          // is only needed to roll a failed restore back, not to undo one
          const users = await db('users').count('id as count').first();
          const firstRun = !Number(users?.count || 0);
          const safetyCopy = (await createBackupUnlocked('pre-restore', { protect: [chosen.path] })).backup;
          await writePendingRestore({
            phase: 'replacing',
            startedAt,
            source: chosen.path,
            sourceName: chosen.name,
            dataAsOf: preview.dataAsOf || chosen.createdAt,
            safetyCopy: safetyCopy.path,
            safetyCopyName: safetyCopy.name,
            token,
            firstRun,
            actor: actor ? { id: actor.id, username: actor.username } : null,
          });
          markerHandedOver = true;

          let step = 'copy';
          let changed = false;
          try {
            await copyIntoLiveDatabase(staged, {
              onCommitted: () => {
                changed = true;
                setJobPhase('finishing');
              },
            });
            step = 'update';
            // As at the start: the migrations without sync's triggers, then
            // the triggers made again from the restored tables
            await pauseCapture(db);
            await db.migrate.latest();
            await checkMoneyStorage(db);
            await remakeChangeCapture();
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
              await pauseCapture(db);
              await db.migrate.latest();
              await checkMoneyStorage(db);
              await remakeChangeCapture();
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
          // Only now: until the restore is recorded, a next start must still
          // see from the token that the data was replaced. Before the marker,
          // so stopped in between, the next start finds lastRestore newer
          // than the marker and drops it (readInterruptedRestore): no mark is
          // left in the file without a marker that says why
          await clearRestoreToken();
          await clearPendingRestore();
          // The restored data counts as backed up: closing now needs no backup
          backedUpState = await readChangeState().catch(() => null);
          log.info({ file: chosen.path, safetyCopy: keptCopy?.path || null }, 'Backup restored');
          // Then the photos and scans it names that this PC doesn't have, from
          // where the backup came from (in the background: Settings > Backup
          // shows what is still missing)
          const bringingBack = startBringingBackAttachments(chosen.path, backupPassword);
          return { restored: preview, safetyCopy: keptCopy, attachments: { bringingBack } };
        },
        { ownRequests }
      );
    } finally {
      if (!markerHandedOver) {
        await clearPendingRestore();
      }
      if (staged) {
        await fsp.rm(staged, { force: true }).catch(() => {});
      }
    }
  }, { phase: 'checking' });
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
    // A restore that finished, but whose marker couldn't be removed (or that
    // was stopped just before it removed the marker and its mark)
    const status = await readStatus();
    if (status.lastRestore?.at && marker.startedAt && status.lastRestore.at >= marker.startedAt) {
      await clearRestoreToken();
      await clearPendingRestore();
      return null;
    }
    if (marker.phase === 'checking') {
      // Cut off while the backup was being copied here or checked: the data
      // was never touched
      await updateStatus((s) => addNotice(s, 'RESTORE_CANCELLED', restoreCancelledMessage(marker)));
      await clearPendingRestore();
      log.warn({ marker }, 'A restore was cut off before it changed anything');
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

/**
 * Did the copy of an interrupted restore reach the live file? 'restored',
 * 'cancelled', or 'unknown' for a marker without a token (1.2.0)
 */
async function interruptedRestoreOutcome(marker) {
  if (!Number.isInteger(marker?.token)) {
    return 'unknown';
  }
  try {
    return (await readLiveRestoreToken()) === marker.token ? 'restored' : 'cancelled';
  } catch (error) {
    log.warn({ err: error }, 'Could not read the restore mark');
    return 'unknown';
  }
}

/**
 * Did the interrupted restore write its own audit entry before it was
 * stopped? The live data is the backup's, made before the restore started,
 * so a restore entry dated after the marker's start can only be this one's.
 */
async function restoreAudited(marker) {
  if (!marker?.startedAt) return false;
  try {
    const row = await db('audit_logs')
      .where({ entity_type: 'backup', action: 'restore' })
      .where('created_at', '>=', marker.startedAt)
      .first('id');
    return Boolean(row);
  } catch (error) {
    log.warn({ err: error }, 'Could not look for the restore in the audit trail');
    return false;
  }
}

async function removeCopyOfEmptyDatabase(marker) {
  // A first-run restore's safety copy is a copy of an empty database:
  // nothing anyone would restore (as restoreBackup does)
  if (marker.firstRun && marker.safetyCopy) {
    await retryFs(() => fsp.rm(marker.safetyCopy, { force: true })).catch(() => {});
  }
}

/**
 * Called by initializeDatabase() once the data left by a restore that was
 * cut off can be used (migrations ran, or undoInterruptedRestore put the
 * safety copy back: undone). Says at Settings > Backup & Restore what
 * happened, and returns it:
 * - 'restored': the backup's data is in place. Everyone is signed out and the
 *   restore is recorded as if it had finished (Undo banner, audit row).
 * - 'cancelled': the copy never reached the live file; nothing changed.
 * - 'undone': the restored data couldn't be updated; the safety copy is back.
 * - 'unknown': a marker from 1.2.0 without a token; everyone is signed out.
 */
export async function finishInterruptedRestore(marker, { undone = false } = {}) {
  const outcome = undone ? 'undone' : await interruptedRestoreOutcome(marker);
  const name = restoredFileName(marker);

  if (outcome === 'cancelled') {
    await removeCopyOfEmptyDatabase(marker);
    await updateStatus((status) => addNotice(status, 'RESTORE_CANCELLED', restoreCancelledMessage(marker)));
  } else {
    await db('sessions').delete();
    if (outcome === 'restored') {
      let keptCopy = marker.safetyCopy && fs.existsSync(marker.safetyCopy)
        ? { name: marker.safetyCopyName || path.basename(marker.safetyCopy), path: marker.safetyCopy }
        : null;
      if (marker.firstRun) {
        await removeCopyOfEmptyDatabase(marker);
        keptCopy = null;
      }
      const actor = marker.actor?.username ? marker.actor : null;
      // Stopped after it wrote its audit entry but before it saved
      // lastRestore: recorded once, not twice
      if (!(await restoreAudited(marker))) {
        await auditRestore({ preview: { file: { name, path: marker.source || null } }, safetyCopy: keptCopy, actor, finishedAtStart: true });
      }
      await updateStatus((status) => {
        status.lastRestore = {
          at: new Date().toISOString(),
          from: { name, path: marker.source || null, dataAsOf: marker.dataAsOf || null },
          safetyCopy: keptCopy,
          firstRun: Boolean(marker.firstRun),
          by: actor?.username || null,
          finishedAtStart: true,
        };
        addNotice(
          status,
          'RESTORE_FINISHED_AT_START',
          `Adurofie was closed during the restore of ${name}. The restore had already replaced your data, so it was finished when Adurofie started again. Everyone was signed out.`
        );
      });
    } else if (outcome === 'unknown') {
      await updateStatus((status) =>
        addNotice(status, 'RESTORE_INTERRUPTED', 'A restore was interrupted when Adurofie closed. Everyone was signed out; check that the data is what you expect.')
      );
    }
  }
  await clearPendingRestore();
  if (outcome === 'restored') {
    await clearRestoreToken();
    // The restore may have been cut off before it set this (a WAL-mode backup)
    await db.raw(`PRAGMA journal_mode = ${APP_JOURNAL_MODE}`).catch((error) => log.warn({ err: error }, 'Could not set the journal mode'));
  }
  log.warn({ marker, outcome }, 'Recovered from an interrupted restore');
  return outcome;
}

// ---------------------------------------------------------------------------
// Licence and schedule

/**
 * Backups are a paid-tier feature: the same features the UI reads
 * (feature_config, within what the licence lets the pharmacy use:
 * services/entitlement.js)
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
    const features = await effectiveFeatures(db, row.organization_id, config);
    return features?.backupRestore === true;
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
  // Work from before this start that is in no backup yet (and none made
  // since): due now, as if there were no automatic backup
  const catchUp = earlierWorkNotBackedUp && !backedUpState;
  try {
    if (isBackupDue({ newestAutoAt: catchUp ? null : newestAuto?.createdAt, intervalHours: settings.intervalHours, lastFailureAt, now })) {
      const result = await createBackup('auto');
      return { ran: true, result };
    }

    // Catch up the extra folder, e.g. a USB drive that was plugged in again
    let mirror;
    const newestLocal = newestNotInFuture(local, (entry) => ['auto', 'manual'].includes(entry.kind) && entry.installId === settings.installId, now);
    if (newestLocal && settings.mirrorFolder && (await mirrorNeedsCopy(settings, newestLocal.kind, now))) {
      try {
        await fsp.access(path.join(settings.mirrorFolder, newestLocal.name));
      } catch {
        mirror = await withJobLock('mirror', () => copyToMirror(newestLocal.path, settings));
        await recordMirrorResult(mirror);
      }
    }
    // ...and its attachments: new photos reach it within a scheduled check
    let attachments;
    if (await attachmentsBehind(settings, status)) {
      attachments = await withJobLock('mirror', () => copyAttachmentsToMirror(settings));
      if (attachments) await updateStatus((current) => recordAttachmentMirrorIn(current, settings, attachments));
    }
    if (mirror || attachments) {
      return { ran: false, reason: 'not-due', ...(mirror ? { mirror } : {}), ...(attachments ? { attachments } : {}) };
    }
  } catch (error) {
    // Someone else started a backup (Back up now, closing the app) while the
    // checks above ran: theirs counts, try again at the next check
    if (error.code === 'JOB_IN_PROGRESS') {
      return { ran: false, reason: 'busy' };
    }
    throw error;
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
export function computeHealth({ licensed, settings, status, backups, mirrorEntriesNewest, freeBytesOnDrive, databaseSize, uptimeSeconds, passwordSet = true, attachments = null, now = new Date() }) {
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
  if (settings.mirrorFolder && !passwordSet) {
    if (state === 'ok') state = 'warning';
    reasons.push({
      code: 'BACKUP_PASSWORD_REQUIRED',
      message: `Set a backup password: nothing is copied to ${settings.mirrorFolder} until then, because those copies are encrypted with it.`,
    });
  } else if (settings.mirrorFolder) {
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
  // Attachments (their own backup track): files the data names that aren't
  // on this PC, and a copy to the extra folder that failed
  if (attachments?.missingOnThisPc > 0) {
    if (state === 'ok') state = 'warning';
    reasons.push({
      code: 'ATTACHMENTS_MISSING',
      message: `${attachments.missingOnThisPc} photo(s) and scan(s) aren't on this PC. Bring them back from your backup folder in Settings > Backup & Restore.`,
    });
  }
  if (settings.mirrorFolder && passwordSet && attachments?.notInExtraFolder > 0 && attachments.lastCopy && !attachments.lastCopy.ok) {
    if (state === 'ok') state = 'warning';
    reasons.push({
      code: 'ATTACHMENTS_BEHIND',
      message: `${attachments.notInExtraFolder} photo(s) and scan(s) haven't been copied to ${settings.mirrorFolder}: ${attachments.lastCopy.error || 'the last copy failed'}`,
    });
  }
  if (freeBytesOnDrive !== null && freeBytesOnDrive < Math.max(2 * 1024 ** 3, 5 * databaseSize)) {
    if (state === 'ok') state = 'warning';
    reasons.push({ code: 'LOW_DISK_SPACE', message: `The drive with Adurofie's data has only ${formatSize(freeBytesOnDrive)} free.` });
  }
  return { state, reasons, newestBackupAt: newest?.createdAt || null };
}

// ---------------------------------------------------------------------------
// The backup password (backupEncryption.js)

/** Set the backup password the first time: answers the recovery key, shown once */
export async function setBackupPassword(password) {
  const { dataDir, keyFile } = getFolders();
  await fsp.mkdir(dataDir, { recursive: true });
  const { recoveryKey } = await setUpBackupKey(keyFile, password);
  log.info('Backup password set');
  return { recoveryKey };
}

/** A new backup password, given the current one or the recovery key */
export async function changeBackupPassword({ current, password }) {
  await changeKeyPassword(getFolders().keyFile, { current, password });
  log.info('Backup password changed');
}

/** A new recovery key, given the backup password: answers it, shown once */
export async function newRecoveryKey({ password }) {
  const { recoveryKey } = await renewRecoveryKey(getFolders().keyFile, { password });
  log.info('New backup recovery key made');
  return { recoveryKey };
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
  const [status, backups, safetyCopies, licensed, free, key] = await Promise.all([
    readStatus(),
    listBackupFiles(folders.backups),
    listBackupFiles(folders.safetyCopies),
    isBackupLicensed(),
    freeBytes(folders.dataDir),
    loadBackupKey(folders.keyFile),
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
  const attachments = await attachmentsOverview(settings, status);
  const health = computeHealth({
    licensed,
    settings,
    status,
    backups,
    mirrorEntriesNewest: mirrorNewest,
    freeBytesOnDrive: free,
    databaseSize,
    uptimeSeconds: process.uptime(),
    passwordSet: Boolean(key),
    attachments,
  });
  return {
    licensed,
    health,
    encryption: key
      ? { passwordSet: true, passwordSetAt: key.passwordSetAt || null, recoveryKeyAt: key.recoveryKeyAt || null }
      : { passwordSet: false, passwordSetAt: null, recoveryKeyAt: null },
    settings: publicSettings(settings),
    choices: { intervalHours: INTERVAL_CHOICES, keepDays: KEEP_DAYS_RANGE },
    folders: { backups: folders.backups, safetyCopies: folders.safetyCopies },
    storage: {
      databaseBytes: databaseSize,
      backupsBytes: [...backups, ...safetyCopies].reduce((sum, e) => sum + e.sizeBytes, 0),
      freeBytes: free,
    },
    // Photos and scans: { count, files, bytes, missingOnThisPc,
    // notInExtraFolder, lastCopy, lastBringBack, bringingBack }
    attachments,
    running: currentJob,
    // Joined (or joining) the cloud: restores are refused (restoreBackup)
    cloudJoined: recordsForCloud(folders.dataDir),
    lastSuccess: status.lastSuccess,
    lastAttempt: status.lastAttempt,
    lastMirror: status.lastMirror,
    lastMirrorSuccessAt: status.lastMirrorSuccessAt,
    lastRestore: status.lastRestore,
    lastClose: status.lastClose,
    notices: status.notices,
    mirror: settings.mirrorFolder
      ? { folder: settings.mirrorFolder, newestCopyAt: mirrorNewest, sameDrive: isOnSameDrive(settings.mirrorFolder, folders.dataDir) }
      : null,
    nextDueAt: licensed && settings.automatic ? nextDueAt(newestAuto?.createdAt, settings.intervalHours) : null,
    backups,
    safetyCopies,
  };
}
