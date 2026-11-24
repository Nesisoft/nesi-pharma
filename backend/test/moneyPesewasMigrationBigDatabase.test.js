/**
 * Migration 029 on a big database from an older version: 50,000 sales with
 * 100,000 lines and payments, written as floats. It converts in chunks and
 * tells the desktop app how far it is after each one (the app keeps waiting
 * while messages arrive), and every amount comes out exact.
 */
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import crypto from 'crypto';
import { fork } from 'child_process';
import { fileURLToPath } from 'url';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, editFile, MIGRATIONS_DIR } from './backupFixtures.js';

const MIGRATION = '029_store_money_as_pesewas.js';
const SALES = 50000;
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrateChild.js');

describe('Migration 029 on a big database', { timeout: 180000 }, () => {
  let root;
  let file;

  before(async () => {
    root = makeTempDir('adurofie-pesewas-big-');
    file = path.join(root, 'big.db');
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION), products: 1 });
    editFile(file, (connection) => {
      const { id: branchId } = connection.prepare('SELECT id FROM branches').get();
      const { id: userId } = connection.prepare('SELECT id FROM users').get();
      const { id: productId } = connection.prepare('SELECT id FROM products').get();
      const stamp = '2025-06-01T10:00:00.000Z';
      const sale = connection.prepare(`INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, discount_amount, total_amount, payment_method,
        status, refund_total, net_amount, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, 'Cash', 'completed', 0, ?, ?, ?, ?)`);
      const line = connection.prepare(`INSERT INTO sale_items (id, sale_id, product_id, batch_number, quantity, cost_price, unit_price, discount_amount, subtotal, created_at)
        VALUES (?, ?, ?, 'B', ?, ?, ?, 0, ?, ?)`);
      const payment = connection.prepare(`INSERT INTO sale_payments (id, sale_id, payment_method, amount, created_at) VALUES (?, ?, 'Cash', ?, ?)`);
      connection.transaction(() => {
        for (let i = 0; i < SALES; i += 1) {
          // Prices with float noise: 1.10 x 3 is 3.3000000000000003
          const price = 1.1 + (i % 100) * 0.01;
          const total = price * 3 + 0.005;
          const saleId = crypto.randomUUID();
          sale.run(saleId, branchId, `SL-2025-${i}`, stamp, total, total, total, userId, stamp, stamp);
          line.run(crypto.randomUUID(), saleId, productId, 2, price / 2, price, price * 2, stamp);
          line.run(crypto.randomUUID(), saleId, productId, 1, price / 2, price, price + 0.005, stamp);
          payment.run(crypto.randomUUID(), saleId, total, stamp);
        }
      })();
    });
  });

  after(() => {
    removeDir(root);
  });

  it('converts in chunks with progress messages, quickly enough, and exactly', async () => {
    const messages = [];
    const result = await new Promise((resolve, reject) => {
      const child = fork(CHILD, [file, MIGRATIONS_DIR], { stdio: 'ignore' });
      child.on('message', (message) => {
        if (message?.type === 'progress') messages.push(message);
        else resolve(message);
      });
      child.on('error', reject);
      child.on('exit', (code) => code && reject(new Error(`child exited with ${code}`)));
    });

    assert.equal(result.type, 'done', JSON.stringify(result));
    // Well inside the desktop app's 60 s for each wait between messages
    assert.ok(result.durationMs < 60000, `took ${result.durationMs} ms`);

    // A message per chunk of 50,000 rows (sale_items alone is 2 chunks),
    // from 029 (money) and then 030 (paid amounts), each counting up to its end
    for (const task of ['money', 'paid-amounts']) {
      const ofTask = messages.filter((message) => message.task === task);
      assert.ok(ofTask.length >= (task === 'money' ? 5 : 2), `${ofTask.length} ${task} progress messages`);
      const last = ofTask[ofTask.length - 1];
      assert.equal(last.done, last.total);
      assert.ok(ofTask.every((message, index) => index === 0 || message.done >= ofTask[index - 1].done));
    }
    assert.equal(messages[0].task, 'money');

    // Every amount is a whole number of pesewas and rounded the right way
    const odd = queryFile(file, `SELECT
      (SELECT COUNT(*) FROM sales WHERE total_amount <> ROUND(total_amount)) +
      (SELECT COUNT(*) FROM sale_items WHERE subtotal <> ROUND(subtotal) OR unit_price <> ROUND(unit_price)) +
      (SELECT COUNT(*) FROM sale_payments WHERE amount <> ROUND(amount)) AS n`)[0].n;
    assert.equal(odd, 0);
    // The first sale: 1.10 x 3 + 0.005 = 3.305 -> 331 pesewas (half away from zero)
    const first = queryFile(file, "SELECT total_amount FROM sales WHERE sale_number = 'SL-2025-0'")[0];
    assert.equal(first.total_amount, 331);
    const lines = queryFile(file, "SELECT si.subtotal FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.sale_number = 'SL-2025-0' ORDER BY si.subtotal");
    assert.deepEqual(lines.map((row) => row.subtotal), [111, 220]);
    assert.equal(queryFile(file, "SELECT value FROM database_info WHERE key = 'money_unit'")[0].value, 'pesewas');
    // 030: every sale's lines add up to its total
    const unbalanced = queryFile(file, `SELECT COUNT(*) AS n FROM sales s
      WHERE s.total_amount <> (SELECT SUM(paid_amount) FROM sale_items si WHERE si.sale_id = s.id)`)[0].n;
    assert.equal(unbalanced, 0);
  });
});
