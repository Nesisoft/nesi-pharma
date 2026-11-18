/**
 * Migration 028 (indexes for server-side lists) on a database made before it:
 * indexes only, no data change, and safe on a database that already has one.
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import Database from 'better-sqlite3';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, MIGRATIONS_DIR } from './backupFixtures.js';

const MIGRATION = '028_add_list_search_indexes.js';
const INDEXES = {
  products: 'products_organization_id_name_nocase_id_index',
  sales: ['sales_branch_id_created_by_sale_date_index', 'sales_customer_id_sale_date_index'],
  audit_logs: 'audit_logs_organization_id_created_at_index',
};

describe('Migration 028: list indexes', () => {
  let root;

  before(() => {
    root = makeTempDir('adurofie-list-indexes-');
  });

  after(() => {
    removeDir(root);
  });

  function openKnex(file) {
    return knex({
      client: 'better-sqlite3',
      connection: { filename: file },
      useNullAsDefault: true,
      migrations: { directory: MIGRATIONS_DIR },
    });
  }

  const indexesOf = (file, table) => queryFile(file, `PRAGMA index_list(${table})`).map(({ name }) => name);

  function allIndexes(file) {
    return Object.keys(INDEXES).flatMap((table) => indexesOf(file, table));
  }

  const expected = Object.values(INDEXES).flat();

  // Rows as an older version left them
  function addOldRows(file) {
    const connection = new Database(file);
    try {
      const { id: organizationId } = connection.prepare('SELECT id FROM organizations').get();
      const { id: branchId } = connection.prepare('SELECT id FROM branches').get();
      const { id: userId } = connection.prepare('SELECT id FROM users').get();
      const stamp = '2025-06-01T10:00:00.000Z';
      const sale = connection.prepare(`INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, total_amount, payment_method, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, 10, 10, 'Cash', 'Completed', ?, ?, ?)`);
      for (let i = 1; i <= 3; i += 1) sale.run(crypto.randomUUID(), branchId, `SL-2025-000${i}`, stamp, userId, stamp, stamp);
      connection.prepare(`INSERT INTO audit_logs (id, organization_id, user_id, entity_type, action, description, created_at)
        VALUES (?, ?, ?, 'sale', 'create', 'Sale', ?)`).run(crypto.randomUUID(), organizationId, userId, stamp);
    } finally {
      connection.close();
    }
  }

  it('adds the indexes to a database made before it and changes no data', async () => {
    const file = path.join(root, 'before.db');
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION), products: 3 });
    addOldRows(file);
    for (const name of expected) assert.ok(!allIndexes(file).includes(name), name);
    const before = queryFile(file, 'SELECT id, name FROM products ORDER BY id');

    const other = openKnex(file);
    try {
      await other.migrate.latest();
    } finally {
      await other.destroy();
    }

    for (const name of expected) assert.ok(allIndexes(file).includes(name), name);
    assert.deepEqual(queryFile(file, 'SELECT id, name FROM products ORDER BY id'), before);
    assert.equal(queryFile(file, 'SELECT count(*) AS n FROM sales')[0].n, 3);
    assert.equal(queryFile(file, 'PRAGMA integrity_check')[0].integrity_check, 'ok');
  });

  it('copes with a database that already has one of them, and can be undone and done again', async () => {
    const file = path.join(root, 'already.db');
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION) });
    const other = openKnex(file);
    try {
      await other.raw('CREATE INDEX sales_customer_id_sale_date_index ON sales (customer_id, sale_date)');
      await other.migrate.latest();
      assert.ok((await other('knex_migrations').pluck('name')).includes(MIGRATION));
      for (const name of expected) assert.ok(allIndexes(file).includes(name), name);

      // Named: later migrations may exist
      await other.migrate.down({ name: MIGRATION });
      for (const name of expected) assert.ok(!allIndexes(file).includes(name), name);
      await other.migrate.latest();
      for (const name of expected) assert.ok(allIndexes(file).includes(name), name);
    } finally {
      await other.destroy();
    }
  });
});
