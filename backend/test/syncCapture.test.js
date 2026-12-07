/**
 * Sync's record of every change (cloud phase 3 step 1; roadmap section 8):
 * the tables and which way each syncs (src/sync/syncTables.js), and the
 * triggers that add a row to sync_outbox in the same transaction as each
 * change (src/sync/changeCapture.js, migration 050). Runs on both databases.
 * The harness turns recording on, so every other test's writes go through
 * the triggers as well.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, TEST_PASSWORD } from './harness.js';
import { testsRunOnPostgres } from './postgresTestDatabase.js';

describe('Sync: recording changes', () => {
  let t;
  let capture;
  let tables;
  let helpers;

  before(async () => {
    t = await startTestServer();
    await t.useFullPlan();
    capture = await import('../src/sync/changeCapture.js');
    tables = await import('../src/sync/syncTables.js');
    helpers = await import('../src/utils/helpers.js');
  });

  after(async () => {
    await t?.close();
  });

  const lastSeq = async () => Number((await t.db('sync_outbox').max('seq as seq').first())?.seq) || 0;
  // The changes recorded since seq, as "table op key"
  const recordedSince = async (seq) =>
    (await t.db('sync_outbox').where('seq', '>', seq).orderBy('seq')).map((row) => `${row.table_name} ${row.op} ${row.row_key}`);
  const key = (...values) => JSON.stringify(values);
  const tag = () => Math.random().toString(36).slice(2, 8);

  function customer(fields = {}) {
    const stamp = helpers.now();
    return { id: helpers.generateId(), organization_id: t.organization.id, full_name: `Customer ${tag()}`, created_at: stamp, updated_at: stamp, ...fields };
  }

  async function schemaTables() {
    const rows = testsRunOnPostgres()
      ? await t.db.raw("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'")
      : await t.db.raw("SELECT name FROM sqlite_master WHERE type = 'table'");
    return rows.map((row) => row.name).filter((name) => !name.startsWith('knex_') && !name.startsWith('sqlite_')).sort();
  }

  it('says which way every table of the schema syncs, and lists no other', async () => {
    assert.deepEqual(Object.keys(tables.SYNC_TABLES).sort(), await schemaTables());
    for (const [table, rule] of Object.entries(tables.SYNC_TABLES)) {
      assert.ok(Object.values(tables.SYNC_WRITERS).includes(rule.writer), table);
      // A branch's records say how their branch is found
      if (rule.writer === tables.SYNC_WRITERS.BRANCH) {
        assert.ok(rule.branchOf?.column, table);
        if (rule.branchOf.parent) assert.equal(tables.SYNC_TABLES[rule.branchOf.parent].branchOf.column, 'branch_id', table);
      }
    }
  });

  it("keeps the licence check's settings on each PC", async () => {
    const licenceCheck = await import('../src/services/licenceCheck.js');
    const freePlan = await import('../src/services/freePlan.js');
    for (const settingKey of [
      licenceCheck.FEATURE_CONFIG_KEY,
      licenceCheck.PLAN_RECORD_KEY,
      licenceCheck.NOTICE_KEY,
      licenceCheck.ENFORCEMENT_SINCE_KEY,
      licenceCheck.SERVER_TIME_KEY,
      freePlan.FREE_PLAN_KEY,
    ]) {
      assert.ok(tables.LOCAL_SETTING_KEYS.includes(settingKey), settingKey);
    }
  });

  it('has a trigger on every synced table, none on the local ones', async () => {
    const triggers = await capture.captureTriggers(t.db);
    const covered = new Set(triggers.map((trigger) => trigger.table));
    assert.deepEqual([...covered].sort(), tables.syncedTables().sort());
  });

  it('records nothing while recording is off (a PC that has not joined the cloud)', async () => {
    await capture.setCapture(t.db, false);
    try {
      const seq = await lastSeq();
      const created = await t.request('POST', '/products', { body: { name: `Off ${tag()}` } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      await t.db('customers').insert(customer());
      assert.deepEqual(await recordedSince(seq), []);
    } finally {
      await capture.setCapture(t.db, true);
    }
  });

  it('records a product made through the app, with its packs', async () => {
    const seq = await lastSeq();
    const created = await t.request('POST', '/products', {
      body: { name: `Tabs ${tag()}`, unit_of_measure: 'Tablet', packs: [{ name: 'Strip', size: 10 }] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const product = created.body.data;
    const pack = await t.db('product_packs').where('product_id', product.id).first();
    const recorded = await recordedSince(seq);
    assert.ok(recorded.includes(`products upsert ${key(product.id)}`), recorded.join('\n'));
    assert.ok(recorded.includes(`product_packs upsert ${key(pack.id)}`), recorded.join('\n'));
    // Each change in order, never a seq used twice
    const seqs = await t.db('sync_outbox').where('seq', '>', seq).orderBy('seq').pluck('seq');
    assert.equal(new Set(seqs).size, seqs.length);
  });

  it('records a sale: the sale, its line and payment, the batch and the stock movement', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 4 });
    const seq = await lastSeq();
    const sold = await t.request('POST', '/sales', {
      as: 'cashier',
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }] },
    });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    const sale = sold.body.data;
    const line = await t.db('sale_items').where('sale_id', sale.id).first();
    const payment = await t.db('sale_payments').where('sale_id', sale.id).first();
    const movement = await t.db('stock_movements').where({ reference_id: sale.id }).first();
    const recorded = await recordedSince(seq);
    for (const expected of [
      `sales upsert ${key(sale.id)}`,
      `sale_items upsert ${key(line.id)}`,
      `sale_payments upsert ${key(payment.id)}`,
      `inventory upsert ${key(batch.id)}`,
      `stock_movements upsert ${key(movement.id)}`,
    ]) {
      assert.ok(recorded.includes(expected), `${expected}\n${recorded.join('\n')}`);
    }
  });

  it('records a delete, and a change of key as the old key gone', async () => {
    const row = customer();
    await t.db('customers').insert(row);
    const seq = await lastSeq();
    const newId = helpers.generateId();
    await t.db('customers').where('id', row.id).update({ id: newId });
    await t.db('customers').where('id', newId).delete();
    assert.deepEqual(await recordedSince(seq), [
      `customers delete ${key(row.id)}`,
      `customers upsert ${key(newId)}`,
      `customers delete ${key(newId)}`,
    ]);
  });

  it("records a two-column key as both, as rowKey() writes it", async () => {
    const product = await t.createProduct();
    const pack = { id: helpers.generateId(), product_id: product.id, name: 'Strip', size: 10, created_at: helpers.now(), updated_at: helpers.now() };
    await t.db('product_packs').insert(pack);
    const seq = await lastSeq();
    const price = { pack_id: pack.id, branch_id: t.branch.id, selling_price: 500, created_at: helpers.now(), updated_at: helpers.now() };
    await t.db('branch_pack_prices').insert(price);
    const [change] = await t.db('sync_outbox').where('seq', '>', seq);
    assert.equal(change.row_key, key(pack.id, t.branch.id));
    assert.equal(change.row_key, capture.rowKey('branch_pack_prices', price));
    assert.ok(change.changed_at.endsWith('Z') && Number.isFinite(Date.parse(change.changed_at)), change.changed_at);
    assert.equal(change.origin, null);
  });

  it("doesn't record the local tables, or a PC's own sign-in counters", async () => {
    const seq = await lastSeq();
    // A sign-in: a session, the user's last sign-in; a wrong password: the user's counters
    const signedIn = await t.request('POST', '/auth/login', { body: { username: 'pharmacist', password: TEST_PASSWORD } });
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    const wrong = await t.request('POST', '/auth/login', { body: { username: 'pharmacist', password: 'not-the-password' } });
    assert.equal(wrong.status, 401);
    // A till's held sale
    const product = await t.createProduct();
    const held = await t.request('POST', '/held-carts', { as: 'cashier', body: { items: [{ product_id: product.id, quantity: 1, unit_price: 2 }] } });
    assert.equal(held.status, 201, JSON.stringify(held.body));
    const recorded = await recordedSince(seq);
    assert.deepEqual(
      recorded.filter((line) => !line.startsWith('products ') && !line.startsWith('audit_logs ')),
      [],
      'only the test product and the audit log'
    );
    assert.equal(recorded.filter((line) => line.startsWith('products ')).length, 1);
  });

  it("records a change to a staff account (but not its sign-in counters' columns)", async () => {
    const seq = await lastSeq();
    await t.db('users').where('id', t.users.cashier.id).update({ full_name: 'Renamed cashier', updated_at: helpers.now() });
    await t.db('users').where('id', t.users.cashier.id).update({ failed_sign_ins: 2, locked_until: null, last_login_at: helpers.now() });
    assert.deepEqual(await recordedSince(seq), [`users upsert ${key(t.users.cashier.id)}`]);
  });

  it('records nothing of changes that came from elsewhere, then records again', async () => {
    const seq = await lastSeq();
    const fromCloud = customer();
    await capture.withoutCapture(t.db, (trx) => trx('customers').insert(fromCloud));
    assert.deepEqual(await recordedSince(seq), []);
    assert.equal((await capture.captureState(t.db)).applying, false);
    const here = customer();
    await t.db('customers').insert(here);
    assert.deepEqual(await recordedSince(seq), [`customers upsert ${key(here.id)}`]);
  });

  const triggersPerTable = () => (testsRunOnPostgres() ? 1 : 3);

  it("runs the migrations without the triggers, and makes them again after", async () => {
    await capture.pauseCapture(t.db);
    assert.deepEqual(await capture.captureTriggers(t.db), []);
    const seq = await lastSeq();
    await t.db('customers').insert(customer());
    assert.deepEqual(await recordedSince(seq), []);

    const { triggers } = await capture.ensureChangeCapture(t.db);
    assert.equal(triggers, triggersPerTable() * tables.syncedTables().length);
    assert.deepEqual(await capture.captureState(t.db), { capture: true, applying: false });
    const after = customer();
    await t.db('customers').insert(after);
    assert.deepEqual(await recordedSince(seq), [`customers upsert ${key(after.id)}`]);

    // A migration that rebuilds a table drops its triggers: made again at the next start
    const [one] = (await capture.captureTriggers(t.db)).filter((trigger) => trigger.table === 'customers');
    await t.db.raw(testsRunOnPostgres() ? `DROP TRIGGER "${one.name}" ON customers` : `DROP TRIGGER "${one.name}"`);
    assert.equal((await capture.ensureChangeCapture(t.db)).triggers, triggersPerTable() * tables.syncedTables().length);
  });

  it('records a column a later migration adds, and lets a later migration drop it', async () => {
    await capture.pauseCapture(t.db);
    await t.db.schema.alterTable('suppliers', (table) => table.text('sync_test_column'));
    await capture.ensureChangeCapture(t.db);
    const supplier = await t.createSupplier({ name: `Supplier ${tag()}` });
    const seq = await lastSeq();
    await t.db('suppliers').where('id', supplier.id).update({ sync_test_column: 'x' });
    assert.deepEqual(await recordedSince(seq), [`suppliers upsert ${key(supplier.id)}`]);

    await capture.pauseCapture(t.db);
    await t.db.schema.alterTable('suppliers', (table) => table.dropColumn('sync_test_column'));
    await capture.ensureChangeCapture(t.db);
    await t.db('suppliers').where('id', supplier.id).update({ name: 'Renamed supplier' });
    assert.deepEqual(await recordedSince(seq), [`suppliers upsert ${key(supplier.id)}`, `suppliers upsert ${key(supplier.id)}`]);
  });

  it("can't drop a column a trigger lists on PostgreSQL, which is why the migrations run without them", { skip: testsRunOnPostgres() ? false : 'PostgreSQL only' }, async () => {
    await t.db.schema.alterTable('customers', (table) => table.text('sync_test_column'));
    await capture.ensureChangeCapture(t.db);
    await assert.rejects(t.db.schema.alterTable('customers', (table) => table.dropColumn('sync_test_column')), /depend/);
    await capture.pauseCapture(t.db);
    await t.db.schema.alterTable('customers', (table) => table.dropColumn('sync_test_column'));
    await capture.ensureChangeCapture(t.db);
  });

  it('on PostgreSQL, records which PC the changes came from', { skip: testsRunOnPostgres() ? false : 'the cloud runs on PostgreSQL' }, async () => {
    const seq = await lastSeq();
    const fromPc = customer();
    await capture.withOrigin(t.db, 'device-of-a-branch', (trx) => trx('customers').insert(fromPc));
    const made = customer();
    await t.db('customers').insert(made);
    const rows = await t.db('sync_outbox').where('seq', '>', seq).orderBy('seq');
    assert.deepEqual(rows.map((row) => [row.row_key, row.origin]), [
      [key(fromPc.id), 'device-of-a-branch'],
      [key(made.id), null],
    ]);
  });
});
