/**
 * Attachments (1.5.0, migration 045; owner's decisions): photos and scans of
 * records, kept as files beside the database, not in it.
 *
 *   <data>/attachments/ab/ab12...ef.jpg   one file per photo, named by the
 *                                         SHA-256 of its bytes
 *
 * A file never changes once written (its name is its contents), so the same
 * photo added twice is kept once, and a file is written to a temporary name,
 * flushed and renamed: a crash leaves no half photo. Removing an attachment
 * only marks its row; the file stays, so an older backup restored still
 * finds it. The backup track (copies in the extra folder, bringing files
 * back after a restore) is in services/backups.js.
 *
 * On the cloud each pharmacy has a folder of its own
 * (<DATA_DIR>/pharmacies/<code>/attachments), and the files travel with sync
 * (services/cloudFiles.js on a PC, services/syncFiles.js on the cloud).
 *
 * The app shrinks a photo before sending it (a scan to 1600 px, a product
 * photo to 800 px, the logo to 512 px) and makes the small preview; the
 * server takes only JPEG, PNG and WebP, recognised by their first bytes.
 *
 * Who may see or change an attachment follows its record (ENTITY_RULES):
 * a prescription's scans with the prescription permissions and the
 * Prescriptions feature, a product's photo with the products permissions,
 * the receipt logo with Settings > Receipt. A prescription's scan can be
 * removed only while nothing has been dispensed (owner's decision).
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { getDatabaseFile, isCloudServer } from '../config/database.js';
import { currentPharmacy } from '../db/requestDatabase.js';
import { ApiError } from '../utils/helpers.js';
import { hasPermission } from '../middleware/permissions.js';
import { assertPlanIncludes } from '../middleware/features.js';
import { whereVisibleBranch } from './reportAccess.js';
import { assertBranchWritable } from './branchWrites.js';

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_THUMBNAIL_BYTES = 256 * 1024;
// <sha256>.<ext>, as stored (and, with .enc, in the extra folder)
export const STORED_NAME = /^([0-9a-f]{64})\.(jpg|png|webp)$/;

const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Where the files are

/**
 * The data folder (DATA_DIR, else the database's folder), or null (a database
 * in memory). On the cloud server, the current pharmacy's own folder
 * (<DATA_DIR>/pharmacies/<code>), so one pharmacy's photos are never in
 * another's; null outside a pharmacy.
 */
export function attachmentsDataDir() {
  if (isCloudServer) {
    const code = currentPharmacy()?.pharmacy?.code;
    return process.env.DATA_DIR && code ? path.join(path.resolve(process.env.DATA_DIR), 'pharmacies', code) : null;
  }
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  const databaseFile = getDatabaseFile();
  return databaseFile ? path.dirname(databaseFile) : null;
}

/** <data>/attachments; ATTACHMENTS_UNAVAILABLE without a data folder */
export function attachmentsDir() {
  const dataDir = attachmentsDataDir();
  if (!dataDir) {
    throw new ApiError(409, 'ATTACHMENTS_UNAVAILABLE', 'Photos and scans need the app\'s data folder.');
  }
  return path.join(dataDir, 'attachments');
}

export const storedName = (sha256, ext) => `${sha256}.${ext}`;

/** The path of a stored file, in a folder named by its first two characters */
export function storedPath(sha256, ext, dir = attachmentsDir()) {
  return path.join(dir, sha256.slice(0, 2), storedName(sha256, ext));
}

/** Is this stored file on this PC? */
export async function hasStoredFile(sha256, ext, dir = attachmentsDir()) {
  try {
    return (await fsp.stat(storedPath(sha256, ext, dir))).isFile();
  } catch {
    return false;
  }
}

