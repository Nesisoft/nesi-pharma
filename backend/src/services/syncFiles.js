/**
 * Photos and scans travelling with sync, the cloud's side (cloud phase 5;
 * roadmap section 8). A PC's side is services/cloudFiles.js.
 *
 * An attachment's row syncs like any other row (sync/syncTables.js), but its
 * picture is a file beside the database (services/attachments.js), named by
 * the SHA-256 of its bytes and its type, so the files go apart, by name:
 *
 * - POST /sync/files/missing { files: [names] }: which of them the cloud
 *   doesn't have. A PC asks before it sends a batch of changes with
 *   attachment rows and sends those files first, so a row never reaches the
 *   cloud before its file from a PC that has it.
 * - PUT /sync/files/:name with the bytes: kept only when they are a JPEG,
 *   PNG or WebP picture of the name's type, at most 5 MB, whose SHA-256 is
 *   the name.
 * - GET /sync/files/:name: a file this pharmacy's records name, for a PC
 *   that may have it: a product's photo and the receipt logo for every PC
 *   of the pharmacy, a prescription's scans only for the PCs of its branch
 *   (a branch's own records never go to another branch's PC).
 *
 * Each pharmacy's files are in its own folder (attachmentsDir() inside the
 * request's pharmacy). Files are never removed, as on a PC.
 */
import fsp from 'fs/promises';
import { ApiError } from '../utils/helpers.js';
import {
  MAX_ATTACHMENT_BYTES,
  attachmentsDir,
  hasStoredFile,
  imageTypeOf,
  parseStoredName,
  placeStoredFile,
  sha256Of,
  storedPath,
} from './attachments.js';

export const MAX_FILE_NAMES = 500;

function fileOf(name) {
  const file = parseStoredName(name);
  if (!file) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'A file is named by the SHA-256 of its bytes and its type: <sha256>.jpg, .png or .webp');
  }
  return file;
}

function branchIdsOf(device) {
  try {
    const ids = typeof device?.branch_ids === 'string' ? JSON.parse(device.branch_ids) : device?.branch_ids;
    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    return new Set();
  }
}

/** Which of these file names the cloud doesn't have (each once, in the order sent) */
export async function missingFiles(names, { dir = attachmentsDir() } = {}) {
  if (!Array.isArray(names) || names.length > MAX_FILE_NAMES) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Send files: a list of at most ${MAX_FILE_NAMES} file names`);
  }
  const missing = [];
  for (const name of new Set(names)) {
    const file = fileOf(name);
    if (!(await hasStoredFile(file.sha256, file.ext, dir))) missing.push(file.name);
  }
  return missing;
}

/** Keep a file a PC sent: { name, stored } (stored false: the cloud had it) */
export async function receiveFile(name, bytes, { dir = attachmentsDir() } = {}) {
  const file = fileOf(name);
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', "Send the file's bytes as application/octet-stream");
  }
  if (bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new ApiError(413, 'ATTACHMENT_TOO_LARGE', `A photo can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  }
  if (imageTypeOf(bytes)?.ext !== file.ext) {
    throw new ApiError(415, 'ATTACHMENT_TYPE', `${file.name} isn't a ${file.ext.toUpperCase()} picture`);
  }
  if (sha256Of(bytes) !== file.sha256) {
    throw new ApiError(400, 'ATTACHMENT_CORRUPT', "The file's bytes don't match its name: it changed on the way. Send it again.");
  }
  const placed = await placeStoredFile(file.sha256, file.ext, (temporary) => fsp.writeFile(temporary, bytes), dir);
  return { name: file.name, stored: !placed.existed };
}

/**
 * The path of a file for this PC (the directory's devices row): 404
 * NOT_FOUND when none of the records it may have names it, 404
 * FILE_NOT_HERE_YET when the cloud is still waiting for it
 */
export async function fileForDevice(conn, { device, name, dir = attachmentsDir() }) {
  const file = fileOf(name);
  const rows = await conn('attachments')
    .where((query) =>
      query.where({ sha256: file.sha256, file_ext: file.ext }).orWhere({ thumb_sha256: file.sha256, thumb_ext: file.ext })
    )
    .select('entity_type', 'entity_id');
  const branchIds = branchIdsOf(device);
  let mayHave = false;
  for (const row of rows) {
    if (row.entity_type !== 'prescription') {
      mayHave = true;
      break;
    }
    const prescription = await conn('prescriptions').where('id', row.entity_id).first('branch_id');
    if (prescription && branchIds.has(String(prescription.branch_id))) {
      mayHave = true;
      break;
    }
  }
  if (!mayHave) throw new ApiError(404, 'NOT_FOUND', "None of the records this PC has names that file.");
  if (!(await hasStoredFile(file.sha256, file.ext, dir))) {
    throw new ApiError(404, 'FILE_NOT_HERE_YET', "The cloud doesn't have that file yet: it comes with the next sync of the PC it was added on.");
  }
  return storedPath(file.sha256, file.ext, dir);
}
