/**
 * The backend's API tests on PostgreSQL:
 *
 *   cd backend && TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/postgres npm run test:postgres
 *
 * TEST_DATABASE_URL names a PostgreSQL server kept for tests, where they may
 * create databases: each test file makes its own pms_test_ database and drops
 * it when done (test/postgresTestDatabase.js); databases a crashed test left
 * behind are dropped at the end of the run. Tests that only work on SQLite
 * are skipped and say why (sqliteOnly in test/harness.js). Extra arguments go
 * to node --test: options (--test-reporter=tap) and files (instead of every
 * test file).
 */
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import pg from 'pg';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverUrl = process.env.TEST_DATABASE_URL;
if (!serverUrl) {
  console.error('Set TEST_DATABASE_URL to a PostgreSQL server kept for tests (postgres://user:password@host:5432/postgres)');
  process.exit(1);
}

const args = process.argv.slice(2);
const options = args.filter((arg) => arg.startsWith('-'));
const files = args.filter((arg) => !arg.startsWith('-'));
const result = spawnSync(
  process.execPath,
  ['--test', '--test-timeout=120000', ...options, ...(files.length ? files : ['test/*.test.js'])],
  { cwd: BACKEND_DIR, stdio: 'inherit', env: { ...process.env, DB_CLIENT: 'postgres' } }
);

const client = new pg.Client({ connectionString: serverUrl });
try {
  await client.connect();
  const { rows } = await client.query("SELECT datname FROM pg_database WHERE datname LIKE 'pms\\_test\\_%'");
  for (const { datname } of rows) await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
  if (rows.length) console.log(`Dropped ${rows.length} test database(s) left behind`);
} catch (error) {
  console.error(`Could not clean up the test databases: ${error.message}`);
} finally {
  await client.end().catch(() => {});
}

process.exit(result.status ?? 1);
