import Knex from 'knex';
import knexConfig from '../../knexfile.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createLogger } from '../utils/logger.js';
import { documentNumberIndexNotice, ensureDocumentNumberIndexes } from '../utils/helpers.js';
import { checkMoneyStorage } from '../utils/moneyDb.js';

const log = createLogger('database');

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const environment = process.env.NODE_ENV || 'development';
const tier = process.env.TIER || 'starter';
const config = knexConfig[environment];

// node --test sets NODE_TEST_CONTEXT. A test that imports a backend module
// before test/harness.js would otherwise open (and seed, and restore over)
// a real database
if (process.env.NODE_TEST_CONTEXT && environment !== 'test') {
  throw new Error('Import test/harness.js before any backend module (NODE_ENV must be "test")');
}

// Create the primary Knex instance (read-write)
const db = Knex(config);

// Create read replica connection for Enterprise tier
let dbRead = null;
if (tier === 'enterprise' && knexConfig.enterprise_read && process.env.DB_READ_HOST) {
  dbRead = Knex(knexConfig.enterprise_read);
  log.info('Enterprise read replica configured');
}

/**
 * The SQLite file the app actually opened (null for an in-memory database or
 * a non-SQLite client). Backups and restores must use this, never a path
 * guessed from environment variables.
 */
export function getDatabaseFile() {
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
  const databaseFile = getDatabaseFile();
  let dataDir = databaseFile ? path.dirname(databaseFile) : null;
  if (!dataDir && process.env.DB_PATH) {
    dataDir = path.dirname(process.env.DB_PATH);
  } else if (!dataDir && environment === 'development') {
    dataDir = path.join(__dirname, '..', '..', 'data');
  }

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
    try {
      await db.migrate.latest();
    } catch (error) {
      // A restore was cut off and the data it left can't be updated: put the
      // copy taken just before the restore back, so the app can start
      if (interruptedRestore && (await backups.undoInterruptedRestore(interruptedRestore))) {
        undone = true;
        await db.migrate.latest();
      } else {
        throw error;
      }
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

// Health check for database connections
export async function healthCheck() {
  const results = {
    primary: { status: 'unknown', latency: null },
    replica: { status: 'not_configured', latency: null },
  };

  // Check primary connection
  try {
    const start = Date.now();
    await db.raw('SELECT 1');
    results.primary = {
      status: 'healthy',
      latency: Date.now() - start,
    };
  } catch (error) {
    results.primary = {
      status: 'unhealthy',
      error: error.message,
    };
  }

  // Check read replica if configured
  if (dbRead) {
    try {
      const start = Date.now();
      await dbRead.raw('SELECT 1');
      results.replica = {
        status: 'healthy',
        latency: Date.now() - start,
      };
    } catch (error) {
      results.replica = {
        status: 'unhealthy',
        error: error.message,
      };
    }
  }

  return results;
}

// Get read connection (uses replica if available for Enterprise)
export function getReadConnection() {
  return dbRead || db;
}

// Get write connection (always primary)
export function getWriteConnection() {
  return db;
}

// Close all connections
export async function closeConnections() {
  await db.destroy();
  if (dbRead) {
    await dbRead.destroy();
  }
}

// Export tier info
export const getTier = () => tier;
export const isEnterprise = () => tier === 'enterprise';

export default db;