/** Every stored file: [{ name, sha256, ext, path, sizeBytes }] */
export async function listStoredFiles(dir = attachmentsDir()) {
  let shards;
  try {
    shards = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const files = [];
  for (const shard of shards) {
    if (!shard.isDirectory() || !/^[0-9a-f]{2}$/.test(shard.name)) continue;
    for (const entry of await fsp.readdir(path.join(dir, shard.name), { withFileTypes: true })) {
      const match = entry.isFile() ? STORED_NAME.exec(entry.name) : null;
      if (!match || !match[1].startsWith(shard.name)) continue;
      const file = path.join(dir, shard.name, entry.name);
      const { size } = await fsp.stat(file);
      files.push({ name: entry.name, sha256: match[1], ext: match[2], path: file, sizeBytes: size });
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// Reading and writing files

/** The image type of these bytes ({ mime, ext }), or null: JPEG, PNG and WebP only */
export function imageTypeOf(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

export const MIME_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export const sha256Of = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

export async function sha256OfFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function renameRetrying(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fsp.rename(from, to);
    } catch (error) {
      // Antivirus scanners briefly lock new files
      if (!RETRYABLE_FS_CODES.has(error.code) || attempt >= 8) throw error;
      await sleep(Math.min(250 * 2 ** (attempt - 1), 4000));
    }
  }
}

/**
 * Put a file in the store under the name its contents give it, by a
 * temporary file that is flushed and then renamed (a crash leaves the old
 * state or the whole file). `write(temporary)` writes the bytes; the result
 * must hash to `sha256` or nothing is kept. A file already stored is left.
 */
export async function placeStoredFile(sha256, ext, write, dir = attachmentsDir()) {
  const target = storedPath(sha256, ext, dir);
  if (await hasStoredFile(sha256, ext, dir)) return { path: target, existed: true };
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await write(temporary);
    const handle = await fsp.open(temporary, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if ((await sha256OfFile(temporary)) !== sha256) {
      throw new ApiError(400, 'ATTACHMENT_CORRUPT', 'The file changed while it was being saved. Try again.');
    }
    await renameRetrying(temporary, target);
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {});
  }
  return { path: target, existed: false };
}

/** Store these image bytes: { sha256, ext, mime, sizeBytes } */
export async function storeImage(bytes, { maxBytes = MAX_ATTACHMENT_BYTES, what = 'The photo' } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', `${what} is empty.`);
  }
  if (bytes.length > maxBytes) {
    throw new ApiError(413, 'ATTACHMENT_TOO_LARGE', `${what} is ${(bytes.length / 1024 / 1024).toFixed(1)} MB: at most ${Math.round(maxBytes / 1024)} KB can be saved.`);
  }
  const type = imageTypeOf(bytes);
  if (!type) {
    throw new ApiError(415, 'ATTACHMENT_TYPE', `${what} must be a JPEG, PNG or WebP picture.`);
  }
  const sha256 = sha256Of(bytes);
  await placeStoredFile(sha256, type.ext, (temporary) => fsp.writeFile(temporary, bytes));
  return { sha256, ext: type.ext, mime: type.mime, sizeBytes: bytes.length };
}

/** Bytes sent as base64 (a data: URL works too), or null when nothing was sent */
export function decodeBase64(value, what) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', `${what} must be sent as base64 text.`);
  const text = value.replace(/^data:[^;,]*;base64,/, '');
  if (!/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(text)) throw new ApiError(400, 'VALIDATION_ERROR', `${what} isn't valid base64.`);
  return Buffer.from(text, 'base64');
}

/**
 * The bytes of a stored file; 404 when it isn't here: ATTACHMENT_FILE_MISSING,
 * or with `syncing` (the cloud, or a PC joined to it) ATTACHMENT_NOT_HERE_YET,
 * since it comes with the next sync of the PC or cloud it was added on
 */
export async function readStoredFile(sha256, ext, { syncing = false } = {}) {
  try {
    return await fsp.readFile(storedPath(sha256, ext));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (syncing) {
      throw new ApiError(
        404,
        'ATTACHMENT_NOT_HERE_YET',
        isCloudServer
          ? "This photo hasn't reached the cloud yet. It comes with the next sync of the PC it was added on."
          : "This photo hasn't come from the cloud yet. It comes with this PC's next sync."
      );
    }
    throw new ApiError(404, 'ATTACHMENT_FILE_MISSING', 'This photo isn\'t on this PC. Bring it back from your backup folder in Settings > Backup & Restore.');
  }
}

// ---------------------------------------------------------------------------
// Whose attachments: the rules of each kind of record

/**
 * entity_type -> rules:
 * - kinds: the kinds it takes (the first is the default)
 * - single: one at a time (a new one replaces the one before)
 * - view / change: permissions (any of them; none = every signed-in user)
 * - feature: the plan feature it needs
 * - load(trx, req, id): the record in the user's organization (404 otherwise)
 * - branchOf(record): a branch's record: changes follow the back-office
 *   write rule (another branch for an admin only)
 * - label(record): how audit entries name it
 * - removable(record): why its attachments can't be removed now, or null
 */
export const ENTITY_RULES = {
  prescription: {
    kinds: ['scan'],
    single: false,
    view: ['prescriptions.view', 'prescriptions.create', 'prescriptions.edit', 'prescriptions.dispense'],
    change: ['prescriptions.create', 'prescriptions.edit'],
    feature: 'prescriptions',
    // Seen like the prescription (its branch, or every branch for users who
    // see them all); changed in its branch (services/branchWrites.js)
    async load(trx, req, id) {
      return whereVisibleBranch(trx('prescriptions').where({ id, organization_id: req.organizationId }), req, 'branch_id').first();
    },
    branchOf: (record) => record.branch_id,
    label: (record) => `prescription ${record.prescription_number}`,
    // Owner's decision: once anything is dispensed, its scans are the record
    removable: (record) =>
      (record.status || 'pending') === 'pending'
        ? null
        : `Prescription ${record.prescription_number} has been dispensed, so its scans are kept as the record. You can add another page.`,
  },
  product: {
    kinds: ['photo'],
    single: true,
    view: [],
    change: ['products.edit', 'products.create'],
    feature: null,
    async load(trx, req, id) {
      return trx('products').where({ id, organization_id: req.organizationId }).whereNull('deleted_at').first();
    },
    label: (record) => `product ${record.name}`,
    removable: () => null,
  },
  organization: {
    kinds: ['logo'],
    single: true,
    view: [],
    change: ['settings.edit_receipt'],
    feature: null,
    async load(trx, req, id) {
      return id === req.organizationId ? trx('organizations').where({ id }).first() : null;
    },
    label: () => 'the receipt logo',
    removable: () => null,
  },
};

