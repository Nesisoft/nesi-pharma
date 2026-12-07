/**
 * The cloud's pharmacies (roadmap section 8, phase 2 step 3; a database per
 * pharmacy, owner's decision 2026-12-07):
 *
 * - addPharmacyFromBackup: a pharmacy joins from its desktop backup. A new
 *   database is made for it, the backup is copied in and checked by
 *   pms-migrate (db/postgres/pmsMigrate.js), and only then is the pharmacy
 *   listed in the directory, so a code never opens a half-made database. If
 *   anything fails, the new database is removed and nothing is listed.
 * - prepareEveryPharmacy: every pharmacy's database brought up to this
 *   version, one after another (the cloud server's start, and the command
 *   line's update). A pharmacy whose database can't be prepared is reported
 *   and the others go on; its requests are refused until it can
 *   (middleware/pharmacyContext.js).
 *
 * Only the cloud server and its command line (scripts/cloud-pharmacy.js) use
 * this: cloudConfig() (PHARMACY_DIRECTORY_URL).
 */
import Knex from 'knex';
import { cloudConfig } from '../config/databaseConfig.js';
import { knexConfig } from '../db/knexConfig.js';
import { openDirectory, migrateDirectory, addPharmacy, listPharmacies, forgetPharmacyLookups } from '../db/directory/directory.js';
import { preparePharmacyDatabase, openDatabaseNames, closeDatabaseIfUnused } from '../db/pharmacyDatabases.js';
import { migrateToPostgres } from '../db/postgres/pmsMigrate.js';
import { normalizePharmacyCode, pharmacyCodeProblem } from '../constants/pharmacyCodes.js';
import { ApiError } from '../utils/helpers.js';
import { entitlement } from './entitlement.js';

function cloud() {
  const config = cloudConfig();
  if (!config) throw new Error('This is not the cloud server: set DB_CLIENT=postgres and PHARMACY_DIRECTORY_URL');
  return config;
}

// Database names come from databaseNameFor (config/databaseConfig.js), which
// allows only lowercase letters, digits and underscores: safe to quote
async function databaseExists(directory, databaseName) {
  const answer = await directory.raw('SELECT 1 FROM pg_database WHERE datname = ?', [databaseName]);
  return answer.rows.length > 0;
}

