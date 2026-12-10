// The cloud taking a PC's changes (cloud phase 3 step 3; services/syncPush.js).
// The test pharmacy's database stands for the pharmacy's database on the
// cloud; the batches are what a joined PC sends (services/cloudSync.js).
// PostgreSQL only: the cloud runs on it (withOrigin).
import { startTestServer } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { postgresOnly } from './postgresTestDatabase.js';
import { licenceToken, FULL_PLAN } from './licenceSigning.js';
import { receivePush } from '../src/services/syncPush.js';
import { lastMigrationName } from '../src/sync/schemaVersion.js';
import { rowKey, withoutCapture } from '../src/sync/changeCapture.js';
import { generateId, now } from '../src/utils/helpers.js';

const MINUTE = 60 * 1000;
// The key the harness's full plan is stored with (harness.js useFullPlan)
const LICENCE_KEY = 'TEST-FULL-PLAN-0000-0001';

describe("The cloud taking a PC's changes", { skip: postgresOnly('the cloud runs on PostgreSQL') }, () => {
  let t;
  let device;
  let otherBranch;
  let seq = 0;

  before(async () => {
    t = await startTestServer();
    device = { device_id: 'pc-push-test-0001', branch_ids: JSON.stringify([t.branch.id]) };
    otherBranch = { ...t.branch, id: generateId(), name: 'Other Branch', code: 'OTH', is_main: 0 };
    await t.db('branches').insert(otherBranch);
  });

  after(async () => {
    await t?.close();
  });

  // A batch as a PC sends it: its changes follow the last batch's
  function batch(changes, { sentAt = new Date().toISOString(), schema = lastMigrationName(), licence = null } = {}) {
    const fromSeq = seq + 1;
    seq += Math.max(1, changes.length);
    return { fromSeq, toSeq: seq, sentAt, schema, licence, changes };
  }
  const fromPc = (row) => {
    const { rowid: _rowid, ...rest } = row;
    return rest;
  };
  const upsert = (table, row, changedAt = new Date().toISOString()) => ({ table, key: [row.id], op: 'upsert', changedAt, row: fromPc(row) });
  const remove = (table, id, changedAt = new Date().toISOString()) => ({ table, key: [id], op: 'delete', changedAt });
  const push = (body, options = {}) =>
    receivePush(t.db, { pharmacyCode: 'push-test', organizationId: t.organization.id, device: options.device || device, body, at: options.at, stillLinked: async () => true });

  const customerRow = (fields = {}) => ({
    id: generateId(),
    organization_id: t.organization.id,
    full_name: 'Ama Owusu',
    phone: '0244000001',
    loyalty_points: 0,
    total_purchases: 0,
    is_active: 1,
    created_at: now(),
    updated_at: now(),
    ...fields,
  });

  // A sale's rows as the PC made them: sold here, then removed without a
  // record, so the cloud has none of it
  async function saleFromPc() {
    // Made here, as on the PC: the cloud's guard refuses a sale of a branch
    // with a PC made on the cloud itself (each push names its branches again)
    await t.db('sync_devices').update({ branch_ids: '[]' });
    const product = await t.createProduct();
    const stock = await t.createBatch(product, { quantity: 20, selling_price: 10 });
    const answer = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: stock.batch_number, quantity: 2 }] },
    });
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    const id = answer.body.data.id;
    const rows = {
      sale: await t.db('sales').where('id', id).first(),
      items: await t.db('sale_items').where('sale_id', id),
      payments: await t.db('sale_payments').where('sale_id', id),
    };
    await withoutCapture(t.db, async (trx) => {
      await trx('sale_payments').where('sale_id', id).del();
      await trx('sale_items').where('sale_id', id).del();
      await trx('sales').where('id', id).del();
    });
    return rows;
  }

  const saleChanges = (rows) => [
    upsert('sales', rows.sale),
    ...rows.items.map((item) => upsert('sale_items', item)),
    ...rows.payments.map((payment) => upsert('sale_payments', payment)),
  ];

  it("takes a PC's rows and deletes, recorded as its changes when it made them; a batch sent twice is taken once", async () => {
    const rows = await saleFromPc();
    const customer = customerRow();
    // The PC's clock is an hour behind; the customer was added 5 minutes before sending
    const at = new Date();
    const sentAt = new Date(at.getTime() - 60 * MINUTE);
    const changedAt = new Date(sentAt.getTime() - 5 * MINUTE).toISOString();
    const body = batch([upsert('customers', customer, changedAt), ...saleChanges(rows)], { sentAt: sentAt.toISOString() });

    const answer = await push(body, { at });
    assert.equal(answer.refusedCount, 0, JSON.stringify(answer.refused));
    assert.equal(answer.applied, body.changes.length);
    assert.equal(answer.acked, body.toSeq);
    assert.equal(answer.duplicate, false);
    assert.equal(answer.serverTime, at.toISOString());

    assert.equal((await t.db('customers').where('id', customer.id).first()).full_name, 'Ama Owusu');
    assert.equal((await t.db('sales').where('id', rows.sale.id).first()).receipt_number, rows.sale.receipt_number);
    assert.equal(await t.count('sale_items', { sale_id: rows.sale.id }), rows.items.length);
    assert.equal(await t.count('sale_payments', { sale_id: rows.sale.id }), rows.payments.length);

    // In the cloud's outbox as this PC's, at the time it was made (its clock corrected)
    const recorded = await t.db('sync_outbox').where({ table_name: 'customers', row_key: rowKey('customers', customer) });
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].origin, device.device_id);
    assert.equal(recorded[0].changed_at, new Date(at.getTime() - 5 * MINUTE).toISOString());
    const state = await t.db('sync_devices').where('device_id', device.device_id).first();
    assert.equal(Number(state.last_seq), body.toSeq);
    assert.ok(state.last_push_at);

    // The same batch again (the PC never heard the answer): taken once
    const outboxBefore = await t.count('sync_outbox');
    const again = await push(body);
    assert.equal(again.duplicate, true);
    assert.equal(again.acked, body.toSeq);
    assert.equal(again.applied, 0);
    assert.equal(await t.count('sync_outbox'), outboxBefore);

    // Changed, and a payment removed
    const changed = await push(batch([upsert('customers', { ...customer, phone: '0244999888', updated_at: now() }), remove('sale_payments', rows.payments[0].id)]));
    assert.equal(changed.applied, 2, JSON.stringify(changed));
    assert.equal((await t.db('customers').where('id', customer.id).first()).phone, '0244999888');
    assert.equal(await t.db('sale_payments').where('id', rows.payments[0].id).first(), undefined);

    // Removing what the cloud doesn't have is nothing to do
    const gone = await push(batch([remove('customers', generateId())]));
    assert.equal(gone.applied, 1);
    assert.equal(gone.refusedCount, 0);
  });

  it('skips and records each change it refuses, and takes the rest', async () => {
    const refusalsBefore = await t.count('sync_refusals');
    const totalBefore = Number((await t.db('sync_devices').where('device_id', device.device_id).first())?.refused_count) || 0;

    // Another branch's sale (and its lines, whose sale is in the batch)
    const elsewhere = await saleFromPc();
    const otherSale = { ...elsewhere.sale, branch_id: otherBranch.id };
    // A cloud sale of the other branch: this PC can neither take it over nor remove it
    const cloudRows = await saleFromPc();
    const cloudSale = { ...cloudRows.sale, branch_id: otherBranch.id };
    await withoutCapture(t.db, (trx) => trx('sales').insert(fromPc(cloudSale)));

    const good = customerRow({ full_name: 'Kofi Mensah' });
    const changes = [
      upsert('sales', otherSale),
      upsert('sale_items', elsewhere.items[0]),
      upsert('sales', { ...cloudSale, branch_id: t.branch.id }),
      remove('sales', cloudSale.id),
      upsert('sale_items', { ...elsewhere.items[0], id: generateId(), sale_id: generateId() }),
      { table: 'no_such_table', key: ['x'], op: 'upsert', changedAt: now(), row: { id: 'x' } },
      { table: 'sessions', key: ['x'], op: 'delete', changedAt: now() },
      upsert('customers', customerRow({ total_purchases: 'lots' })),
      upsert('customers', customerRow({ favourite_colour: 'blue' })),
      upsert('customers', customerRow({ organization_id: generateId() })),
      upsert('customers', customerRow({ full_name: null })),
      { table: 'customers', key: [generateId()], op: 'upsert', changedAt: now(), row: customerRow() },
      upsert('customers', good),
    ];
    const answer = await push(batch(changes));

    assert.equal(answer.applied, 1, JSON.stringify(answer));
    assert.equal(answer.refusedCount, changes.length - 1);
    assert.deepEqual(
      answer.refused.map((refused) => refused.reason),
      [
        'OTHER_BRANCH',
        'OTHER_BRANCH',
        'OTHER_BRANCH',
        'OTHER_BRANCH',
        'PARENT_NOT_FOUND',
        'UNKNOWN_TABLE',
        'LOCAL_TABLE',
        'BAD_VALUE',
        'BAD_VALUE',
        'BAD_VALUE',
        'NOT_SAVED',
        'BAD_CHANGE',
      ]
    );
    assert.equal(answer.refusedTotal, totalBefore + changes.length - 1);

    // The good one went in; none of the refused did
    assert.ok(await t.db('customers').where('id', good.id).first());
    assert.equal(await t.db('sales').where('id', otherSale.id).first(), undefined);
    assert.equal((await t.db('sales').where('id', cloudSale.id).first()).branch_id, otherBranch.id);

    // Each refusal kept for Adurofie support, with the row as sent
    assert.equal(await t.count('sync_refusals'), refusalsBefore + changes.length - 1);
    const kept = await t.db('sync_refusals').where({ device_id: device.device_id, table_name: 'sales', op: 'upsert' }).orderBy('received_at');
    assert.ok(kept.length >= 2);
    assert.equal(JSON.parse(kept[0].row_data).id, otherSale.id);
  });

  it('keeps the later change to a shared record, by when it was made', async () => {
    const customer = await t.createCustomer({ full_name: 'Esi Boateng', phone: '0244000010' });
    const changedOnCloudAt = (await t.db('sync_outbox').where({ table_name: 'customers', row_key: rowKey('customers', customer) }).first()).changed_at;

    // Made on the PC before the cloud's change: skipped
    const earlier = new Date(Date.parse(changedOnCloudAt) - 10 * MINUTE).toISOString();
    const older = await push(batch([upsert('customers', { ...customer, phone: '0200000001' }, earlier)]));
    assert.equal(older.older, 1);
    assert.equal(older.applied, 0);
    assert.equal(older.refusedCount, 0);
    assert.equal((await t.db('customers').where('id', customer.id).first()).phone, '0244000010');

    // Made after it: taken
    const later = new Date(Date.parse(changedOnCloudAt) + MINUTE).toISOString();
    const newer = await push(batch([upsert('customers', { ...customer, phone: '0200000002' }, later)]), { at: new Date(Date.now() + 2 * MINUTE) });
    assert.equal(newer.applied, 1, JSON.stringify(newer));
    assert.equal((await t.db('customers').where('id', customer.id).first()).phone, '0200000002');

    // This PC's own earlier change doesn't count against its next one
    const between = new Date(Date.parse(changedOnCloudAt) + 30 * 1000).toISOString();
    const own = await push(batch([upsert('customers', { ...customer, phone: '0200000003' }, between)]), { at: new Date(Date.now() + 2 * MINUTE) });
    assert.equal(own.applied, 1, JSON.stringify(own));
  });

  it("leaves the settings each PC keeps for itself, and takes the pharmacy's", async () => {
    const before = await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: 'feature_config' }).first();
    const settingRow = (key, value) => ({
      id: generateId(),
      organization_id: t.organization.id,
      setting_key: key,
      setting_value: value,
      created_at: now(),
      updated_at: now(),
    });
    const answer = await push(
      batch([
        upsert('system_settings', settingRow('feature_config', JSON.stringify({ everything: true }))),
        remove('system_settings', before.id),
        upsert('system_settings', settingRow('sync_test_setting', 'from the PC')),
      ])
    );
    assert.equal(answer.ignored, 2, JSON.stringify(answer));
    assert.equal(answer.applied, 1);
    assert.equal((await t.db('system_settings').where('id', before.id).first()).setting_value, before.setting_value);
    assert.equal(await t.count('system_settings', { setting_key: 'feature_config' }), 1);
    assert.equal((await t.db('system_settings').where({ setting_key: 'sync_test_setting' }).first()).setting_value, 'from the PC');
  });

  it("works out a supplier's balance again from the invoices and payments a PC sent", async () => {
    const supplier = await t.createSupplier({ name: 'Ernest Chemists' });
    const invoice = {
      id: generateId(),
      organization_id: t.organization.id,
      branch_id: t.branch.id,
      invoice_number: `SI-PUSH-${Math.random().toString(36).slice(2, 8)}`,
      supplier_id: supplier.id,
      invoice_date: '2026-12-01',
      subtotal: 50000,
      total_amount: 50000,
      amount_paid: 20000,
      balance_due: 30000,
      status: 'partial',
      created_by: t.users.admin.id,
      created_at: now(),
      updated_at: now(),
    };
    const payment = {
      id: generateId(),
      organization_id: t.organization.id,
      branch_id: t.branch.id,
      supplier_id: supplier.id,
      invoice_id: invoice.id,
      payment_reference: `PAY-PUSH-${Math.random().toString(36).slice(2, 8)}`,
      amount: 20000,
      payment_method: 'cash',
      payment_date: '2026-12-02',
      created_by: t.users.admin.id,
      created_at: now(),
    };
    const answer = await push(batch([upsert('supplier_invoices', invoice), upsert('supplier_payments', payment)]));
    assert.equal(answer.applied, 2, JSON.stringify(answer));

    const account = await t.db('supplier_accounts').where('supplier_id', supplier.id).first();
    assert.equal(Number(account.total_invoiced), 50000);
    assert.equal(Number(account.total_paid), 20000);
    assert.equal(Number(account.balance_due), 30000);
    assert.equal(account.last_invoice_date, '2026-12-01');
    assert.equal(account.last_payment_date, '2026-12-02');
  });

  it("renews the cloud's licence from the PC's newer one, and keeps it otherwise", async () => {
    const issued = new Date(Date.now() + 1000);
    const token = licenceToken({ licenseKey: LICENCE_KEY, deviceId: 'pc-push-test-0001', plan: 'enterprise', tier: 'ENTERPRISE', iat: issued });
    const renewed = await push(batch([], { licence: { token } }));
    assert.equal(renewed.licence.outcome, 'renewed');
    const licence = await t.db('licenses').where({ organization_id: t.organization.id, status: 'active' }).first();
    assert.equal(licence.licence_token, token);
    assert.equal(licence.plan_code, 'enterprise');

    assert.equal((await push(batch([], { licence: { token } }))).licence.outcome, 'kept');
    const older = licenceToken({ licenseKey: LICENCE_KEY, deviceId: 'pc-push-test-0001', iat: new Date(Date.now() - 60 * MINUTE) });
    assert.equal((await push(batch([], { licence: { token: older } }))).licence.outcome, 'kept');
    const otherKey = licenceToken({ licenseKey: 'SOME-OTHER-KEY0-0001', deviceId: 'pc-push-test-0001', iat: new Date(Date.now() + 2000) });
    assert.equal((await push(batch([], { licence: { token: otherKey } }))).licence.outcome, 'other_licence');
    assert.equal((await push(batch([]))).licence.outcome, 'none');
    assert.equal((await t.db('licenses').where('id', licence.id).first()).licence_token, token);
  });

  it("refuses a batch while the plan lacks Cloud Sync, or from a newer version than the cloud's", async () => {
    const future = await push(batch([upsert('customers', customerRow())], { schema: '999_from_a_newer_version.js' })).catch((error) => error);
    assert.equal(future.status, 409);
    assert.equal(future.code, 'CLOUD_NEEDS_UPDATE');

    const { cloudSync: _cloudSync, ...withoutCloud } = FULL_PLAN;
    const downgraded = licenceToken({ licenseKey: LICENCE_KEY, deviceId: 'pc-push-test-0001', features: withoutCloud, iat: new Date(Date.now() + 5000) });
    const customer = customerRow({ full_name: 'Not taken' });
    const refused = await push(batch([upsert('customers', customer)], { licence: { token: downgraded } })).catch((error) => error);
    assert.equal(refused.status, 403);
    assert.equal(refused.code, 'CLOUD_NOT_IN_PLAN');
    assert.equal(await t.db('customers').where('id', customer.id).first(), undefined);

    // The licence it sent was still taken: a newer one with Cloud Sync opens it again
    const upgraded = licenceToken({ licenseKey: LICENCE_KEY, deviceId: 'pc-push-test-0001', iat: new Date(Date.now() + 6000) });
    const taken = await push(batch([upsert('customers', customer)], { licence: { token: upgraded } }));
    assert.equal(taken.licence.outcome, 'renewed');
    assert.equal(taken.applied, 1);
  });

  it("refuses a batch that isn't one", async () => {
    for (const body of [null, { ...batch([]), fromSeq: -1 }, { ...batch([]), sentAt: 'yesterday' }, { ...batch([]), changes: 'all' }, { ...batch([]), schema: '' }]) {
      const error = await push(body).catch((caught) => caught);
      assert.equal(error.status, 400, JSON.stringify(body));
      assert.equal(error.code, 'VALIDATION_ERROR');
    }
  });
});
