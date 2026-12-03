import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import knex from 'knex';
import { startTestServer, TEST_PASSWORD, sqliteOnly } from './harness.js';
import {
  makeTempDir,
  removeDir,
  buildPharmacyDatabase,
  setBackupLicence,
  queryFile,
  editFile,
  migrationFiles,
  migrationsFrom,
  MIGRATIONS_DIR,
} from './backupFixtures.js';
import { DOCUMENTS, YEAR, documentRow, insertIntoFile, ownerOf } from './documentFixtures.js';

const MIGRATION = '023_add_document_counters.js';
// buildPharmacyDatabase() stops before migration 023 when told to skip this
// many (later migrations are skipped too)
const BEFORE_MIGRATION = migrationsFrom(MIGRATION);
const UNIQUE_INDEXES = Object.values(DOCUMENTS).map(({ table, scope, column }) => `${table}_${scope}_${column}_unique`);

/**
 * Old data as earlier versions could leave it: duplicate numbers in every
 * table (a flood of SL-YYYY-10000 after 9999, pairs from double clicks),
 * plus numbers that don't follow the format. Returns the rows by table.
 */
function oldDocuments(owner) {
  const at = (day) => `${YEAR}-01-${String(day).padStart(2, '0')}T10:00:00.000Z`;
  const numbers = {
    sale: [
      `SL-${YEAR}-9999`,
      `SL-${YEAR}-10000`,
      `SL-${YEAR}-10000`,
      `SL-${YEAR}-10000`,
      `SL-${YEAR}-0005`,
      `SL-${YEAR}-0005`,
      'SL-1731234567890',
      'SL-1731234567890',
      `sl-${YEAR}-20000`,
      `SL-${YEAR}-0042-COPY`,
      `SL-${YEAR}-${'9'.repeat(23)}`,
      `SL-${YEAR - 1}-0500`,
    ],
    return: [`RET-${YEAR}-0003`, `RET-${YEAR}-0003`],
    cash_session: [`CS-${YEAR}-0001`, `CS-${YEAR}-0001`],
    prescription: [`RX-${YEAR}-0007`, `RX-${YEAR}-0007`],
    purchase_order: [`PO-${YEAR}-0005`, `PO-${YEAR}-0005`],
    goods_receipt: [`GRN-${YEAR}-0002`, `GRN-${YEAR}-0002`],
    supplier_invoice: [`SI-${YEAR}-0004`, `SI-${YEAR}-0004`],
    supplier_payment: [`PAY-${YEAR}-0001`, `PAY-${YEAR}-0001`],
  };
  const rows = {};
  for (const [type, list] of Object.entries(numbers)) {
    rows[DOCUMENTS[type].table] = list.map((number, i) => {
      const fields = { createdAt: at(i + 1) };
      // Two open tills for one user, as a double click could leave them
      if (type === 'cash_session') Object.assign(fields, { status: 'open', opened_at: at(i + 1) });
      return documentRow(type, owner, number, fields);
    });
  }
  return rows;
}

// What the counters must start at for oldDocuments()
const EXPECTED_COUNTERS = [
  ['cash_session', 'branch', YEAR, 1],
  ['goods_receipt', 'organization', YEAR, 2],
  ['prescription', 'organization', YEAR, 7],
  ['purchase_order', 'organization', YEAR, 5],
  ['return', 'branch', YEAR, 3],
  ['sale', 'branch', YEAR - 1, 500],
  ['sale', 'branch', YEAR, 10000],
  ['supplier_invoice', 'organization', YEAR, 4],
  ['supplier_payment', 'organization', YEAR, 1],
];

function expectedCounters(owner) {
  return EXPECTED_COUNTERS.map(([type, scope, year, last]) => ({
    document_type: type,
    scope_id: scope === 'branch' ? owner.branchId : owner.organizationId,
    year,
    last_number: last,
  }));
}

function countersIn(file) {
  return queryFile(
    file,
    'SELECT document_type, scope_id, year, last_number FROM document_counters ORDER BY document_type, year'
  );
}

function numbersIn(file, table, column) {
  return queryFile(file, `SELECT id, ${column} AS number FROM ${table} ORDER BY id`);
}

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

