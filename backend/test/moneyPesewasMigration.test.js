/**
 * Migration 029 (money as whole pesewas) on databases made by older versions:
 * exact conversion of float-era values, the repairs, the guard triggers, the
 * marker, and safety when a start is cut off or the migration runs twice.
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, editFile, MIGRATIONS_DIR } from './backupFixtures.js';
import { checkMoneyStorage, MONEY_COLUMNS } from '../src/utils/moneyDb.js';

const MIGRATION = '029_store_money_as_pesewas.js';
const stamp = '2025-06-01T10:00:00.000Z';
const id = () => crypto.randomUUID();

describe('Migration 029: money as whole pesewas', () => {
  let root;
  let count = 0;

  before(() => {
    root = makeTempDir('adurofie-pesewas-');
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

  async function migrate(file) {
    const db = openKnex(file);
    try {
      await db.migrate.latest();
    } finally {
      await db.destroy();
    }
  }

  // A database as 1.2.0 left it, with the kind of values floats produced
  async function oldDatabase() {
    count += 1;
    const file = path.join(root, `old-${count}.db`);
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION), products: 1 });
    const ids = {
      batch1: id(), batch2: id(), batch3: id(), customer: id(), sale: id(), item: id(), refund: id(),
      line1: id(), line2: id(), line3: id(), supplier: id(), account: id(), invoice1: id(), invoice2: id(),
      cancelled: id(), session: id(), cart: id(),
    };
    editFile(file, (connection) => {
      const { id: organizationId } = connection.prepare('SELECT id FROM organizations').get();
      const { id: branchId } = connection.prepare('SELECT id FROM branches').get();
      const { id: userId } = connection.prepare('SELECT id FROM users').get();
      const { id: productId } = connection.prepare('SELECT id FROM products').get();
      ids.branch = branchId;
      ids.product = productId;
      const batch = connection.prepare(`INSERT INTO inventory (id, branch_id, product_id, batch_number, quantity_in_stock, cost_price, selling_price, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, 10, ?, ?, 1, ?, ?)`);
      batch.run(ids.batch1, branchId, productId, 'B1', 1.005, 2.675, stamp, stamp);
      batch.run(ids.batch2, branchId, productId, 'B2', 3.3000000000000003, 2.7755575615628914e-17, stamp, stamp);
      batch.run(ids.batch3, branchId, productId, 'B3', 'abc', '1,250.00', stamp, stamp);

      connection.prepare(`INSERT INTO customers (id, organization_id, full_name, total_purchases, created_at, updated_at)
        VALUES (?, ?, 'Ama', ?, ?, ?)`).run(ids.customer, organizationId, 0.30000000000000004, stamp, stamp);

      // A sale of 3 x 1.00 refunded in full; the refund's lines add up to
      // 0.99 (rounded one by one), the sale line says 0.99 refunded
      connection.prepare(`INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, discount_amount, total_amount, amount_tendered, change_amount,
        payment_method, status, refund_total, net_amount, created_by, created_at, updated_at)
        VALUES (?, ?, 'SL-2025-0001', ?, 3, 0, 3, 5, 2, 'Cash', 'refunded', 3, 0, ?, ?, ?)`).run(ids.sale, branchId, stamp, userId, stamp, stamp);
      connection.prepare(`INSERT INTO sale_items (id, sale_id, product_id, batch_number, quantity, cost_price, unit_price, discount_amount, subtotal,
        quantity_refunded, refunded_amount, created_at)
        VALUES (?, ?, ?, 'B1', 3, 0.5, 1, 0, 3, 3, 0.99, ?)`).run(ids.item, ids.sale, productId, stamp);
      connection.prepare(`INSERT INTO sale_payments (id, sale_id, payment_method, amount, created_at) VALUES (?, ?, 'Cash', 3, ?)`).run(id(), ids.sale, stamp);
      connection.prepare(`INSERT INTO returns (id, branch_id, sale_id, sale_number, return_number, return_date, total_refund_amount, refund_reason, refund_method, processed_by, created_at)
        VALUES (?, ?, ?, 'SL-2025-0001', 'RET-2025-0001', ?, 1, 'Test', 'cash', ?, ?)`).run(ids.refund, branchId, ids.sale, stamp, userId, stamp);
      const line = connection.prepare(`INSERT INTO return_items (id, return_id, sale_id, sale_item_id, product_id, batch_number, quantity_returned, unit_price, refund_amount, restore_inventory, created_at)
        VALUES (?, ?, ?, ?, ?, 'B1', 1, 1, 0.33, 1, ?)`);
      for (const lineId of [ids.line1, ids.line2, ids.line3]) line.run(lineId, ids.refund, ids.sale, ids.item, productId, stamp);

      // A supplier paid in full, whose account drifted; and a cancelled
      // invoice with a payment (not counted as paid)
      connection.prepare(`INSERT INTO suppliers (id, organization_id, name, created_at, updated_at) VALUES (?, ?, 'Supplier', ?, ?)`).run(ids.supplier, organizationId, stamp, stamp);
      connection.prepare(`INSERT INTO supplier_accounts (id, organization_id, supplier_id, total_invoiced, total_paid, balance_due, created_at, updated_at)
        VALUES (?, ?, ?, 0.30000000000000004, 5.3, 2.7755575615628914e-17, ?, ?)`).run(ids.account, organizationId, ids.supplier, stamp, stamp);
      const invoice = connection.prepare(`INSERT INTO supplier_invoices (id, organization_id, branch_id, invoice_number, supplier_id, status, invoice_date,
        subtotal, total_amount, amount_paid, balance_due, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, '2025-06-01', ?, ?, ?, ?, ?, ?, ?)`);
      invoice.run(ids.invoice1, organizationId, branchId, 'SI-1', ids.supplier, 'paid', 0.1, 0.1, 0.1, 0, userId, stamp, stamp);
      invoice.run(ids.invoice2, organizationId, branchId, 'SI-2', ids.supplier, 'paid', 0.2, 0.2, 0.2, 0, userId, stamp, stamp);
      invoice.run(ids.cancelled, organizationId, branchId, 'SI-3', ids.supplier, 'cancelled', 10, 10, 5, 5, userId, stamp, stamp);
      const payment = connection.prepare(`INSERT INTO supplier_payments (id, organization_id, branch_id, supplier_id, invoice_id, payment_reference, amount,
        payment_method, payment_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'cash', '2025-06-01', ?, ?)`);
      payment.run(id(), organizationId, branchId, ids.supplier, ids.invoice1, 'PAY-1', 0.1, userId, stamp);
      payment.run(id(), organizationId, branchId, ids.supplier, ids.invoice2, 'PAY-2', 0.2, userId, stamp);
      payment.run(id(), organizationId, branchId, ids.supplier, ids.cancelled, 'PAY-3', 5, userId, stamp);

      connection.prepare(`INSERT INTO cash_sessions (id, session_number, branch_id, user_id, opening_balance, closing_balance, expected_balance, variance,
        cash_sales, cash_refunds, status, opened_at, created_at, updated_at)
        VALUES (?, 'CS-1', ?, ?, 100, NULL, NULL, -5.5, 2.135, 0, 'open', ?, ?, ?)`).run(ids.session, branchId, userId, stamp, stamp, stamp);
      connection.prepare(`INSERT INTO held_carts (id, branch_id, created_by, label, items, item_count, subtotal, created_at)
        VALUES (?, ?, ?, 'Cart', '[{"price":1.1,"quantity":3}]', 3, 3.3000000000000003, ?)`).run(ids.cart, branchId, userId, stamp);
    });
    return { file, ids };
  }

  const one = (file, sql, ...params) => queryFile(file, sql, ...params)[0];
  const indexSql = (file) => queryFile(file, "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name");
  // Indexes of the tables that existed before 029 (later migrations add tables
  // of their own, and indexes of their own on older tables: LATER_INDEXES)
  const LATER_INDEXES = new Set(['notifications_user_created', 'stock_movements_batch_history', 'stock_movements_branch_created', 'cash_sessions_branch_review', 'supplier_payments_credit_return', 'inventory_recall', 'prescriptions_org_status', 'branches_organization_id_code_unique']);
  const indexSqlOf = (file, before) => {
    const tables = new Set(queryFile(file, "SELECT DISTINCT tbl_name FROM sqlite_master WHERE type = 'index' AND name IN (" + before.map(() => '?').join(', ') + ')', ...before.map((index) => index.name)).map((row) => row.tbl_name));
    return queryFile(file, "SELECT name, sql, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")
      .filter((index) => tables.has(index.tbl_name) && !LATER_INDEXES.has(index.name))
      .map(({ name, sql }) => ({ name, sql }));
  };

  it('converts every amount to exact whole pesewas, keeps NULLs and reads text amounts', async () => {
    const { file, ids } = await oldDatabase();
    const indexesBefore = indexSql(file);

    await migrate(file);

    const batch = (batchId) => one(file, 'SELECT cost_price, selling_price, typeof(cost_price) AS type FROM inventory WHERE id = ?', batchId);
    assert.deepEqual({ ...batch(ids.batch1) }, { cost_price: 101, selling_price: 268, type: 'real' });
    assert.deepEqual({ ...batch(ids.batch2) }, { cost_price: 330, selling_price: 0, type: 'real' });
    // 'abc' is no amount (0); '1,250.00' was one
    assert.deepEqual({ ...batch(ids.batch3) }, { cost_price: 0, selling_price: 125000, type: 'real' });

    assert.equal(one(file, 'SELECT total_purchases FROM customers WHERE id = ?', ids.customer).total_purchases, 30);
    assert.deepEqual(
      { ...one(file, 'SELECT subtotal, total_amount, amount_tendered, change_amount, refund_total, net_amount FROM sales WHERE id = ?', ids.sale) },
      { subtotal: 300, total_amount: 300, amount_tendered: 500, change_amount: 200, refund_total: 300, net_amount: 0 }
    );
    const session = one(file, 'SELECT opening_balance, closing_balance, variance, cash_sales FROM cash_sessions WHERE id = ?', ids.session);
    assert.deepEqual({ ...session }, { opening_balance: 10000, closing_balance: null, variance: -550, cash_sales: 214 });
    assert.equal(one(file, 'SELECT subtotal FROM held_carts WHERE id = ?', ids.cart).subtotal, 330);
    // The cart's lines stay the till's snapshot, in cedis
    assert.equal(one(file, 'SELECT items FROM held_carts WHERE id = ?', ids.cart).items, '[{"price":1.1,"quantity":3}]');

    // Every money value is a whole number now
    const tables = queryFile(file, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'money_whole_pesewas_%_insert'");
    // One per table with money (later migrations add tables: cash_movements in 034)
    assert.equal(tables.length, Object.keys(MONEY_COLUMNS).length);
    assert.deepEqual(indexSqlOf(file, indexesBefore), indexesBefore, 'indexes untouched');
    assert.equal(one(file, "SELECT value FROM database_info WHERE key = 'money_unit'").value, 'pesewas');
    assert.equal(queryFile(file, "SELECT key FROM database_info WHERE key LIKE 'money_029_%'").length, 0);
  });

  it('repairs return lines, sale lines and supplier accounts, but never sale totals or payments', async () => {
    const { file, ids } = await oldDatabase();
    await migrate(file);

    // The 1 pesewa the lines were short goes to the first largest line
    const lines = queryFile(file, 'SELECT id, refund_amount FROM return_items WHERE return_id = ? ORDER BY rowid', ids.refund);
    assert.deepEqual(lines.map((row) => row.refund_amount), [34, 33, 33]);
    assert.equal(one(file, 'SELECT total_refund_amount FROM returns WHERE id = ?', ids.refund).total_refund_amount, 100);
    assert.equal(one(file, 'SELECT refunded_amount FROM sale_items WHERE id = ?', ids.item).refunded_amount, 100);

    // Paid in full: owes nothing. The cancelled invoice's payment isn't paid.
    assert.deepEqual(
      { ...one(file, 'SELECT total_invoiced, total_paid, balance_due FROM supplier_accounts WHERE id = ?', ids.account) },
      { total_invoiced: 30, total_paid: 30, balance_due: 0 }
    );
    assert.equal(one(file, 'SELECT SUM(amount) AS paid FROM sale_payments WHERE sale_id = ?', ids.sale).paid, 300);
    assert.equal(one(file, 'SELECT amount_paid FROM supplier_invoices WHERE id = ?', ids.cancelled).amount_paid, 500);
  });

  it('refuses amounts that are not whole pesewas from then on', async () => {
    const { file, ids } = await oldDatabase();
    await migrate(file);

    editFile(file, (connection) => {
      const insert = connection.prepare(`INSERT INTO inventory (id, branch_id, product_id, batch_number, quantity_in_stock, cost_price, selling_price, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, 1, ?, ?)`);
      assert.throws(() => insert.run(id(), ids.branch, ids.product, 'X1', 500, 12.5, stamp, stamp), /MONEY_NOT_PESEWAS/);
      assert.throws(() => insert.run(id(), ids.branch, ids.product, 'X2', 'abc', 1250, stamp, stamp), /MONEY_NOT_PESEWAS/);
      insert.run(id(), ids.branch, ids.product, 'X3', 500, 1250, stamp, stamp);
      assert.throws(() => connection.prepare('UPDATE inventory SET selling_price = 2.5 WHERE id = ?').run(ids.batch1), /MONEY_NOT_PESEWAS/);
      // Stock changes don't look at the prices
      connection.prepare('UPDATE inventory SET quantity_in_stock = quantity_in_stock - 1 WHERE id = ?').run(ids.batch1);
      assert.throws(() => connection.prepare('UPDATE supplier_accounts SET balance_due = balance_due + 0.1').run(), /MONEY_NOT_PESEWAS/);
    });
  });

  it('never converts twice: run again without its record, or after the marker alone', async () => {
    const { file, ids } = await oldDatabase();
    await migrate(file);
    const before = one(file, 'SELECT cost_price, selling_price FROM inventory WHERE id = ?', ids.batch1);

    // The migration's record is lost (the marker says it's done)
    editFile(file, (connection) => connection.prepare('DELETE FROM knex_migrations WHERE name = ?').run(MIGRATION));
    await migrate(file);

    assert.deepEqual(one(file, 'SELECT cost_price, selling_price FROM inventory WHERE id = ?', ids.batch1), before);
    assert.equal(one(file, 'SELECT COUNT(*) AS n FROM knex_migrations WHERE name = ?', MIGRATION).n, 1);
  });

  it('carries on after a start cut off half-way, without converting the finished tables again', async () => {
    const { file, ids } = await oldDatabase();
    // As if the first start converted inventory, then was killed
    editFile(file, (connection) => {
      connection.exec('CREATE TABLE database_info (key varchar(100) PRIMARY KEY, value text, updated_at varchar(255))');
      connection.exec('UPDATE inventory SET cost_price = CAST(ROUND(ROUND(cost_price * 100, 6)) AS INTEGER), selling_price = CAST(ROUND(ROUND(selling_price * 100, 6)) AS INTEGER) WHERE typeof(cost_price) = \'real\'');
      connection.prepare("INSERT INTO database_info (key, value, updated_at) VALUES ('money_029_table:inventory', 'done', ?)").run(stamp);
    });

    await migrate(file);

    assert.deepEqual(
      { ...one(file, 'SELECT cost_price, selling_price FROM inventory WHERE id = ?', ids.batch1) },
      { cost_price: 101, selling_price: 268 }
    );
    assert.equal(one(file, 'SELECT total_amount FROM sales WHERE id = ?', ids.sale).total_amount, 300);
  });

  it('carries on part-way through a table from the last row it converted', async () => {
    const { file, ids } = await oldDatabase();
    // As if the first start converted the sales up to the first one, then was killed
    let secondSale;
    editFile(file, (connection) => {
      connection.exec('CREATE TABLE database_info (key varchar(100) PRIMARY KEY, value text, updated_at varchar(255))');
      const { row_id: rowId } = connection.prepare('SELECT rowid AS row_id FROM sales WHERE id = ?').get(ids.sale);
      connection.prepare('UPDATE sales SET subtotal = 300, total_amount = 300, amount_tendered = 500, change_amount = 200, refund_total = 300, net_amount = 0 WHERE id = ?').run(ids.sale);
      connection.prepare("INSERT INTO database_info (key, value, updated_at) VALUES ('money_029_rowid:sales', ?, ?)").run(String(rowId), stamp);
      // A sale after it, not converted yet
      secondSale = id();
      const { id: userId } = connection.prepare('SELECT id FROM users').get();
      connection.prepare(`INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, total_amount, payment_method, status, created_by, created_at, updated_at)
        VALUES (?, ?, 'SL-2025-0002', ?, 2.675, 2.675, 'Cash', 'completed', ?, ?, ?)`).run(secondSale, ids.branch, stamp, userId, stamp, stamp);
    });

    await migrate(file);

    assert.equal(one(file, 'SELECT total_amount FROM sales WHERE id = ?', ids.sale).total_amount, 300);
    assert.equal(one(file, 'SELECT total_amount FROM sales WHERE id = ?', secondSale).total_amount, 268);
  });

  it('is checked at every start: no marker, no start; lost triggers come back', async () => {
    const { file } = await oldDatabase();
    await migrate(file);
    const db = openKnex(file);
    try {
      assert.deepEqual(await checkMoneyStorage(db), { converted: true });

      await db.raw('DROP TRIGGER money_whole_pesewas_sales_insert');
      await checkMoneyStorage(db);
      const restored = await db.raw("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'money_whole_pesewas_sales_insert'");
      assert.equal(restored.length, 1);

      await db('database_info').where('key', 'money_unit').delete();
      await assert.rejects(checkMoneyStorage(db), (error) => error.code === 'MONEY_UNIT_UNKNOWN');
    } finally {
      await db.destroy();
    }
  });

  it('can be rolled back to cedis', async () => {
    const { file, ids } = await oldDatabase();
    await migrate(file);
    const db = openKnex(file);
    try {
      // 030 (paid amounts) first, then 029
      while ((await db.migrate.list())[0].some((m) => (m.name || m.file) === MIGRATION)) {
        await db.migrate.down();
      }
    } finally {
      await db.destroy();
    }
    assert.deepEqual(
      { ...one(file, 'SELECT cost_price, selling_price FROM inventory WHERE id = ?', ids.batch1) },
      { cost_price: 1.01, selling_price: 2.68 }
    );
    assert.equal(queryFile(file, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'money_whole_pesewas_%'").length, 0);
  });
});
