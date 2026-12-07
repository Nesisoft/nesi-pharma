/**
 * Which database the backend uses, from settings (never from NODE_ENV):
 *
 * - DB_CLIENT: `sqlite` (the default: the desktop app's file) or `postgres`
 *   (the server and cloud editions, docs/ROADMAP.md section 8).
 * - SQLite: DB_PATH, the file (default backend/data/pharmacy.db).
 * - PostgreSQL: DATABASE_URL (postgres://user:password@host:5432/name).
 *
 * A test run (NODE_ENV=test, set by test/harness.js) never opens DB_PATH or
 * DATABASE_URL, so a test can't touch a real database: SQLite uses
 * TEST_DB_PATH or an in-memory database, PostgreSQL TEST_DATABASE_URL.
 *
 * The cloud server (cloudConfig below) has no one database: a directory
 * database lists the pharmacies, and each has its own.
 *
 * No imports from the rest of the backend: knexfile.js (the knex command
 * line) uses this too.
 */
import path from 'path';
import { fileURLToPath } from 'url';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const DATABASE_CLIENTS = Object.freeze({ sqlite: 'better-sqlite3', postgres: 'pg' });

const shared = {
  migrations: { directory: path.join(BACKEND_DIR, 'src', 'db', 'migrations') },
  seeds: { directory: path.join(BACKEND_DIR, 'src', 'db', 'seeds') },
};

function setting(env, name) {
  return typeof env[name] === 'string' ? env[name].trim() : '';
}

// A test file's own database (test/postgresTestDatabase.js), never a shared one
function assertTestDatabase(connectionString) {
  if (!/^\/pms_test_\w+$/.test(new URL(connectionString).pathname)) {
    throw new Error('A test run on PostgreSQL opens only a pms_test_ database: import test/harness.js first');
  }
}

/**
 * The knex configuration for these settings (process.env by default).
 * Throws on an unknown DB_CLIENT or a PostgreSQL without its address.
 */
export function databaseConfig(env = process.env) {
  const name = (setting(env, 'DB_CLIENT') || 'sqlite').toLowerCase();
  const isTest = env.NODE_ENV === 'test';

  if (name === 'sqlite') {
    const filename = isTest
      ? setting(env, 'TEST_DB_PATH') || ':memory:'
      : setting(env, 'DB_PATH') || path.join(BACKEND_DIR, 'data', 'pharmacy.db');
    return {
      client: DATABASE_CLIENTS.sqlite,
      connection: { filename },
      useNullAsDefault: true,
      ...shared,
    };
  }

  if (name === 'postgres') {
    const urlSetting = isTest ? 'TEST_DATABASE_URL' : 'DATABASE_URL';
    const connectionString = setting(env, urlSetting);
    if (!connectionString) {
      throw new Error(`DB_CLIENT=postgres needs ${urlSetting} (postgres://user:password@host:5432/name)`);
    }
    if (isTest) assertTestDatabase(connectionString);
    return {
      client: DATABASE_CLIENTS.postgres,
      connection: { connectionString },
      pool: { min: 0, max: 10 },
      ...shared,
    };
  }

  throw new Error(`Unknown DB_CLIENT "${env.DB_CLIENT}": use sqlite or postgres`);
}

// A PostgreSQL database's name as the directory keeps it
export const DATABASE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

function poolSize(env) {
  const size = Number.parseInt(setting(env, 'PHARMACY_POOL_SIZE'), 10);
  return Number.isInteger(size) && size >= 1 && size <= 50 ? size : 5;
}

/**
 * The cloud server (roadmap section 8: a database per pharmacy, owner's
 * decision 2026-12-07), or null for the desktop app and the LAN (one
 * database, databaseConfig above).
 *
 * It is DB_CLIENT=postgres with PHARMACY_DIRECTORY_URL, the directory
 * database that lists the pharmacies (src/db/directory/). Each pharmacy's own
 * database is on the same server, under the name the directory gives it, with
 * a pool of PHARMACY_POOL_SIZE connections at most (default 5; idle ones
 * close). Without DB_CLIENT=postgres the setting is ignored, so it can't turn
 * the desktop app (Electron passes DB_CLIENT=sqlite) into a cloud server. A
 * test run uses TEST_PHARMACY_DIRECTORY_URL, and pms_test_ databases only.
 *
 * { directory: knex config, pharmacy(databaseName): knex config,
 *   databaseNameFor(code): the database a new pharmacy gets }
 */
export function cloudConfig(env = process.env) {
  const name = (setting(env, 'DB_CLIENT') || 'sqlite').toLowerCase();
  const isTest = env.NODE_ENV === 'test';
  const directoryUrl = setting(env, isTest ? 'TEST_PHARMACY_DIRECTORY_URL' : 'PHARMACY_DIRECTORY_URL');
  if (name !== 'postgres' || !directoryUrl) return null;
  if (isTest) assertTestDatabase(directoryUrl);

  return {
    directory: {
      client: DATABASE_CLIENTS.postgres,
      connection: { connectionString: directoryUrl },
      pool: { min: 0, max: 5 },
      migrations: {
        directory: path.join(BACKEND_DIR, 'src', 'db', 'directory', 'migrations'),
        tableName: 'directory_migrations',
      },
    },
    pharmacy(databaseName) {
      if (!DATABASE_NAME.test(String(databaseName))) {
        throw new Error(`Not a pharmacy database's name: ${databaseName}`);
      }
      const url = new URL(directoryUrl);
      url.pathname = `/${databaseName}`;
      if (isTest) assertTestDatabase(url.toString());
      return {
        client: DATABASE_CLIENTS.postgres,
        connection: { connectionString: url.toString() },
        pool: { min: 0, max: poolSize(env) },
        ...shared,
      };
    },
    // pharmacy_agnes_pharmacy for agnes-pharmacy (a code has no underscores,
    // so no two codes share a name); in a test run, beside the test's own
    // directory database (pms_test_..._agnes_pharmacy)
    databaseNameFor(code) {
      const suffix = String(code).replace(/-/g, '_');
      const name = isTest ? `${new URL(directoryUrl).pathname.slice(1)}_${suffix}` : `pharmacy_${suffix}`;
      if (!DATABASE_NAME.test(name)) throw new Error(`No database name for the code ${code}`);
      return name;
    },
  };
}
