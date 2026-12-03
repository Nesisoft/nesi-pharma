/**
 * Migration 023 on a big database, in a file of its own: building tens of
 * thousands of rows takes most of the time, and node --test gives each file
 * its own time limit.
 */
import { sqliteOnly } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, queryFile, migrationsFrom, MIGRATIONS_DIR } from './backupFixtures.js';
import { DOCUMENTS, YEAR, documentRow, insertIntoFile, ownerOf, pad } from './documentFixtures.js';

const UNIQUE_INDEXES = Object.values(DOCUMENTS).map(({ table, scope, column }) => `${table}_${scope}_${column}_unique`);

function uniqueIndexesIn(file) {
  return queryFile(file, "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE '%_unique'")
    .filter(({ name }) => UNIQUE_INDEXES.includes(name));
}

function openKnex(file) {
  return knex({
    client: 'better-sqlite3',
    connection: { filename: file },
    useNullAsDefault: true,
    migrations: { directory: MIGRATIONS_DIR },
  });
}

describe('Document counters migration (big database)', { skip: sqliteOnly('it updates an SQLite database of an older version') }, () => {
  let root;

  before(() => {
    root = makeTempDir('adurofie-docnumbers-big-');
  });

  after(() => {
    removeDir(root);
  });

  describe('a big database', () => {
    it('is updated well within the 60 seconds the desktop app gives the backend to start', async (context) => {
      const file = path.join(root, 'big.db');
      // Built before migration 023; the update then runs 023 and every later migration
      await buildPharmacyDatabase(file, { name: 'Busy Pharmacy', skipLastMigrations: migrationsFrom('023_add_document_counters.js') });
      const fileOwner = ownerOf(file);
      const secondBranch = { ...fileOwner, branchId: crypto.randomUUID() };
      const at = (i) => new Date(Date.UTC(YEAR - 1, 0, 1) + i * 60000).toISOString();

      // A busy branch stuck at SL-YYYY-10000 for months, and last year's sales
      const sales = [];
      for (let i = 0; i < 30000; i += 1) sales.push(documentRow('sale', fileOwner, `SL-${YEAR}-10000`, { createdAt: at(i) }));
      for (let i = 1; i <= 9999; i += 1) sales.push(documentRow('sale', fileOwner, `SL-${YEAR - 1}-${pad(i)}`, { createdAt: at(i) }));
      for (let i = 1; i <= 9999; i += 1) sales.push(documentRow('sale', secondBranch, `SL-${YEAR}-${pad(i)}`, { createdAt: at(i) }));
      insertIntoFile(file, 'sales', sales);
      const others = {
        return: 10000,
        cash_session: 3000,
        prescription: 5000,
        purchase_order: 5000,
        goods_receipt: 5000,
        supplier_invoice: 5000,
        supplier_payment: 5000,
      };
      for (const [type, count] of Object.entries(others)) {
        const rows = [];
        for (let i = 1; i <= count; i += 1) {
          rows.push(documentRow(type, fileOwner, `${DOCUMENTS[type].prefix}-${YEAR}-${pad(i)}`, { createdAt: at(i) }));
        }
        insertIntoFile(file, DOCUMENTS[type].table, rows);
      }
      // Stock movements are the biggest table on a real PC
      const movements = [];
      for (let i = 0; i < 100000; i += 1) {
        movements.push({
          id: crypto.randomUUID(),
          branch_id: fileOwner.branchId,
          product_id: crypto.randomUUID(),
          batch_number: 'B',
          movement_type: 'out',
          quantity: 1,
          reference_type: 'sale',
          reference_id: crypto.randomUUID(),
          reference_number: `SL-${YEAR}-10000`,
          created_by: fileOwner.userId,
          created_at: at(i),
        });
      }
      insertIntoFile(file, 'stock_movements', movements);

      const other = openKnex(file);
      let elapsed;
      try {
        const started = Date.now();
        await other.migrate.latest();
        elapsed = Date.now() - started;
      } finally {
        await other.destroy();
      }

      context.diagnostic(`migrations from 023 on ${sales.length + 38000} documents took ${elapsed} ms`);
      assert.ok(elapsed < 10000, `took ${elapsed} ms`);
      assert.equal(uniqueIndexesIn(file).length, 8);
      const counters = queryFile(file, "SELECT scope_id, year, last_number FROM document_counters WHERE document_type = 'sale'");
      const byScopeAndYear = (a, b) => `${a.scope_id}/${a.year}`.localeCompare(`${b.scope_id}/${b.year}`);
      assert.deepEqual(
        counters.sort(byScopeAndYear),
        [
          { scope_id: fileOwner.branchId, year: YEAR - 1, last_number: 9999 },
          { scope_id: fileOwner.branchId, year: YEAR, last_number: 10000 },
          { scope_id: secondBranch.branchId, year: YEAR, last_number: 9999 },
        ].sort(byScopeAndYear)
      );
    });
  });
});
