/**
 * A PostgreSQL database built by its migrations (the baseline, then every
 * migration after it) has the schema of an SQLite database built by the
 * SQLite migrations: the same tables, columns (in PostgreSQL's types,
 * scripts/postgres-baseline.js) and indexes. A migration written for SQLite
 * only fails here. Runs on PostgreSQL only (npm run test:postgres).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';
import { testsRunOnPostgres } from './postgresTestDatabase.js';
import { migratedSqlite, sqliteTables, postgresColumnType } from '../scripts/postgres-baseline.js';
import { ROWID_TABLES, BASELINE_MIGRATION, BASELINE_LAST_MIGRATION } from '../src/db/postgres/baselineInfo.js';

const POSTGRES_ONLY = testsRunOnPostgres() ? false : 'PostgreSQL only: npm run test:postgres';

const byName = (columns) => [...columns].sort((a, b) => a.name.localeCompare(b.name));

describe('PostgreSQL schema', { skip: POSTGRES_ONLY }, () => {
  let t;
  let sqlite;

  before(async () => {
    t = await startTestServer({ seed: false });
    sqlite = await migratedSqlite();
  });

  after(async () => {
    await sqlite?.destroy();
    await t?.close();
  });

  it('starts with the baseline, then the migrations after it', async () => {
    const done = await t.db('knex_migrations').orderBy('id').pluck('name');
    const sqliteDone = await sqlite('knex_migrations').orderBy('id').pluck('name');
    assert.deepEqual(done, [BASELINE_MIGRATION, ...sqliteDone.filter((name) => name > BASELINE_LAST_MIGRATION)]);
  });

  it('has every table of the SQLite migrations, and no other', async () => {
    const tables = await t.db.raw(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name NOT LIKE 'knex_%' ORDER BY table_name"
    );
    assert.deepEqual(tables.map((row) => row.table_name), await sqliteTables(sqlite));
  });

  it('has the same columns, in PostgreSQL types, with the same NOT NULLs', async () => {
    for (const table of await sqliteTables(sqlite)) {
      const expected = (await sqlite.raw(`PRAGMA table_info("${table}")`)).map((column) => ({
        name: column.name,
        type: postgresColumnType(table, column),
        // PostgreSQL's primary keys are never null
        notNull: Boolean(column.notnull || column.pk),
      }));
      if (ROWID_TABLES.includes(table)) expected.push({ name: 'rowid', type: 'bigint', notNull: true });
      const actual = (
        await t.db.raw(
          'SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?',
          [table]
        )
      ).map((column) => ({ name: column.column_name, type: column.data_type, notNull: column.is_nullable === 'NO' }));
      assert.deepEqual(byName(actual), byName(expected), table);
    }
  });

  it('has every index of the SQLite migrations', async () => {
    const names = new Set(
      (await t.db.raw('SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()')).map((row) => row.indexname)
    );
    const indexes = await sqlite.raw(
      "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND tbl_name NOT LIKE 'knex_%' ORDER BY name"
    );
    assert.deepEqual(indexes.filter((index) => !names.has(index.name)).map((index) => `${index.tbl_name}: ${index.name}`), []);
  });

  it('marks a new database as storing whole pesewas, dated when it was made', async () => {
    const info = Object.fromEntries((await t.db('database_info').select('key', 'value')).map((row) => [row.key, row.value]));
    assert.equal(info.money_unit, 'pesewas');
    assert.ok(Date.now() - Date.parse(info.licence_enforcement_since) < 10 * 60 * 1000, info.licence_enforcement_since);
  });
});