describe('Document counters migration', { skip: sqliteOnly('it updates SQLite databases of older versions') }, () => {
  let t;
  let root;
  let dataDir;
  let dbFile;
  let owner;
  let oldRows;
  let helpers;

  before(async () => {
    root = makeTempDir('adurofie-docnumbers-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    dbFile = path.join(dataDir, 'pharmacy.db');

    // The PC's database before the update (before migration 023) with old data
    await buildPharmacyDatabase(dbFile, { name: 'Before Update', skipLastMigrations: BEFORE_MIGRATION, password: TEST_PASSWORD });
    owner = ownerOf(dbFile);
    oldRows = oldDocuments(owner);
    for (const [table, rows] of Object.entries(oldRows)) insertIntoFile(dbFile, table, rows);

    t = await startTestServer({ dbFile, dataDir, seed: false, migrate: false });
    helpers = await import('../src/utils/helpers.js');
  });

  after(async () => {
    await t?.close();
    removeDir(root);
  });

  describe('updating a database with duplicate numbers at startup', () => {
    let token;

    before(async () => {
      const { initializeDatabase } = await import('../src/config/database.js');
      await initializeDatabase();
      // A plan with every feature (prescriptions, purchasing...): the server refuses features outside the plan
      await t.fullPlanFor(owner.organizationId);
      token = await t.tokenFor({ id: owner.userId });
    });

    it('runs, keeping every existing number (duplicates included)', async () => {
      assert.deepEqual([...(await t.db('knex_migrations').pluck('name'))].sort(), migrationFiles());
      for (const { table, column } of Object.values(DOCUMENTS)) {
        const expected = oldRows[table].map((row) => ({ id: row.id, number: row[column] }));
        expected.sort((a, b) => (a.id < b.id ? -1 : 1));
        assert.deepEqual(numbersIn(dbFile, table, column), expected, table);
      }
    });

    it('starts each counter at the highest well-formed number', () => {
      assert.deepEqual(countersIn(dbFile), expectedCounters(owner));
    });

    it('adds unique indexes that cover only documents created from now on', () => {
      const indexes = uniqueIndexesIn(dbFile);
      assert.deepEqual(indexes.map(({ name }) => name).sort(), [...UNIQUE_INDEXES].sort());
      for (const { name, sql } of indexes) {
        assert.match(sql, /WHERE created_at >= '\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z'$/, name);
      }
      // The two number columns that had no index for the lookups
      const lookups = queryFile(
        dbFile,
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (?, ?) ORDER BY name",
        'cash_sessions_session_number_index',
        'supplier_payments_payment_reference_index'
      );
      assert.equal(lookups.length, 2);
    });

    it('refuses a new duplicate in every table, but not in another branch or pharmacy', async () => {
      const createdAt = new Date().toISOString();
      const elsewhere = { ...owner, branchId: crypto.randomUUID(), organizationId: crypto.randomUUID() };
      for (const [type, { table }] of Object.entries(DOCUMENTS)) {
        const number = `${DOCUMENTS[type].prefix}-${YEAR}-7777`;
        await t.db(table).insert(documentRow(type, owner, number, { createdAt }));
        await assert.rejects(
          t.db(table).insert(documentRow(type, owner, number, { createdAt })),
          { code: 'SQLITE_CONSTRAINT_UNIQUE' },
          table
        );
        await t.db(table).insert(documentRow(type, elsewhere, number, { createdAt }));
        await t.db(table).where(DOCUMENTS[type].column, number).delete();
      }
    });

    it('lets the app carry on from the old numbers', async () => {
      const productId = queryFile(dbFile, 'SELECT id FROM products LIMIT 1')[0].id;
      const stamp = new Date().toISOString();
      await t.db('inventory').insert({
        id: crypto.randomUUID(),
        branch_id: owner.branchId,
        product_id: productId,
        batch_number: 'AFTER-UPDATE',
        expiry_date: '2099-12-31',
        quantity_in_stock: 10,
        cost_price: 5,
        selling_price: 10,
        is_active: 1,
        created_at: stamp,
        updated_at: stamp,
      });

      const sale = await t.request('POST', '/sales', {
        token,
        body: { payment_method: 'Cash', items: [{ product_id: productId, batch_number: 'AFTER-UPDATE', quantity: 1 }] },
      });
      assert.equal(sale.status, 201, JSON.stringify(sale.body));
      assert.equal(sale.body.data.sale_number, `SL-${YEAR}-10001`);

      const prescription = await t.request('POST', '/prescriptions', {
        token,
        body: { items: [{ product_id: productId, quantity: 1 }] },
      });
      assert.equal(prescription.body.data.prescription_number, `RX-${YEAR}-0008`);
    });

    it('leaves two open tills of one user alone; the newest is the current one', async () => {
      const [, newest] = oldRows.cash_sessions;
      const current = await t.request('GET', '/cash-sessions/current', { token });
      assert.equal(current.body.data.id, newest.id);
      assert.equal(await t.count('cash_sessions', { user_id: owner.userId, status: 'open' }), 2);
    });

    it('re-creates a missing index at the next start', async () => {
      await t.db.raw('DROP INDEX sales_branch_id_sale_number_unique');
      const { initializeDatabase } = await import('../src/config/database.js');

      await initializeDatabase();

      assert.deepEqual(uniqueIndexesIn(dbFile).map(({ name }) => name).sort(), [...UNIQUE_INDEXES].sort());
    });

    const statusFile = () => path.join(dataDir, 'backup-status.json');
    const NOTICE =
      'Adurofie couldn\'t switch on its extra check against repeated purchase order numbers. ' +
      'New numbers still come from a counter, so they don\'t repeat. ' +
      'It tries again at every start; if this message stays, contact Adurofie support.';

    /** The startup notices about a missing index in backup-status.json */
    function checkOffNotices() {
      const file = statusFile();
      const notices = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).notices : [];
      return (Array.isArray(notices) ? notices : []).filter((notice) => notice?.code === 'DOCUMENT_NUMBER_CHECK_OFF');
    }

    /**
     * Two orders saved while the PC's clock was years ahead: "newer" than any
     * start, so the purchase order index can't be built over them. Returns
     * the two rows.
     */
    async function blockPurchaseOrderIndex() {
      await t.db.raw('DROP INDEX purchase_orders_organization_id_po_number_unique');
      const future = '2099-01-01T00:00:00.000Z';
      const rows = [1, 2].map(() => documentRow('purchase_order', owner, `PO-${YEAR}-0099`, { createdAt: future }));
      await t.db('purchase_orders').insert(rows);
      return rows;
    }

    it('shows a notice in Settings > Backup & Restore while an index can\'t be added, until it is added', async () => {
      const { initializeDatabase } = await import('../src/config/database.js');
      assert.deepEqual(checkOffNotices(), []);
      const rows = await blockPurchaseOrderIndex();

      await initializeDatabase();
      const shown = checkOffNotices();
      assert.equal(shown.length, 1);
      assert.equal(shown[0].message, NOTICE);

      // Another start that still can't add it keeps that one notice
      await initializeDatabase();
      assert.deepEqual(checkOffNotices(), shown);

      await t.db('purchase_orders').where('id', rows[1].id).delete();
      await initializeDatabase();
      assert.deepEqual(checkOffNotices(), []);
      assert.deepEqual(uniqueIndexesIn(dbFile).map(({ name }) => name).sort(), [...UNIQUE_INDEXES].sort());
      await t.db('purchase_orders').where('id', rows[0].id).delete();
    });

    it('still starts, and shows the notice, when the backup status file is damaged', async () => {
      const { initializeDatabase } = await import('../src/config/database.js');
      const rows = await blockPurchaseOrderIndex();
      const before = fs.existsSync(statusFile()) ? JSON.parse(fs.readFileSync(statusFile(), 'utf8')) : {};
      fs.writeFileSync(statusFile(), JSON.stringify({ ...before, notices: 'not a list' }));

      await initializeDatabase();

      assert.deepEqual(checkOffNotices().map(({ message }) => message), [NOTICE]);
      await t.db('purchase_orders').where('id', rows[1].id).delete();
      await initializeDatabase();
      assert.deepEqual(checkOffNotices(), []);
      await t.db('purchase_orders').where('id', rows[0].id).delete();
    });
  });

  describe('restoring a backup made before the update', () => {
    it('updates it the same way, duplicates and all', async () => {
      await setBackupLicence(t.db, owner.organizationId, true, { deviceId: t.deviceId });
      const file = path.join(root, 'older-backup.db');
      await buildPharmacyDatabase(file, { name: 'Older Backup', skipLastMigrations: BEFORE_MIGRATION, password: TEST_PASSWORD, username: 'older' });
      const backupOwner = ownerOf(file);
      const backupRows = oldDocuments(backupOwner);
      for (const [table, rows] of Object.entries(backupRows)) insertIntoFile(file, table, rows);
      assert.equal(queryFile(file, 'SELECT count(*) AS n FROM knex_migrations')[0].n, migrationFiles().indexOf(MIGRATION));

      const token = await t.tokenFor({ id: owner.userId });
      const { status, body } = await t.request('POST', '/backups/restore', {
        token,
        body: { path: file, password: TEST_PASSWORD },
      });

      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(await t.db('organizations').pluck('name'), ['Older Backup']);
      assert.deepEqual([...(await t.db('knex_migrations').pluck('name'))].sort(), migrationFiles());
      assert.equal(await t.count('sales', { sale_number: `SL-${YEAR}-10000` }), 3);
      assert.deepEqual(countersIn(dbFile), expectedCounters(backupOwner));
      assert.deepEqual(uniqueIndexesIn(dbFile).map(({ name }) => name).sort(), [...UNIQUE_INDEXES].sort());
    });
  });

  describe('a database from version 1.0.0 (migrations up to 019)', () => {
    it('is brought up to date in one go', async () => {
      const file = path.join(root, 'version-1.0.0.db');
      const skipped = migrationFiles().length - migrationFiles().indexOf('019_add_user_is_deletable.js') - 1;
      await buildPharmacyDatabase(file, { name: 'Version 1.0.0', skipLastMigrations: skipped });
      const fileOwner = ownerOf(file);
      // 1.0.0 saved users without a branch, which migration 020 fixes
      editFile(file, (connection) => connection.prepare('UPDATE users SET branch_id = NULL').run());
      const rows = oldDocuments(fileOwner);
      for (const [table, list] of Object.entries(rows)) insertIntoFile(file, table, list);

      const other = openKnex(file);
      try {
        await other.migrate.latest();
      } finally {
        await other.destroy();
      }

      assert.deepEqual(queryFile(file, 'SELECT name FROM knex_migrations ORDER BY name').map(({ name }) => name), migrationFiles());
      assert.equal(queryFile(file, 'SELECT branch_id FROM users')[0].branch_id, fileOwner.branchId);
      assert.deepEqual(countersIn(file), expectedCounters(fileOwner));
      assert.equal(uniqueIndexesIn(file).length, 8);
      assert.equal(queryFile(file, 'SELECT count(*) AS n FROM sales WHERE sale_number = ?', `SL-${YEAR}-10000`)[0].n, 3);
    });
  });

  describe('an index that can\'t be built', () => {
    it('is logged and skipped, so the app still starts; it is added once the data allows it', async () => {
      const file = path.join(root, 'future-dated.db');
      await buildPharmacyDatabase(file, { name: 'Wrong Clock', skipLastMigrations: BEFORE_MIGRATION });
      const fileOwner = ownerOf(file);
      // Saved while the PC's clock was years ahead: "newer" than the update
      const future = '2099-01-01T00:00:00.000Z';
      insertIntoFile(file, 'purchase_orders', [
        documentRow('purchase_order', fileOwner, `PO-${YEAR}-0009`, { createdAt: future }),
        documentRow('purchase_order', fileOwner, `PO-${YEAR}-0009`, { createdAt: future }),
      ]);

      const other = openKnex(file);
      try {
        await other.migrate.latest();

        assert.deepEqual((await other('knex_migrations').pluck('name')).sort(), migrationFiles());
        const built = uniqueIndexesIn(file).map(({ name }) => name);
        assert.equal(built.length, 7);
        assert.ok(!built.includes('purchase_orders_organization_id_po_number_unique'));
        assert.equal(
          (await other('document_counters').where({ document_type: 'purchase_order' }).first()).last_number,
          9
        );

        // Every start tries again, and never fails the start
        assert.deepEqual(await helpers.ensureDocumentNumberIndexes(other), { created: [], missing: ['purchase_order'] });
        const [duplicate] = await other('purchase_orders').where('po_number', `PO-${YEAR}-0009`).pluck('id');
        await other('purchase_orders').where('id', duplicate).delete();
        assert.deepEqual(await helpers.ensureDocumentNumberIndexes(other), {
          created: ['purchase_orders_organization_id_po_number_unique'],
          missing: [],
        });
        assert.match(
          helpers.documentNumberIndexNotice(['sale', 'return', 'purchase_order']),
          /^Adurofie couldn't switch on its extra check against repeated sale, return and purchase order numbers\. /
        );
        assert.equal(helpers.documentNumberIndexNotice([]), null);
        assert.equal(uniqueIndexesIn(file).length, 8);
      } finally {
        await other.destroy();
      }
    });
  });

  describe('rolling back', () => {
    it('removes the counters and indexes, and the migration can run again', async () => {
      const file = path.join(root, 'round-trip.db');
      await buildPharmacyDatabase(file, { name: 'Round Trip' });
      const fileOwner = ownerOf(file);
      insertIntoFile(file, 'sales', [documentRow('sale', fileOwner, `SL-${YEAR}-0003`)]);

      const other = openKnex(file);
      try {
        // Undo the migrations from 023 on, the latest first
        while ((await other('knex_migrations').pluck('name')).includes(MIGRATION)) {
          await other.migrate.down();
        }
        assert.equal(await other.schema.hasTable('document_counters'), false);
        assert.equal(uniqueIndexesIn(file).length, 0);
        assert.ok(!(await other('knex_migrations').pluck('name')).includes(MIGRATION));

        await other.migrate.latest();
        assert.equal(uniqueIndexesIn(file).length, 8);
        assert.equal((await other('document_counters').where({ document_type: 'sale' }).first()).last_number, 3);
      } finally {
        await other.destroy();
      }
    });
  });
});