async function dropDatabase(directory, databaseName) {
  await directory.raw(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
}

/**
 * What the cloud needs of a pharmacy that joins, read from its copied
 * database: one pharmacy (a desktop database holds one), and a code on every
 * active branch (owner's decision 2026-12-04: its documents are numbered with
 * it once branches sync). Returns the organization.
 */
async function joiningPharmacy(conn) {
  const organizations = await conn('organizations').select('id', 'name');
  if (organizations.length !== 1) {
    throw new ApiError(400, 'NOT_ONE_PHARMACY', `The backup holds ${organizations.length} pharmacies: a pharmacy joins the cloud from its own backup.`);
  }
  const [organization] = organizations;
  const withoutCode = await conn('branches')
    .where('organization_id', organization.id)
    .where((query) => query.where('is_active', 1).orWhereNull('is_active'))
    .where((query) => query.whereNull('code').orWhere('code', ''))
    .orderBy('name')
    .pluck('name');
  if (withoutCode.length) {
    throw new ApiError(
      400,
      'BRANCH_CODE_REQUIRED',
      `Every branch needs a code before the pharmacy joins the cloud (Settings > Pharmacy Info). Without one: ${withoutCode.join(', ')}.`
    );
  }
  return organization;
}

/**
 * Add a pharmacy to the cloud from its desktop backup (`source`: a .db, or an
 * encrypted .db.enc with `secret`, the backup password or recovery key), under
 * `code`, named `name` (default: the pharmacy's name in the backup). Returns
 * { pharmacy: its directory row, manifest: pms-migrate's, plan: its plan on
 * the cloud, from the main PC's licence: { source, planCode, trust }
 * (services/entitlement.js) }. 400 for a code
 * that can't be one, a backup of several pharmacies or a branch without a
 * code; 409 PHARMACY_TAKEN for a code listed, DATABASE_EXISTS when its
 * database's name is in use (that database is left alone).
 *
 * Joining with an invite (services/cloudJoin.js) adds two steps:
 * - beforeListing({ conn, organization, entitled }): after the checks above,
 *   on the copied database (entitled: services/entitlement.js's answer, its
 *   features included); throwing stops the join. What it returns is given
 *   to alsoInDirectory.
 * - alsoInDirectory(trx, pharmacy, context): in the directory transaction
 *   that lists the pharmacy, so both are saved or neither is.
 */
export async function addPharmacyFromBackup({
  code,
  name,
  source,
  secret = null,
  manifestPath = null,
  log = () => {},
  beforeListing = null,
  alsoInDirectory = null,
}) {
  const config = cloud();
  const normal = normalizePharmacyCode(code);
  const problem = pharmacyCodeProblem(normal);
  if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);

  await migrateDirectory();
  const directory = openDirectory();
  if (await directory('pharmacies').where('code', normal).first('id')) {
    throw new ApiError(409, 'PHARMACY_TAKEN', `The code ${normal} is taken`);
  }
  const databaseName = config.databaseNameFor(normal);
  if (await databaseExists(directory, databaseName)) {
    throw new ApiError(409, 'DATABASE_EXISTS', `A database named ${databaseName} already exists on the server: it was left as it is. Remove it first if it is not needed.`);
  }

  log(`Making the database ${databaseName}`);
  await directory.raw(`CREATE DATABASE "${databaseName}"`);
  let pharmacy = null;
  try {
    const manifest = await migrateToPostgres({
      source,
      targetUrl: config.pharmacy(databaseName).connection.connectionString,
      secret,
      manifestPath,
      cloud: true,
      log,
    });
    const conn = Knex(knexConfig(config.pharmacy(databaseName)));
    let organization;
    let plan;
    let context = null;
    try {
      organization = await joiningPharmacy(conn);
      const entitled = await entitlement(conn, organization.id, { anyDevice: true });
      const { source, planCode, trust } = entitled;
      plan = { source, planCode, trust };
      if (beforeListing) context = await beforeListing({ conn, organization, entitled });
    } finally {
      await conn.destroy();
    }
    pharmacy = await directory.transaction(async (trx) => {
      const listed = await addPharmacy({ code: normal, name: name || organization.name, organizationId: organization.id, databaseName }, trx);
      if (alsoInDirectory) await alsoInDirectory(trx, listed, context);
      return listed;
    });
    // A look-up of the code before it was listed isn't kept
    forgetPharmacyLookups();
    log(`Listed ${pharmacy.code} (${pharmacy.name}): database ${databaseName}`);
    return { pharmacy, manifest, plan };
  } catch (error) {
    if (!pharmacy) {
      try {
        await dropDatabase(directory, databaseName);
        log(`Removed the database ${databaseName}: nothing was added`);
      } catch (dropError) {
        log(`Could not remove the database ${databaseName}: ${dropError.message}`);
      }
    }
    throw error;
  }
}

/**
 * Bring every pharmacy's database up to this version and check it, one after
 * another (suspended pharmacies too, so they are ready when made active
 * again). `onPharmacy(result)` hears of each as it is done. Returns
 * [{ code, ok, error? }].
 */
export async function prepareEveryPharmacy({ onPharmacy = () => {} } = {}) {
  const results = [];
  for (const pharmacy of await listPharmacies()) {
    const wasOpen = openDatabaseNames().includes(pharmacy.database_name);
    let result;
    try {
      await preparePharmacyDatabase(pharmacy);
      result = { code: pharmacy.code, ok: true };
    } catch (error) {
      result = { code: pharmacy.code, ok: false, error: { code: error.code || 'ERROR', message: error.message } };
    } finally {
      // Hundreds of pharmacies: keep open only those working now
      if (!wasOpen) await closeDatabaseIfUnused(pharmacy.database_name).catch(() => {});
    }
    results.push(result);
    onPharmacy(result);
  }
  return results;
}