/** The rules of an entity type; 400 for an unknown one */
export function rulesFor(entityType) {
  const rules = Object.prototype.hasOwnProperty.call(ENTITY_RULES, entityType) ? ENTITY_RULES[entityType] : null;
  if (!rules) {
    throw new ApiError(400, 'VALIDATION_ERROR', `entity_type must be one of: ${Object.keys(ENTITY_RULES).join(', ')}`);
  }
  return rules;
}

/**
 * Check the user may see (or change) attachments of this record, and load it.
 * Refusals: 403 (permission), 403 FEATURE_NOT_IN_PLAN, 404 (no such record
 * in the user's organization).
 */
export async function loadRecordFor(trx, req, entityType, entityId, { change = false } = {}) {
  const rules = rulesFor(entityType);
  const needed = change ? rules.change : rules.view;
  if (needed.length && !needed.some((key) => hasPermission(req, key))) {
    throw new ApiError(403, 'FORBIDDEN', change ? 'You don\'t have permission to change these photos.' : 'You don\'t have permission to see these photos.');
  }
  if (rules.feature) await assertPlanIncludes(trx, req.organizationId, rules.feature, req);
  const record = typeof entityId === 'string' && entityId ? await rules.load(trx, req, entityId) : null;
  if (!record) throw new ApiError(404, 'NOT_FOUND', 'That record wasn\'t found.');
  if (change && rules.branchOf) {
    await assertBranchWritable(trx, req, rules.branchOf(record), 'This belongs to another branch: change its pictures there.');
  }
  return { rules, record };
}

/** An attachment row as the API sends it */
export const attachmentToApi = (row) => ({
  id: row.id,
  entity_type: row.entity_type,
  entity_id: row.entity_id,
  kind: row.kind,
  mime_type: row.mime_type,
  size_bytes: Number(row.size_bytes),
  has_thumbnail: Boolean(row.thumb_sha256),
  original_name: row.original_name || null,
  created_by: row.created_by || null,
  created_by_name: row.created_by_name || null,
  created_at: row.created_at,
  removed_at: row.removed_at || null,
});

/**
 * The current photo of each of these records (a product's, 1.5.0): Map
 * entity id -> { id, has_thumbnail }, for AttachmentImage in the app
 */
export async function photosOf(database, entityType, ids, kind = 'photo') {
  const photos = new Map();
  const wanted = [...new Set(ids)].filter(Boolean);
  for (let start = 0; start < wanted.length; start += 500) {
    const rows = await database('attachments')
      .where({ entity_type: entityType, kind })
      .whereIn('entity_id', wanted.slice(start, start + 500))
      .whereNull('removed_at')
      .orderBy('created_at')
      .select('id', 'entity_id', 'thumb_sha256');
    // The newest wins (one at a time, but never trust that)
    for (const row of rows) photos.set(row.entity_id, { id: row.id, has_thumbnail: Boolean(row.thumb_sha256) });
  }
  return photos;
}

/** Each product row with its photo ({ id, has_thumbnail } or null) as `photo` */
export async function withProductPhotos(database, rows, idKey = 'id') {
  const photos = await photosOf(database, 'product', rows.map((row) => row[idKey]));
  return rows.map((row) => ({ ...row, photo: photos.get(row[idKey]) || null }));
}

/** The stored files an attachment row names, its file and its preview: [{ name, sha256, ext }] */
export function filesOfRow(row) {
  const files = [];
  if (row?.sha256 && row.file_ext) files.push({ name: storedName(row.sha256, row.file_ext), sha256: row.sha256, ext: row.file_ext });
  if (row?.thumb_sha256 && row.thumb_ext) files.push({ name: storedName(row.thumb_sha256, row.thumb_ext), sha256: row.thumb_sha256, ext: row.thumb_ext });
  return files;
}

/** { name, sha256, ext } of a stored file's name, or null for anything else */
export function parseStoredName(name) {
  const match = typeof name === 'string' ? STORED_NAME.exec(name) : null;
  return match ? { name, sha256: match[1], ext: match[2] } : null;
}

/**
 * The files the database names, each once: [{ sha256, ext }] (an
 * attachment's file and its preview, removed ones too: an older backup
 * restored may show them again)
 */
export async function referencedFiles(database) {
  const rows = await database('attachments').select('sha256', 'file_ext', 'thumb_sha256', 'thumb_ext');
  const files = new Map();
  for (const row of rows) {
    for (const file of filesOfRow(row)) files.set(file.name, { sha256: file.sha256, ext: file.ext });
  }
  return [...files.values()];
}
