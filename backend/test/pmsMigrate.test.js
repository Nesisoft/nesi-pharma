/**
 * pms-migrate (src/db/postgres/pmsMigrate.js): a desktop backup copied into
 * an empty PostgreSQL database, checked, with its manifest. PostgreSQL only
 * (npm run test:postgres): the target is this test file's own database, and
 * more from createPostgresTestDatabase().
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import knex from 'knex';
import { startTestServer } from './harness.js';
import { postgresOnly, createPostgresTestDatabase } from './postgresTestDatabase.js';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, migrationFiles, editFile, sha256 } from './backupFixtures.js';
import { migrateToPostgres } from '../src/db/postgres/pmsMigrate.js';
import { databaseConfig } from '../src/config/databaseConfig.js';
import { knexConfig } from '../src/db/knexConfig.js';
import { setUpBackupKey, encryptBackupFile } from '../src/services/backupEncryption.js';

const OWNER_PASSWORD = 'Owner-password-1';
const stamp = (seconds) => new Date(Date.UTC(2026, 10, 1, 9, 0, seconds)).toISOString();

/**
 * A pharmacy's database with the values SQLite lets through: a yes/no column
 * holding 'true', money written as 1250.0, a part of a pack in stock, sales
 * whose ids sort in another order than they were made, a sign-in session, an
 * old "licence enforcement since" date and a name outside ASCII
 */
async function pharmacyBackup(file) {
  const owner = await buildPharmacyDatabase(file, { name: 'Copy Pharmacy', products: 3, password: OWNER_PASSWORD });
  editFile(file, (c) => {
    const branch = c.prepare('SELECT id FROM branches').pluck().get();
    const products = c.prepare('SELECT id FROM products ORDER BY name').pluck().all();
    c.prepare("UPDATE products SET requires_prescription = 'true' WHERE id = ?").run(products[0]);
    const batch = c.prepare(
      'INSERT INTO inventory (id, branch_id, product_id, batch_number, quantity_in_stock, cost_price, selling_price, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    batch.run('batch-1', branch, products[0], 'B1', 12.5, 800, 1250.0, stamp(0), stamp(0));
    batch.run('batch-2', branch, products[1], 'B2', 40, 300, 450, stamp(1), stamp(1));
    const sale = c.prepare(
      'INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, total_amount, payment_method, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const line = c.prepare(
      'INSERT INTO sale_items (id, sale_id, product_id, batch_number, quantity, unit_price, subtotal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    ['zz-sale', 'aa-sale', 'mm-sale'].forEach((id, i) => {
      sale.run(id, branch, `SL-2026-000${i + 1}`, stamp(10), 2500, 2500, 'cash', owner.userId, stamp(10), stamp(10));
      line.run(`${id}-line`, id, products[0], 'B1', 2, 1250, 2500, stamp(10));
    });
    c.prepare('INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
      'session-1', owner.userId, 'desktop-token', stamp(59), stamp(0)
    );
    c.prepare("UPDATE database_info SET value = '2026-01-15T08:00:00.000Z' WHERE key = 'licence_enforcement_since'").run();
    c.prepare("UPDATE organizations SET name = 'Nkwa Pharmacy — Kumasi ✓' WHERE id = ?").run(owner.organizationId);
  });
  return owner;
}

function postgres(url) {
  return knex(knexConfig(databaseConfig({ DB_CLIENT: 'postgres', DATABASE_URL: url })));
}

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  assert.fail('pms-migrate copied it');
}

