// The database setting (src/config/databaseConfig.js) and the SQL that
// differs between SQLite and PostgreSQL (src/db/dialect.js). The PostgreSQL
// queries are only built here (knex needs no driver for that), not run.
import './harness.js';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import knex from 'knex';
import { databaseConfig } from '../src/config/databaseConfig.js';
import { dialectOf, isSqlite, nocase, nocaseSql, likeSql } from '../src/db/dialect.js';
import { applySort, whereSearch } from '../src/utils/listQuery.js';

describe('The database setting', () => {
  it('uses the SQLite file in DB_PATH by default, whatever NODE_ENV says', () => {
    for (const NODE_ENV of ['development', 'production', undefined]) {
      const config = databaseConfig({ NODE_ENV, DB_PATH: 'C:\\data\\pharmacy.db' });
      assert.equal(config.client, 'better-sqlite3');
      assert.equal(config.connection.filename, 'C:\\data\\pharmacy.db');
      assert.equal(config.useNullAsDefault, true);
      assert.match(config.migrations.directory, /src[\\/]db[\\/]migrations$/);
    }
    assert.equal(
      databaseConfig({ DB_CLIENT: ' SQLite ' }).connection.filename,
      path.resolve(import.meta.dirname, '..', 'data', 'pharmacy.db')
    );
  });

  it('never opens DB_PATH or DATABASE_URL in a test run', () => {
    const real = { NODE_ENV: 'test', DB_PATH: 'C:\\data\\pharmacy.db', DATABASE_URL: 'postgres://real/pharmacy' };
    assert.equal(databaseConfig(real).connection.filename, ':memory:');
    assert.equal(databaseConfig({ ...real, TEST_DB_PATH: 'C:\\temp\\test.db' }).connection.filename, 'C:\\temp\\test.db');
    assert.throws(() => databaseConfig({ ...real, DB_CLIENT: 'postgres' }), /needs TEST_DATABASE_URL/);
    const config = databaseConfig({ ...real, DB_CLIENT: 'postgres', TEST_DATABASE_URL: 'postgres://test/pms_test_1' });
    assert.equal(config.connection.connectionString, 'postgres://test/pms_test_1');
    assert.throws(() => databaseConfig({ ...real, DB_CLIENT: 'postgres', TEST_DATABASE_URL: 'postgres://test/postgres' }), /opens only a pms_test_ database/);
  });

  it('uses PostgreSQL at DATABASE_URL when DB_CLIENT is postgres', () => {
    const config = databaseConfig({ DB_CLIENT: 'postgres', DATABASE_URL: 'postgres://pms:secret@db:5432/pms' });
    assert.equal(config.client, 'pg');
    assert.deepEqual(config.connection, { connectionString: 'postgres://pms:secret@db:5432/pms' });
    assert.equal(config.useNullAsDefault, undefined);
    assert.throws(() => databaseConfig({ DB_CLIENT: 'postgres' }), /DB_CLIENT=postgres needs DATABASE_URL/);
  });

  it('refuses a database it does not support', () => {
    assert.throws(() => databaseConfig({ DB_CLIENT: 'mysql' }), /Unknown DB_CLIENT "mysql": use sqlite or postgres/);
  });
});

describe('SQL for each database', () => {
  const sqlite = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  const postgres = knex({ client: 'pg' });

  after(async () => {
    await sqlite.destroy();
    await postgres.destroy();
  });

  const SORTS = { name: { columns: [nocase('p.name'), 'p.id'], order: 'asc' } };
  const listSql = (db, order) => {
    const query = db('products as p').select('p.id');
    applySort(query, SORTS, { sort: 'name', order });
    whereSearch(query, ['p.name', 'p.barcode'], '50%_off');
    return query.toSQL().toNative();
  };

  it('tells the databases apart from a knex instance, a transaction or a query', async () => {
    assert.equal(dialectOf(sqlite), 'sqlite');
    assert.equal(dialectOf(postgres), 'postgres');
    assert.equal(dialectOf(postgres('products')), 'postgres');
    assert.equal(isSqlite(sqlite('products')), true);
    await sqlite.transaction(async (trx) => assert.equal(dialectOf(trx), 'sqlite'));
    assert.throws(() => dialectOf({ client: { config: { client: 'mysql2' } } }), /Unsupported database client "mysql2"/);
  });

  it('keeps the SQLite SQL as it was, so its list indexes are still used', () => {
    assert.equal(nocaseSql(sqlite, 'p.name'), 'p.name COLLATE NOCASE');
    assert.equal(likeSql(sqlite, 'p.name'), "p.name LIKE ? ESCAPE '\\'");
    const { sql, bindings } = listSql(sqlite, 'desc');
    assert.equal(
      sql,
      "select `p`.`id` from `products` as `p` where (p.name LIKE ? ESCAPE '\\' or p.barcode LIKE ? ESCAPE '\\') order by p.name COLLATE NOCASE DESC, p.id DESC"
    );
    assert.deepEqual(bindings, ['%50\\%\\_off%', '%50\\%\\_off%']);
  });

  it('ignores case on PostgreSQL with lower() and ILIKE', () => {
    assert.equal(nocaseSql(postgres, 'p.name'), 'lower(p.name)');
    const { sql, bindings } = listSql(postgres, 'asc');
    assert.equal(
      sql,
      'select "p"."id" from "products" as "p" where (p.name ILIKE $1 ESCAPE \'\\\' or p.barcode ILIKE $2 ESCAPE \'\\\') order by lower(p.name) ASC, p.id ASC'
    );
    assert.deepEqual(bindings, ['%50\\%\\_off%', '%50\\%\\_off%']);
  });

  it('really searches and sorts SQLite without regard to case', async () => {
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    try {
      await db.schema.createTable('products', (table) => {
        table.string('id');
        table.string('name');
        table.string('barcode');
      });
      await db('products').insert([
        { id: '1', name: 'zinc 50%_OFF', barcode: null },
        { id: '2', name: 'Aspirin', barcode: '50%_off-1' },
        { id: '3', name: 'brufen 50 off', barcode: null },
      ]);
      const query = db('products as p').select('p.name');
      applySort(query, SORTS, { sort: 'name', order: 'asc' });
      whereSearch(query, ['p.name', 'p.barcode'], '50%_off');
      assert.deepEqual((await query).map((row) => row.name), ['Aspirin', 'zinc 50%_OFF']);
    } finally {
      await db.destroy();
    }
  });
});
