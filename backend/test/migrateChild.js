/**
 * Child process for moneyPesewasMigrationBigDatabase.test.js (not a test
 * itself): runs the migrations on a database file, as the backend does at
 * start-up under the desktop app, so the migration's progress messages
 * reach the parent over IPC. Tells the parent when it is done.
 */
import knex from 'knex';

const [file, migrationsDir] = process.argv.slice(2);
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: file },
  useNullAsDefault: true,
  migrations: { directory: migrationsDir },
});
const started = Date.now();
try {
  await db.migrate.latest();
  process.send({ type: 'done', durationMs: Date.now() - started });
} catch (error) {
  process.send({ type: 'failed', message: error.message });
} finally {
  await db.destroy();
}