describe('pms-migrate', { skip: postgresOnly('it copies into PostgreSQL') }, () => {
  let dir;
  let file;
  let owner;
  let target;
  let t;

  before(async () => {
    dir = makeTempDir('adurofie-pms-migrate-');
    file = path.join(dir, 'backup.db');
    owner = await pharmacyBackup(file);
    // This test file's own database, which the test server opens below
    target = process.env.TEST_DATABASE_URL;
  });

  after(async () => {
    await t?.close();
    removeDir(dir);
  });

  it('copies a backup into an empty PostgreSQL database, checks it and writes a manifest', async () => {
    const before = sha256(file);
    const manifestPath = path.join(dir, 'manifest.json');
    const lines = [];
    const manifest = await migrateToPostgres({ source: file, targetUrl: target, manifestPath, log: (line) => lines.push(line) });

    assert.equal(manifest.ok, true);
    assert.equal(sha256(file), before, 'the backup is never changed');
    const written = fs.readFileSync(manifestPath, 'utf8');
    assert.deepEqual(JSON.parse(written), manifest);
    assert.equal(manifest.source.sha256, before);
    assert.equal(manifest.source.updatedTo, migrationFiles().at(-1));
    assert.equal(manifest.target.database, new URL(target).pathname.slice(1));
    assert.ok(!written.includes(new URL(target).password), 'never the database password');
    assert.ok(lines.some((line) => line.includes('sales: 3 rows')), lines.join('\n'));

    const db = postgres(target);
    try {
      for (const [table, { rows }] of Object.entries(manifest.tables)) {
        const { count } = await db(table).count('* as count').first();
        assert.equal(count, rows, table);
      }
      // Sign-in sessions stay on the PC
      assert.deepEqual(manifest.skipped, { sessions: 1 });
      assert.equal((await db('sessions').count('* as count').first()).count, 0);
      // Sync's state and outbox are each database's own (migration 050)
      assert.equal(manifest.tables.sync_outbox, undefined);
      assert.equal(manifest.tables.sync_state, undefined);
      assert.equal((await db('sync_state').where('id', 1).first()).capture, 0);
      // Values in PostgreSQL's types
      const products = await db('products').orderBy('name').select('requires_prescription');
      assert.deepEqual(products.map((row) => row.requires_prescription), [1, 0, 0]);
      const batch = await db('inventory').where('id', 'batch-1').first();
      assert.equal(batch.selling_price, 1250);
      assert.equal(batch.quantity_in_stock, 12.5);
      assert.equal((await db('organizations').first('name')).name, 'Nkwa Pharmacy — Kumasi ✓');
      // The order the sales were made in, and new rows after them
      assert.deepEqual(await db('sales').orderBy('rowid').pluck('id'), ['zz-sale', 'aa-sale', 'mm-sale']);
      await db('sales').insert({
        id: 'new-sale', branch_id: batch.branch_id, sale_number: 'SL-2026-0004', sale_date: stamp(20), subtotal: 0, total_amount: 0,
        payment_method: 'cash', created_by: owner.userId, created_at: stamp(20), updated_at: stamp(20),
      });
      assert.equal((await db('sales').where('id', 'new-sale').first('rowid')).rowid, 4);
      await db('sales').where('id', 'new-sale').delete();
      // The pharmacy's own dates, not the day it was copied
      const info = Object.fromEntries((await db('database_info').select('key', 'value')).map((row) => [row.key, row.value]));
      assert.equal(info.licence_enforcement_since, '2026-01-15T08:00:00.000Z');
      assert.equal(info.money_unit, 'pesewas');
      // Totals
      assert.equal(manifest.totals.money.inventory.selling_price, 1700);
      assert.equal(manifest.totals.money.sales.total_amount, 7500);
      assert.equal(manifest.totals.stock, 52.5);
    } finally {
      await db.destroy();
    }
  });

  it('gives a pharmacy that works: its owner signs in and sees its products and sales', async () => {
    t = await startTestServer({ seed: false, plan: 'free' });
    const signIn = await t.request('POST', '/auth/login', { body: { username: owner.username, password: OWNER_PASSWORD } });
    assert.equal(signIn.status, 200, JSON.stringify(signIn.body));
    const token = signIn.body.data.token;
    const products = await t.request('GET', '/products', { token });
    assert.equal(products.status, 200, JSON.stringify(products.body));
    assert.equal(products.body.total, 3);
    const sales = await t.request('GET', '/sales', { token });
    assert.equal(sales.status, 200, JSON.stringify(sales.body));
    assert.deepEqual(sales.body.data.map((sale) => sale.sale_number).sort(), ['SL-2026-0001', 'SL-2026-0002', 'SL-2026-0003']);
  });

  it('refuses a database that already holds a pharmacy, and says so in the manifest', async () => {
    const manifestPath = path.join(dir, 'refused.json');
    assert.equal(await refusal(migrateToPostgres({ source: file, targetUrl: target, manifestPath })), 'TARGET_NOT_EMPTY');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.ok, false);
    assert.equal(manifest.error.code, 'TARGET_NOT_EMPTY');
    const db = postgres(target);
    try {
      assert.equal((await db('organizations').count('* as count').first()).count, 1);
    } finally {
      await db.destroy();
    }
  });

  it('updates an older backup on a copy first (money in cedis then), leaving the backup as it was', async () => {
    const older = path.join(dir, 'older.db');
    await buildPharmacyDatabase(older, { skipLastMigrations: migrationsFrom('029_store_money_as_pesewas.js') });
    editFile(older, (c) => {
      const branch = c.prepare('SELECT id FROM branches').pluck().get();
      const product = c.prepare('SELECT id FROM products').pluck().get();
      c.prepare(
        'INSERT INTO inventory (id, branch_id, product_id, batch_number, quantity_in_stock, cost_price, selling_price, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run('old-batch', branch, product, 'OLD', 10, 8, 12.5, stamp(0), stamp(0));
    });
    const before = sha256(older);
    const other = await createPostgresTestDatabase();

    const manifest = await migrateToPostgres({ source: older, targetUrl: other });

    assert.equal(sha256(older), before);
    const files = migrationFiles();
    assert.equal(manifest.source.lastMigration, files[files.indexOf('029_store_money_as_pesewas.js') - 1]);
    assert.equal(manifest.source.updatedTo, files.at(-1));
    const db = postgres(other);
    try {
      const batch = await db('inventory').where('id', 'old-batch').first();
      assert.equal(batch.selling_price, 1250);
      assert.equal(batch.cost_price, 800);
    } finally {
      await db.destroy();
    }
  });

  it('opens an encrypted backup with its backup password or recovery key', async () => {
    const keyFile = path.join(dir, 'backup-key.json');
    const { key, recoveryKey } = await setUpBackupKey(keyFile, 'Backup-password-9');
    const encrypted = path.join(dir, 'backup.db.enc');
    await encryptBackupFile(file, encrypted, key);
    const other = await createPostgresTestDatabase();

    assert.equal(await refusal(migrateToPostgres({ source: encrypted, targetUrl: other })), 'BACKUP_PASSWORD_NEEDED');
    assert.equal(await refusal(migrateToPostgres({ source: encrypted, targetUrl: other, secret: 'Not-the-password-1' })), 'BACKUP_PASSWORD_WRONG');
    const manifest = await migrateToPostgres({ source: encrypted, targetUrl: other, secret: recoveryKey });
    assert.equal(manifest.source.encrypted, true);
    assert.equal(manifest.tables.sales.rows, 3);
  });

  it('refuses a backup from a newer version, and a file that is not a backup', async () => {
    const newer = path.join(dir, 'newer.db');
    fs.copyFileSync(file, newer);
    editFile(newer, (c) => c.prepare("INSERT INTO knex_migrations (name, batch, migration_time) VALUES ('999_from_a_newer_version.js', 99, ?)").run(Date.now()));
    const before = sha256(newer);
    const other = await createPostgresTestDatabase();
    assert.equal(await refusal(migrateToPostgres({ source: newer, targetUrl: other })), 'SOURCE_TOO_NEW');
    assert.equal(sha256(newer), before);

    const text = path.join(dir, 'notes.txt');
    fs.writeFileSync(text, 'not a database');
    assert.equal(await refusal(migrateToPostgres({ source: text, targetUrl: other })), 'NOT_A_DATABASE');
    assert.equal(await refusal(migrateToPostgres({ source: path.join(dir, 'missing.db'), targetUrl: other })), 'SOURCE_NOT_FOUND');
  });

  it('refuses document numbers used twice before version 1.2.0 (PostgreSQL has no room for them)', async () => {
    const twice = path.join(dir, 'twice.db');
    fs.copyFileSync(file, twice);
    editFile(twice, (c) => {
      const sale = c.prepare('SELECT * FROM sales WHERE id = ?').get('aa-sale');
      // Before migration 023's unique indexes, which leave older documents alone
      c.prepare('INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, total_amount, payment_method, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('old-twin', sale.branch_id, 'SL-2020-0001', '2020-01-01T10:00:00.000Z', 100, 100, 'cash', sale.created_by, '2020-01-01T10:00:00.000Z', '2020-01-01T10:00:00.000Z');
      c.prepare('INSERT INTO sales (id, branch_id, sale_number, sale_date, subtotal, total_amount, payment_method, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('old-twin-2', sale.branch_id, 'SL-2020-0001', '2020-01-02T10:00:00.000Z', 100, 100, 'cash', sale.created_by, '2020-01-02T10:00:00.000Z', '2020-01-02T10:00:00.000Z');
    });
    const other = await createPostgresTestDatabase();
    assert.equal(await refusal(migrateToPostgres({ source: twice, targetUrl: other })), 'DOCUMENT_NUMBERS_USED_TWICE');
  });

  it('leaves the target empty when a value can not be copied, and copies once it is fixed', async () => {
    const odd = path.join(dir, 'odd.db');
    fs.copyFileSync(file, odd);
    editFile(odd, (c) => c.prepare("UPDATE inventory SET quantity_in_stock = 'lots' WHERE id = 'batch-2'").run());
    const other = await createPostgresTestDatabase();

    assert.equal(await refusal(migrateToPostgres({ source: odd, targetUrl: other })), 'VALUE_NOT_COPYABLE');
    const db = postgres(other);
    try {
      for (const table of ['organizations', 'products', 'inventory', 'sales']) {
        assert.equal((await db(table).count('* as count').first()).count, 0, table);
      }
    } finally {
      await db.destroy();
    }

    editFile(odd, (c) => c.prepare("UPDATE inventory SET quantity_in_stock = 40 WHERE id = 'batch-2'").run());
    const manifest = await migrateToPostgres({ source: odd, targetUrl: other });
    assert.equal(manifest.ok, true);
  });
});
