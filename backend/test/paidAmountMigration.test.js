/**
 * Migration 030 (sale_items.paid_amount) on a database made before it: the
 * SQL split gives exactly what allocate() gives for every sale, lines add up
 * to their sale's total, and the guard triggers cover the new column.
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, editFile, MIGRATIONS_DIR } from './backupFixtures.js';
import { allocate } from '../src/constants/money.js';

const MIGRATION = '030_add_sale_item_paid_amount.js';
const stamp = '2025-06-01T10:00:00.000Z';

describe('Migration 030: what each sale line was paid', () => {
  let root;
  let file;
  const expected = new Map();

  before(async () => {
    root = makeTempDir('adurofie-paid-amount-');
    file = path.join(root, 'old.db');
    // Money already in pesewas (029 ran), paid_amount not there yet
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION), products: 1 });
    let seed = 7;
    const random = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    editFile(file, (connection) => {
      const { id: branchId } = connection.prepare('SELECT id FROM branches').get();
      const { id: userId } = connection.prepare('SELECT id FROM users').get();
      const { id: productId } = connection.prepare('SELECT id FROM products').get();
      const sale = connection.prepare(`INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, discount_amount, total_amount, payment_method, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Cash', 'completed', ?, ?, ?)`);
      const line = connection.prepare(`INSERT INTO sale_items (id, sale_id, product_id, batch_number, quantity, unit_price, discount_amount, subtotal, created_at)
        VALUES (?, ?, ?, 'B', 1, ?, 0, ?, ?)`);
      connection.transaction(() => {
        for (let i = 0; i < 400; i += 1) {
          const saleId = crypto.randomUUID();
          // 1 to 6 lines of 0 to 50,000 pesewas; up to all of it off
          const subtotals = Array.from({ length: 1 + random(6) }, () => (random(5) === 0 ? random(10) : random(50000)));
          const lines = subtotals.reduce((a, b) => a + b, 0);
          const total = i === 0 ? 0 : lines - random(Math.max(1, Math.floor(lines / 3)));
          sale.run(saleId, branchId, `SL-${i}`, stamp, lines, lines - total, total, userId, stamp, stamp);
          for (const subtotal of subtotals) line.run(crypto.randomUUID(), saleId, productId, subtotal, subtotal, stamp);
          expected.set(saleId, allocate(total, subtotals));
        }
        // A sale whose lines were all free, and a line without a sale
        const free = crypto.randomUUID();
        sale.run(free, branchId, 'SL-FREE', stamp, 0, 0, 5, userId, stamp, stamp);
        line.run(crypto.randomUUID(), free, productId, 0, 0, stamp);
        line.run(crypto.randomUUID(), free, productId, 0, 0, stamp);
        expected.set(free, [3, 2]);
        line.run('orphan-line', crypto.randomUUID(), productId, 250, 250, stamp);
      })();
    });

    const db = knex({ client: 'better-sqlite3', connection: { filename: file }, useNullAsDefault: true, migrations: { directory: MIGRATIONS_DIR } });
    try {
      await db.migrate.latest();
    } finally {
      await db.destroy();
    }
  });

  after(() => {
    removeDir(root);
  });

  it('gives every sale the same split as allocate(), adding up to its total', () => {
    const rows = queryFile(file, 'SELECT sale_id, paid_amount FROM sale_items WHERE sale_id IN (SELECT id FROM sales) ORDER BY rowid');
    const bySale = new Map();
    for (const row of rows) {
      if (!bySale.has(row.sale_id)) bySale.set(row.sale_id, []);
      bySale.get(row.sale_id).push(row.paid_amount);
    }
    assert.equal(bySale.size, expected.size);
    for (const [saleId, parts] of expected) {
      assert.deepEqual(bySale.get(saleId), parts, saleId);
    }
    const mismatched = queryFile(file, `SELECT COUNT(*) AS n FROM sales s
      WHERE s.total_amount <> (SELECT SUM(paid_amount) FROM sale_items si WHERE si.sale_id = s.id)`)[0].n;
    assert.equal(mismatched, 0);
  });

  it('keeps a line without a sale at its own subtotal', () => {
    assert.equal(queryFile(file, "SELECT paid_amount FROM sale_items WHERE id = 'orphan-line'")[0].paid_amount, 250);
  });

  it('guards the new column like the other money columns', () => {
    editFile(file, (connection) => {
      assert.throws(() => connection.prepare("UPDATE sale_items SET paid_amount = 12.5 WHERE id = 'orphan-line'").run(), /MONEY_NOT_PESEWAS/);
      connection.prepare("UPDATE sale_items SET paid_amount = 300 WHERE id = 'orphan-line'").run();
    });
    assert.equal(queryFile(file, "SELECT key FROM database_info WHERE key LIKE 'money_030_%'").length, 0);
  });
});
