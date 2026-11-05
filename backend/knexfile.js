import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Determine tier from environment
const TIER = process.env.TIER || 'starter'; // starter, professional, enterprise

// Database path - can be overridden by environment variable (for Electron)
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'pharmacy.db');

export default {
  // Development environment - SQLite for all tiers
  development: {
    client: 'better-sqlite3',
    connection: {
      filename: DB_PATH
    },
    useNullAsDefault: true,
    migrations: {
      directory: path.join(__dirname, 'src', 'db', 'migrations')
    },
    seeds: {
      directory: path.join(__dirname, 'src', 'db', 'seeds')
    }
  },

  // Test environment - SQLite in memory, or a temporary file for the backup
  // and restore tests (TEST_DB_PATH, set by backend/test/harness.js). Never
  // falls back to DB_PATH, so a test can't touch a developer's real database.
  test: {
    client: 'better-sqlite3',
    connection: {
      filename: process.env.TEST_DB_PATH || ':memory:'
    },
    useNullAsDefault: true,
    migrations: {
      directory: path.join(__dirname, 'src', 'db', 'migrations')
    },
    seeds: {
      directory: path.join(__dirname, 'src', 'db', 'seeds')
    }
  },

  // Staging environment - MySQL (Professional/Enterprise)
  staging: {
    client: 'mysql2',
    connection: {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT, 10) || 3306,
      user: process.env.DB_USER || 'pharmacy_staging',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'pharmacy_pms_staging',
      charset: 'utf8mb4',
      timezone: 'UTC',
    },
    migrations: {
      directory: path.join(__dirname, 'src', 'db', 'migrations')
    },
    seeds: {
      directory: path.join(__dirname, 'src', 'db', 'seeds')
    },
    pool: {
      min: 2,
      max: 10,
      acquireTimeoutMillis: 30000,
      idleTimeoutMillis: 30000,
    }
  },

  // Production environment - MySQL with Enterprise features
  production: {
    client: 'mysql2',
    connection: {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT, 10) || 3306,
      user: process.env.DB_USER || 'pharmacy_prod',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'pharmacy_pms',
      charset: 'utf8mb4',
      timezone: 'UTC',
      // Enterprise SSL configuration
      ...(TIER === 'enterprise' && process.env.DB_SSL === 'true' ? {
        ssl: {
          ca: process.env.DB_SSL_CA,
          cert: process.env.DB_SSL_CERT,
          key: process.env.DB_SSL_KEY,
          rejectUnauthorized: process.env.DB_SSL_VERIFY !== 'false',
        }
      } : {}),
    },
    migrations: {
      directory: path.join(__dirname, 'src', 'db', 'migrations')
    },
    seeds: {
      directory: path.join(__dirname, 'src', 'db', 'seeds')
    },
    pool: {
      // Tiered pool configuration
      min: TIER === 'enterprise' ? 5 : 2,
      max: TIER === 'enterprise' ? 50 : 10,
      acquireTimeoutMillis: 30000,
      createTimeoutMillis: 30000,
      destroyTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      reapIntervalMillis: 1000,
      createRetryIntervalMillis: 200,
      propagateCreateError: false,
    },
    // Enterprise: Enable query logging in debug mode
    ...(TIER === 'enterprise' && process.env.DB_DEBUG === 'true' ? {
      debug: true,
    } : {}),
  },

  // Enterprise-specific configuration for read replicas
  enterprise_read: {
    client: 'mysql2',
    connection: {
      host: process.env.DB_READ_HOST || process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_READ_PORT || process.env.DB_PORT, 10) || 3306,
      user: process.env.DB_READ_USER || process.env.DB_USER || 'pharmacy_read',
      password: process.env.DB_READ_PASSWORD || process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'pharmacy_pms',
      charset: 'utf8mb4',
      timezone: 'UTC',
      ...(process.env.DB_SSL === 'true' ? {
        ssl: {
          ca: process.env.DB_SSL_CA,
          rejectUnauthorized: process.env.DB_SSL_VERIFY !== 'false',
        }
      } : {}),
    },
    pool: {
      min: 5,
      max: 100, // Higher pool for read-heavy workloads
      acquireTimeoutMillis: 30000,
      idleTimeoutMillis: 30000,
    },
  },
};
