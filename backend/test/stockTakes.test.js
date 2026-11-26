import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './harness.js';

describe('Stock takes', () => {
  let t;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist', 'technician'] });
  });

  after(async () => {
    await t?.close();
  });

  // Each test starts with no stock take open and no other stock
  beforeEach(async () => {
    await t.db('stock_take_lines').del();
    await t.db('stock_takes').del();
    await t.db('inventory').update({ is_active: 0 });
  });

  const start = (body = {}, as = 'pharmacist') => t.request('POST', '/stock-takes', { body, as });
  const lines = (take, query = '', as = 'pharmacist') => t.request('GET', `/stock-takes/${take.id}/lines${query}`, { as });
  const count = (take, line, body, as = 'pharmacist') => t.request('PUT', `/stock-takes/${take.id}/lines/${line.id}`, { body, as });
  const act = (take, action, body = {}, as = 'pharmacist') => t.request('POST', `/stock-takes/${take.id}/${action}`, { body, as });
  const lineOf = async (take, batch) => (await lines(take, '?limit=100')).body.data.find((line) => line.inventory_id === batch.id);

  it('counts, approves and adjusts each batch by the difference found, as a stock movement', async () => {
    const product = await t.createProduct({ name: 'Amoxicillin' });
    const short = await t.createBatch(product, { quantity: 10, cost_price: 2 });
    const over = await t.createBatch(product, { quantity: 4, cost_price: 2 });
    const same = await t.createBatch(product, { quantity: 7 });

    const started = await start({ notes: 'Month end' });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const take = started.body.data;
    assert.match(take.stock_take_number, /^ST-\d{4}-\d{4}$/);
    assert.equal(take.status, 'counting');
    assert.equal(take.lines_total, 3);

    assert.equal((await count(take, await lineOf(take, short), { counted_quantity: 8, reason: 'Broken' })).status, 200);
    assert.equal((await count(take, await lineOf(take, over), { counted_quantity: 5 })).status, 200);
    assert.equal((await count(take, await lineOf(take, same), { counted_quantity: 7 })).status, 200);

    const submitted = await act(take, 'submit');
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    assert.equal(submitted.body.data.lines_with_variance, 2);
    assert.equal(submitted.body.data.units_short, 2);
    assert.equal(submitted.body.data.units_over, 1);
    assert.equal(submitted.body.data.value_short, 4);

    // A difference without a reason can't be approved
    const refused = await act(take, 'approve');
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, 'REASONS_REQUIRED');
    assert.equal(await t.stockOf(over), 4);

    assert.equal((await count(take, await lineOf(take, over), { reason: 'Found behind the shelf' })).status, 200);
    const approved = await act(take, 'approve', { notes: 'OK' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.data.status, 'approved');
    assert.equal(approved.body.data.lines_adjusted, 2);

    assert.equal(await t.stockOf(short), 8);
    assert.equal(await t.stockOf(over), 5);
    assert.equal(await t.stockOf(same), 7);
    const movements = await t.db('stock_movements').where({ reference_type: 'stock_take', reference_id: take.id }).orderBy('new_quantity');
    assert.deepEqual(
      movements.map((m) => [m.movement_type, m.batch_number, m.previous_quantity, m.new_quantity, m.reason]),
      [
        ['adjustment', over.batch_number, 4, 5, 'Found behind the shelf'],
        ['adjustment', short.batch_number, 10, 8, 'Broken'],
      ]
    );
    assert.equal(await t.count('audit_logs', { entity_id: take.id, action: 'stock_take_approved' }), 1);

    // Closed: nothing can change any more
    assert.equal((await count(take, await lineOf(take, same), { counted_quantity: 1 })).status, 409);
    assert.equal((await act(take, 'approve')).status, 409);
  });

  it('keeps sales made while counting: the batch changes by the difference found, never below 0', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10 });
    const emptied = await t.createBatch(product, { quantity: 3 });
    const take = (await start()).body.data;

    await count(take, await lineOf(take, batch), { counted_quantity: 9, reason: 'Missing' });
    await count(take, await lineOf(take, emptied), { counted_quantity: 1, reason: 'Missing' });
    // Sold meanwhile
    await t.db('inventory').where({ id: batch.id }).update({ quantity_in_stock: 6 });
    await t.db('inventory').where({ id: emptied.id }).update({ quantity_in_stock: 1 });

    await act(take, 'submit');
    const approved = await act(take, 'approve');
    assert.equal(approved.status, 200, JSON.stringify(approved.body));

    assert.equal(await t.stockOf(batch), 5);
    assert.equal(await t.stockOf(emptied), 0);
    const applied = await t.db('stock_take_lines').where({ stock_take_id: take.id, inventory_id: emptied.id }).first();
    assert.equal(applied.applied_quantity, -1);
  });

  it('hides the expected quantities of a blind count until it is submitted', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 12 });
    const take = (await start({ blind: true })).body.data;
    assert.equal(take.blind, true);
    assert.equal(take.expected_hidden, true);

    const sheet = await lines(take);
    assert.equal(sheet.body.expected_hidden, true);
    assert.equal(sheet.body.data[0].expected_quantity, null);
    assert.equal(sheet.body.data[0].variance, null);
    // Hidden from approvers too, and the differences can't be filtered for
    assert.equal((await lines(take, '', 'admin')).body.data[0].expected_quantity, null);
    assert.equal((await lines(take, '?filter=variance')).status, 400);

    const line = await lineOf(take, batch);
    const counted = await count(take, line, { counted_quantity: 11 });
    assert.equal(counted.status, 200);
    assert.equal(counted.body.data.counted_quantity, 11);
    assert.deepEqual(Object.keys(counted.body.data).sort(), ['counted_at', 'counted_quantity', 'id', 'reason'], 'no expected quantity in the answer');

    const submitted = await act(take, 'submit');
    assert.equal(submitted.body.data.expected_hidden, false);
    const [reviewed] = (await lines(take, '?filter=variance')).body.data;
    assert.equal(reviewed.expected_quantity, 12);
    assert.equal(reviewed.variance, -1);

    // The approver writes the reason; the count itself can't change now
    assert.equal((await count(take, line, { counted_quantity: 12 })).status, 409);
    assert.equal((await count(take, line, { reason: 'Damaged' }, 'technician')).status, 403);
    assert.equal((await count(take, line, { reason: 'Damaged' })).status, 200);

    // Sent back for a recount: hidden again
    const reopened = await act(take, 'reopen', { notes: 'Count again' });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.data.status, 'counting');
    assert.equal((await lines(take)).body.data[0].expected_quantity, null);
  });

  it('allows one open stock take per branch and only counts stock of active products', async () => {
    const product = await t.createProduct();
    await t.createBatch(product, { quantity: 2 });
    await t.createBatch(product, { quantity: 0 });
    const off = await t.createProduct();
    await t.db('products').where({ id: off.id }).update({ is_active: 0 });
    await t.createBatch(off, { quantity: 5 });

    const take = (await start()).body.data;
    assert.equal(take.lines_total, 1);
    const second = await start();
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'STOCK_TAKE_OPEN');

    assert.equal((await act(take, 'cancel')).status, 200);
    const withEmpty = await start({ include_empty: true });
    assert.equal(withEmpty.status, 201);
    assert.equal(withEmpty.body.data.lines_total, 2);
  });

  it('counts one category when asked', async () => {
    const category = { id: crypto.randomUUID(), organization_id: t.organization.id, name: 'Syrups', created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    await t.db('product_categories').insert(category);
    const syrup = await t.createProduct({ name: 'Syrup' });
    await t.db('products').where({ id: syrup.id }).update({ category_id: category.id });
    await t.createBatch(syrup, { quantity: 3 });
    await t.createBatch(await t.createProduct(), { quantity: 3 });

    const take = await start({ category_id: category.id });
    assert.equal(take.status, 201, JSON.stringify(take.body));
    assert.equal(take.body.data.lines_total, 1);
    assert.equal(take.body.data.category_name, 'Syrups');
    assert.equal((await start({ category_id: 'not-a-category' })).status, 400);
  });

  it('needs permission to count and a separate one to approve', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 2 });

    assert.equal((await start({}, 'cashier')).status, 403);
    const take = (await start({}, 'technician')).body.data;
    assert.ok(take, 'a technician can start a stock take');
    await count(take, await lineOf(take, batch), { counted_quantity: 1, reason: 'Missing' }, 'technician');
    assert.equal((await act(take, 'submit', {}, 'technician')).status, 200);
    assert.equal((await act(take, 'approve', {}, 'technician')).status, 403);
    assert.equal((await act(take, 'reopen', {}, 'technician')).status, 403);
    assert.equal((await act(take, 'cancel', {}, 'technician')).status, 403);
    assert.equal(await t.stockOf(batch), 2);
    assert.equal((await t.request('GET', '/stock-takes', { as: 'cashier' })).status, 403);

    // Nothing counted can't be submitted
    await act(take, 'cancel');
    const empty = (await start()).body.data;
    const nothing = await act(empty, 'submit');
    assert.equal(nothing.status, 400);
    assert.equal(nothing.body.error.code, 'NOTHING_COUNTED');
  });

  it('refuses counts that are not quantities', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 2 });
    const take = (await start()).body.data;
    const line = await lineOf(take, batch);
    for (const counted_quantity of [-1, 'abc', 1.234]) {
      assert.equal((await count(take, line, { counted_quantity })).status, 400, String(counted_quantity));
    }
    assert.equal((await count(take, line, { counted_quantity: '2.5' })).body.data.counted_quantity, 2.5);
    // null clears a count
    assert.equal((await count(take, line, { counted_quantity: null })).body.data.counted_quantity, null);
  });

  it('lists the branch\'s stock takes and keeps other organizations\' out', async () => {
    const product = await t.createProduct();
    await t.createBatch(product, { quantity: 2 });
    const take = (await start()).body.data;

    const list = await t.request('GET', '/stock-takes?status=open', { as: 'pharmacist' });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map((row) => row.id), [take.id]);
    assert.equal(list.body.data[0].created_by_name, 'Test pharmacist');

    await t.db('stock_takes').where({ id: take.id }).update({ organization_id: 'another-organization' });
    assert.equal((await t.request('GET', `/stock-takes/${take.id}`, { as: 'admin' })).status, 404);
  });


  describe('Stock history and its check', () => {
    it('lists every change to a batch, newest first, with who made it', async () => {
      const product = await t.createProduct({ name: 'Paracetamol' });
      const batch = await t.createBatch(product, { quantity: 10 });
      assert.equal((await t.request('POST', '/inventory/adjust', { body: { product_id: product.id, batch_number: batch.batch_number, adjustment_quantity: -3, reason: 'Damaged' } })).status, 200);
      assert.equal((await t.request('POST', `/inventory/${batch.id}/return`, { body: { quantity: 2 } })).status, 200);

      const { status, body } = await t.request('GET', `/inventory/movements?product_id=${product.id}&batch_number=${batch.batch_number}`, { as: 'cashier' });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.total, 2);
      assert.deepEqual(
        body.data.map((m) => [m.kind, m.kind_label, m.change, m.new_quantity]),
        [
          ['supplier_return', 'Returned to supplier', -2, 5],
          ['adjustment', 'Adjustment', -3, 7],
        ]
      );
      assert.equal(body.data[1].reason, 'Damaged');
      assert.equal(body.data[1].user_name, 'Test admin');

      const adjustments = await t.request('GET', `/inventory/movements?kind=adjustment&search=Paracetamol`);
      assert.deepEqual(adjustments.body.data.map((m) => m.kind), ['adjustment']);
      assert.equal((await t.request('GET', '/inventory/movements?kind=nonsense')).status, 400);
      assert.equal((await t.request('GET', `/inventory/movements?batch_number=${batch.batch_number}`)).status, 400);
    });

    it('finds batches whose quantity does not match the end of their history', async () => {
      const product = await t.createProduct({ name: 'Ibuprofen' });
      const good = await t.createBatch(product, { quantity: 10 });
      await t.request('POST', '/inventory/adjust', { body: { product_id: product.id, batch_number: good.batch_number, adjustment_quantity: 1, reason: 'Count' } });
      const edited = await t.createBatch(product, { quantity: 10 });
      await t.request('POST', '/inventory/adjust', { body: { product_id: product.id, batch_number: edited.batch_number, adjustment_quantity: 1, reason: 'Count' } });
      // Changed outside the app: no movement
      await t.db('inventory').where({ id: edited.id }).update({ quantity_in_stock: 4 });
      const noHistory = await t.createBatch(product, { quantity: 6 });

      const { status, body } = await t.request('GET', '/inventory/reconciliation', { as: 'pharmacist' });
      assert.equal(status, 200, JSON.stringify(body));
      const differences = body.data.differences.filter((row) => row.product_id === product.id);
      assert.deepEqual(differences.map((row) => [row.inventory_id, row.quantity_in_stock, row.history_quantity, row.difference]), [[edited.id, 4, 11, -7]]);
      assert.ok(body.data.without_history.some((row) => row.inventory_id === noHistory.id));
      assert.ok(!body.data.without_history.some((row) => row.inventory_id === good.id));

      assert.equal((await t.request('GET', '/inventory/reconciliation', { as: 'cashier' })).status, 403);
    });
  });
});
