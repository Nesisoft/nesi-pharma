import Knex from 'knex';
import fs from 'fs';
import path from 'path';
import { databaseConfig, cloudConfig } from './databaseConfig.js';
import { knexConfig } from '../db/knexConfig.js';
import { pharmacyDatabaseProxy } from '../db/requestDatabase.js';
import { createLogger } from '../utils/logger.js';
import { documentNumberIndexNotice, ensureDocumentNumberIndexes } from '../utils/helpers.js';
import { checkMoneyStorage } from '../utils/moneyDb.js';
import { pauseCapture, ensureChangeCapture } from '../sync/changeCapture.js';
import { recordsForCloud } from '../sync/cloudLinkFile.js';

const log = createLogger('database');

// node --test sets NODE_TEST_CONTEXT. A test that imports a backend module
// before test/harness.js would otherwise open (and seed, and restore over)
// a real database
if (process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test') {
  throw new Error('Import test/harness.js before any backend module (NODE_ENV must be "test")');
}

/**
 * The cloud server (DB_CLIENT=postgres with PHARMACY_DIRECTORY_URL, roadmap
 * section 8): a database per pharmacy, so no one database here. Its `db` is
 * the current request's pharmacy's (db/requestDatabase.js), and a query
 * outside a pharmacy throws. The desktop app and the LAN: false.
 */
export const isCloudServer = cloudConfig() !== null;

// The database the settings choose (DB_CLIENT, DB_PATH or DATABASE_URL), or
// on the cloud server the current pharmacy's
const db = isCloudServer ? pharmacyDatabaseProxy() : Knex(knexConfig(databaseConfig()));

/**
 * The SQLite file the app actually opened (null for an in-memory database or
 * a non-SQLite client). Backups and restores must use this, never a path
 * guessed from environment variables.
 */
export function getDatabaseFile() {
  if (isCloudServer) return null;
  const filename = db.client.connectionSettings?.filename;
  if (!filename || filename === ':memory:' || filename.startsWith('file::memory:')) {
    return null;
  }
  return path.resolve(filename);
}

/**
 * Create the data folder, take a safety copy if migrations are about to
 * change an existing database, then run the migrations
 */
export async function initializeDatabase() {
  if (isCloudServer) {
    throw new Error("The cloud server has no one database to set up: src/cloud.js opens the directory and each pharmacy's database");
  }
  const databaseFile = getDatabaseFile();
  const dataDir = databaseFile ? path.dirname(databaseFile) : null;

  if (dataDir && !fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
    log.info({ dataDir }, 'Created data directory');
  }

  let backups = null;
  let interruptedRestore = null;
  let undone = false;
  // When the data was last saved, before this start writes to the file (the
  // migrations do, at every start): is it in a backup already?
  let databaseModifiedMs = null;
  if (databaseFile) {
    try {
      databaseModifiedMs = fs.statSync(databaseFile).mtimeMs;
    } catch {
      // A new install
    }
    // Imported here because the backup service itself imports this module
    backups = await import('../services/backups.js');
    await backups.cleanupPartialFiles();
    interruptedRestore = await backups.readInterruptedRestore();
    if (fs.existsSync(databaseFile) && fs.statSync(databaseFile).size > 0) {
      // Only this process uses the file, so a lock left by a run that was
      // killed mid-migration is stale; knex would refuse to start otherwise
      await db.migrate.forceFreeMigrationsLock().catch(() => {});
      if (!interruptedRestore) {
        await backups.takePreUpdateSafetyCopy();
      }
    }
  }

  // Run migrations
  try {
    // The migrations' changes aren't sync's: each side runs them itself
    await pauseCapture(db);
    try {
      await db.migrate.latest();
    } catch (error) {
      // A restore was cut off and the data it left can't be updated: put the
      // copy taken just before the restore back, so the app can start
      if (interruptedRestore && (await backups.undoInterruptedRestore(interruptedRestore))) {
        undone = true;
        await pauseCapture(db);
        await db.migrate.latest();
      } else {
        throw error;
      }
    }
    // Sync's change records (cloud phase 3): the triggers, from the tables as
    // they are now, and on for a PC that joined the cloud whatever the data
    // says (a backup restored from before it joined has them off). Before the
    // backup's starting point below, which counts every row written after
    // it. The pharmacy keeps working if they can't be made (sync checks they
    // are there before it sends anything)
    try {
      await ensureChangeCapture(db, recordsForCloud(process.env.DATA_DIR || dataDir) ? { capture: true } : {});
    } catch (error) {
      log.error({ err: error }, "Could not make sync's change records");
    }
    if (interruptedRestore) {
      // Restored or not (restore-pending.json's token says), and recorded so
      await backups.finishInterruptedRestore(interruptedRestore, { undone });
    }
    if (backups) {
      await backups.clearPreUpdateMarker();
      // Data the desktop app restored while this backend couldn't start
      await backups.noteStartupRestore();
      // For the backup when the app closes: after a restore cut off, back up
      if (!interruptedRestore) {
        await backups.recordStartupBaseline({ databaseModifiedMs });
      }
    }
    log.info('Migrations completed successfully');
    // Money in whole pesewas (migration 029) and its guard triggers
    await checkMoneyStorage(db);
    // An index migration 023 couldn't create (it logged why): try again, and
    // say so in Settings > Backup & Restore while one is still missing
    const { missing } = await ensureDocumentNumberIndexes(db);
    if (backups && missing) {
      await backups.setStartupNotice('DOCUMENT_NUMBER_CHECK_OFF', documentNumberIndexNotice(missing));
    }
  } catch (error) {
    log.error({ err: error }, 'Migration failed');
    // knex refuses to run when the database lists migrations this version
    // doesn't have, i.e. it was last opened by a newer version of the app
    if (String(error.message).includes('migration directory is corrupt')) {
      const friendly = new Error(
        'This database was last used by a newer version of Adurofie PMS. ' +
          'Install the latest version, or restore a backup made with this version.'
      );
      friendly.code = 'DATABASE_TOO_NEW';
      throw friendly;
    }
    throw error;
  }

  return db;
}

/**
 * Names of the migration files this version of the app ships
 */
export function getMigrationNames() {
  const directory = db.client.config.migrations?.directory;
  if (!directory || !fs.existsSync(directory)) {
    return [];
  }
  return fs.readdirSync(directory).filter((name) => /\.(c|m)?js$/.test(name)).sort();
}

// Close the database connection (on the cloud server: every pharmacy's and the directory)
export async function closeConnections() {
  if (isCloudServer) {
    const { closePharmacyDatabases } = await import('../db/pharmacyDatabases.js');
    const { closeDirectory } = await import('../db/directory/directory.js');
    await closePharmacyDatabases();
    await closeDirectory();
    return;
  }
  await db.destroy();
}

export default db;
