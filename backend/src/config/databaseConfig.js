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
    // A test file's own database (test/postgresTestDatabase.js), never a shared one
    if (isTest && !/^\/pms_test_\w+$/.test(new URL(connectionString).pathname)) {
      throw new Error('A test run on PostgreSQL opens only a pms_test_ database: import test/harness.js first');
    }
    return {
      client: DATABASE_CLIENTS.postgres,
      connection: { connectionString },
      pool: { min: 0, max: 10 },
      ...shared,
    };
  }

  throw new Error(`Unknown DB_CLIENT "${env.DB_CLIENT}": use sqlite or postgres`);
}
