import Knex from 'knex';
import knexConfig from '../../knexfile.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createLogger } from '../utils/logger.js';

const log = createLogger('database');

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const environment = process.env.NODE_ENV || 'development';
const tier = process.env.TIER || 'starter';
const config = knexConfig[environment];

// Create the primary Knex instance (read-write)
const db = Knex(config);

// Create read replica connection for Enterprise tier
let dbRead = null;
if (tier === 'enterprise' && knexConfig.enterprise_read && process.env.DB_READ_HOST) {
  dbRead = Knex(knexConfig.enterprise_read);
  log.info('Enterprise read replica configured');
}

// Ensure data directory exists for SQLite
export async function initializeDatabase() {
  // Determine data directory from DB_PATH or default location
  let dataDir;
  if (process.env.DB_PATH) {
    // Use the directory containing the DB file
    dataDir = path.dirname(process.env.DB_PATH);
  } else if (environment === 'development' || environment === 'test') {
    dataDir = path.join(__dirname, '..', '..', 'data');
  }

  if (dataDir && !fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
    log.info({ dataDir }, 'Created data directory');
  }

  // Run migrations
  try {
    await db.migrate.latest();
    log.info('Migrations completed successfully');
  } catch (error) {
    log.error({ err: error }, 'Migration failed');
    throw error;
  }

  return db;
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
