/**
 * A database of its own for each test file on PostgreSQL (DB_CLIENT=postgres):
 * TEST_DATABASE_URL names a PostgreSQL server where the tests may create
 * databases; the harness makes `pms_test_<pid>_<random>` there, points
 * TEST_DATABASE_URL at it before the backend opens it, and drops it when the
 * test server closes, or else when the test file's process exits.
 *
 * The database is made synchronously, in a child process: the harness makes
 * it while it loads, and with a top-level await the modules a test file
 * imports after the harness would load (and open the database) before it
 * finished. src/config/databaseConfig.js refuses any other database in a
 * test run, so a test that gets this wrong fails instead of sharing one.
 *
 * Not a test file itself (node --test runs test/*.test.js only).
 */
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// One statement on the server, in a child process (so it can be waited for
// synchronously)
const RUN_SQL = `
const pg = require('pg');
const client = new pg.Client({ connectionString: process.env.PMS_TEST_SERVER_URL });
client.connect()
  .then(() => client.query(process.env.PMS_TEST_SQL))
  .finally(() => client.end())
  .catch((error) => { console.error(error.message); process.exit(1); });
`;

function onServerNow(serverUrl, sql) {
  execFileSync(process.execPath, ['-e', RUN_SQL], {
    cwd: BACKEND_DIR,
    env: { ...process.env, PMS_TEST_SERVER_URL: serverUrl, PMS_TEST_SQL: sql },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

const dropSql = (name) => `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`;

let created = null;

export function testsRunOnPostgres() {
  return (process.env.DB_CLIENT || '').trim().toLowerCase() === 'postgres';
}

/**
 * For a test that can only run on SQLite (backups and restores, its query
 * plans, an older database, the desktop app's backend):
 * `test('...', { skip: sqliteOnly('why') }, ...)`. False on SQLite; on
 * PostgreSQL the reason, so the run lists it as skipped. The harness exports
 * it too.
 */
export function sqliteOnly(reason) {
  return testsRunOnPostgres() ? `SQLite only: ${reason}` : false;
}

/**
 * The other way round, for a test of PostgreSQL itself (npm run test:postgres)
 */
export function postgresOnly(reason) {
  return testsRunOnPostgres() ? false : `PostgreSQL only: ${reason}`;
}

async function onServer(serverUrl, sql) {
  const client = new pg.Client({ connectionString: serverUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export function usePostgresTestDatabase() {
  if (created) return created;
  const serverUrl = process.env.TEST_DATABASE_URL;
  if (!serverUrl) {
    throw new Error('Tests on PostgreSQL need TEST_DATABASE_URL: a PostgreSQL server where they may create databases');
  }
  const name = `pms_test_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  onServerNow(serverUrl, `CREATE DATABASE ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  process.env.TEST_DATABASE_URL = url.toString();
  created = { name, serverUrl };
  // A test file that never closes a test server (or stops early)
  process.once('exit', () => {
    for (const database of [created?.name, ...extra]) {
      if (!database) continue;
      try {
        onServerNow(serverUrl, dropSql(database));
      } catch {
        // npm run test:postgres drops what is left at the end of the run
      }
    }
  });
  return created;
}

const extra = [];

/**
 * One more empty database on the test server, for a test that needs several
 * (pms-migrate's): its address. Dropped with the test file's own.
 */
export async function createPostgresTestDatabase() {
  if (!created) throw new Error('Import test/harness.js first, with DB_CLIENT=postgres');
  const name = `${created.name}_${extra.length + 1}`;
  await onServer(created.serverUrl, `CREATE DATABASE ${name}`);
  extra.push(name);
  const url = new URL(created.serverUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export async function dropPostgresTestDatabase() {
  if (!created) return;
  const { name, serverUrl } = created;
  created = null;
  process.env.TEST_DATABASE_URL = serverUrl;
  for (const database of [name, ...extra.splice(0)]) await onServer(serverUrl, dropSql(database));
}
