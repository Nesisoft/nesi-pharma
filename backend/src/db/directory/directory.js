/**
 * The cloud's directory of pharmacies (roadmap section 8: a database per
 * pharmacy, owner's decision 2026-12-07): which database each pharmacy code
 * opens. Only the cloud server has it (config/databaseConfig.js cloudConfig:
 * PHARMACY_DIRECTORY_URL); the desktop app and the LAN never load it.
 *
 * A pharmacy is looked up by its code at every request
 * (middleware/pharmacyContext.js), so answers are kept for LOOKUP_TTL_MS: a
 * pharmacy suspended here is refused within that time.
 */
import Knex from 'knex';
import { cloudConfig, DATABASE_NAME } from '../../config/databaseConfig.js';
import { normalizePharmacyCode, pharmacyCodeProblem } from '../../constants/pharmacyCodes.js';
import { generateId, now, ApiError } from '../../utils/helpers.js';

const LOOKUP_TTL_MS = 15 * 1000;
export const PHARMACY_STATUSES = Object.freeze(['active', 'suspended']);

let directory = null;
const lookups = new Map(); // code -> { row, at }

/** The directory database's knex (opened once) */
export function openDirectory() {
  if (!directory) {
    const cloud = cloudConfig();
    if (!cloud) throw new Error('No directory of pharmacies: this is not the cloud server (PHARMACY_DIRECTORY_URL)');
    directory = Knex(cloud.directory);
  }
  return directory;
}

/** Bring the directory's tables up to date (the cloud server's start) */
export async function migrateDirectory() {
  await openDirectory().migrate.latest();
}

export async function closeDirectory() {
  lookups.clear();
  if (directory) {
    const closing = directory;
    directory = null;
    await closing.destroy();
  }
}

/** Forget the answers kept (after a change here, and in tests) */
export function forgetPharmacyLookups() {
  lookups.clear();
}

/**
 * The directory's row for a code as typed (any case, spaces around), or null
 * for a code that can't be one or isn't listed
 */
export async function findPharmacy(code, { at = Date.now() } = {}) {
  const normal = normalizePharmacyCode(code);
  if (pharmacyCodeProblem(normal)) return null;
  const kept = lookups.get(normal);
  if (kept && at - kept.at < LOOKUP_TTL_MS) return kept.row;
  const row = (await openDirectory()('pharmacies').where('code', normal).first()) || null;
  lookups.set(normal, { row, at });
  return row;
}

/**
 * List a pharmacy whose database is ready (adding one: roadmap section 8,
 * phase 2 step 3). 400 for a code or database name that can't be used, 409
 * for one already listed. conn: the directory, or a transaction on it.
 */
export async function addPharmacy({ code, name, organizationId, databaseName, status = 'active' }, conn = openDirectory()) {
  const normal = normalizePharmacyCode(code);
  const problem = pharmacyCodeProblem(normal);
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);
  if (!DATABASE_NAME.test(String(databaseName))) throw new ApiError(400, 'VALIDATION_ERROR', 'Not a database name');
  if (!organizationId) throw new ApiError(400, 'VALIDATION_ERROR', "The pharmacy's organization is needed");
  if (!PHARMACY_STATUSES.includes(status)) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown status');
  const taken = await conn('pharmacies').where('code', normal).orWhere('database_name', databaseName).first('code');
  if (taken) {
    throw new ApiError(409, 'PHARMACY_TAKEN', taken.code === normal ? `The code ${normal} is taken` : 'That database is already listed');
  }
  const row = {
    id: generateId(),
    code: normal,
    name: String(name || normal),
    organization_id: String(organizationId),
    database_name: databaseName,
    status,
    // The admin platform's pharmacy and licence: set by a join with its invite
    admin_pharmacy_id: null,
    licence_id: null,
    created_at: now(),
    updated_at: now(),
  };
  await conn('pharmacies').insert(row);
  lookups.delete(normal);
  return row;
}

/** Suspend a pharmacy (its requests are refused) or make it active again */
export async function setPharmacyStatus(code, status) {
  if (!PHARMACY_STATUSES.includes(status)) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown status');
  const normal = normalizePharmacyCode(code);
  const changed = await openDirectory()('pharmacies').where('code', normal).update({ status, updated_at: now() });
  lookups.delete(normal);
  if (!changed) throw new ApiError(404, 'PHARMACY_NOT_FOUND', 'No pharmacy has that code');
}

/** Every pharmacy listed, by code (updating each database: phase 2 step 3) */
export function listPharmacies() {
  return openDirectory()('pharmacies').orderBy('code');
}
