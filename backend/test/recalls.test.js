/**
 * Batches on hold and recalls (1.5.0, migration 042, services/batchHolds.js,
 * routes/recalls.js). Owner's decision: a recall holds the batch in every
 * branch and lists who bought it.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './harness.js';

describe('Holds and recalls', () => {
  let t;
  let otherBranch;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist'] });
    otherBranch = { id: crypto.randomUUID(), organization_id: t.organization.id, name: 'Second', is_main: 0, created_at: new Date().toISOString() };
    await t.db('branches').insert(otherBranch);
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });
  const sellOne = (batch, extra = {}) =>
    as('admin', 'POST', '/sales', { items: [{ product_id: batch.product_id, batch_number: batch.batch_number, quantity: 1 }], payment_method: 'Cash', ...extra });

  it('holds a batch so the till can\'t sell it, and releases it', async () => {
    const product = await t.createProduct({ name: 'Held syrup' });
    const batch = await t.createBatch(product, { quantity: 8 });

    assert.equal((await as('cashier', 'POST', `/inventory/${batch.id}/hold`, { reason: 'x' })).status, 403);
    assert.equal((await as('pharmacist', 'POST', `/inventory/${batch.id}/hold`, {})).status, 400);
    const held = await as('pharmacist', 'POST', `/inventory/${batch.id}/hold`, { reason: 'Damaged seal' });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    assert.equal(held.body.data.hold_status, 'quarantined');
    assert.equal((await as('pharmacist', 'POST', `/inventory/${batch.id}/hold`, { reason: 'again' })).status, 409);

    const till = await as('cashier', 'GET', `/sales/pos-products?ids=${product.id}`);
    assert.deepEqual(till.body.data, [], 'not offered at the till');
    const refused = await sellOne(batch);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, 'BATCH_ON_HOLD');
    const listed = await as('admin', 'GET', '/inventory?status=held');
    assert.ok(listed.body.data.some((row) => row.id === batch.id));
    const value = await as('admin', 'GET', '/reports/inventory-value');
    assert.ok(value.body.data.heldUnits >= 8);

    const released = await as('pharmacist', 'POST', `/inventory/${batch.id}/release`, { notes: 'Seal checked' });
    assert.equal(released.status, 200);
    assert.equal(released.body.data.hold_status, null);
    assert.equal((await sellOne(batch)).status, 201);
    assert.equal((await as('pharmacist', 'POST', `/inventory/${batch.id}/release`, {})).body.error.code, 'NOT_ON_HOLD');
    assert.equal(await t.count('audit_logs', { entity_id: batch.id, action: 'hold' }), 1);
  });

  it('recalls a batch: holds it in every branch and lists who bought it', async () => {
    const product = await t.createProduct({ name: 'Recalled tablets' });
    const here = await t.createBatch(product, { quantity: 10, batch_number: 'RC-LOT-1' });
    const there = { id: crypto.randomUUID(), branch_id: otherBranch.id, product_id: product.id, batch_number: 'RC-LOT-1', expiry_date: '2099-12-31', quantity_in_stock: 4, cost_price: t.stored(2), selling_price: t.stored(5), is_active: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    await t.db('inventory').insert(there);
    const unrelated = await t.createBatch(product, { quantity: 3, batch_number: 'OTHER-LOT' });
    const customer = await t.createCustomer({ full_name: 'Ama Owusu', phone: '0244000111' });
    assert.equal((await sellOne(here, { customer_id: customer.id })).status, 201);
    assert.equal((await sellOne(here)).status, 201);

    assert.equal((await as('cashier', 'POST', '/recalls', { product_id: product.id, batch_number: 'RC-LOT-1', reason: 'x' })).status, 403);
    const created = await as('pharmacist', 'POST', '/recalls', {
      product_id: product.id,
      batch_number: 'RC-LOT-1',
      reason: 'Contamination found',
      source: 'fda',
      reference: 'FDA/RA/2026/017',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.match(created.body.data.recall_number, /^RC-\d{4}-\d{4}$/);
    const id = created.body.data.id;
    assert.equal((await t.db('inventory').where({ id: here.id }).first()).hold_status, 'quarantined');
    assert.equal((await t.db('inventory').where({ id: there.id }).first()).recall_id, id, 'held in the other branch too');
    assert.equal((await t.db('inventory').where({ id: unrelated.id }).first()).hold_status, null);
    assert.equal((await as('pharmacist', 'POST', '/recalls', { product_id: product.id, batch_number: 'RC-LOT-1', reason: 'again' })).body.error.code, 'RECALL_OPEN');

    const detail = await as('cashier', 'GET', `/recalls/${id}`);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.sold, { sales: 2, customers: 1, units: 2 });
    assert.equal(detail.body.data.batches.length, 2);
    assert.ok(detail.body.data.batches.every((batch) => batch.on_hold && batch.held_by_this_recall));
    const buyers = await as('cashier', 'GET', `/recalls/${id}/buyers`);
    assert.equal(buyers.body.total, 2);
    assert.ok(buyers.body.data.some((row) => row.customer_name === 'Ama Owusu' && row.customer_phone === '0244000111'));

    // While open, its batches stay held; closing can release them
    assert.equal((await as('pharmacist', 'POST', `/inventory/${here.id}/release`, {})).body.error.code, 'RECALL_OPEN');
    assert.equal((await as('pharmacist', 'POST', `/recalls/${id}/close`, {})).status, 400);
    const closed = await as('pharmacist', 'POST', `/recalls/${id}/close`, { notes: 'Withdrawn by the FDA', release: true });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.data.status, 'closed');
    assert.equal((await t.db('inventory').where({ id: here.id }).first()).hold_status, null);
    assert.equal((await t.db('inventory').where({ id: there.id }).first()).hold_status, null);
    assert.equal((await as('pharmacist', 'POST', `/recalls/${id}/close`, { notes: 'again' })).status, 409);
  });

  it('keeps stock held when a recall closes without releasing it, then lets it be released or disposed of', async () => {
    const product = await t.createProduct({ name: 'Kept on hold' });
    const batch = await t.createBatch(product, { quantity: 6, batch_number: 'KEEP-1' });
    // Held by hand first: the recall takes it over
    await as('pharmacist', 'POST', `/inventory/${batch.id}/hold`, { reason: 'Looked odd' });
    const recall = (await as('pharmacist', 'POST', '/recalls', { product_id: product.id, batch_number: 'KEEP-1', reason: 'Labelling error', source: 'manufacturer' })).body.data;
    assert.equal((await t.db('inventory').where({ id: batch.id }).first()).recall_id, recall.id);
    await as('pharmacist', 'POST', `/recalls/${recall.id}/close`, { notes: 'Stock to be destroyed' });
    assert.equal((await t.db('inventory').where({ id: batch.id }).first()).hold_status, 'quarantined');

    const disposed = await as('pharmacist', 'POST', `/inventory/${batch.id}/dispose`, { reason: 'Destroyed after recall' });
    assert.equal(disposed.status, 200, JSON.stringify(disposed.body));
    assert.equal(await t.stockOf(batch), 0);

    const list = await as('admin', 'GET', '/recalls?status=closed&search=KEEP-1');
    assert.deepEqual(list.body.data.map((row) => row.id), [recall.id]);
  });
});
