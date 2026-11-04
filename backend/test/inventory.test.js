import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Stock adjustments', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  function adjust(product, batch, adjustment_quantity) {
    return t.request('POST', '/inventory/adjust', {
      body: { product_id: product.id, batch_number: batch.batch_number, adjustment_quantity, reason: 'Count' },
    });
  }

  it('adds numeric strings instead of concatenating them', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10 });

    const { status, body } = await adjust(product, batch, '5');

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(await t.stockOf(batch), 15);
    const [movement] = await t.db('stock_movements').where({ product_id: product.id, movement_type: 'adjustment' });
    assert.equal(movement.previous_quantity, 10);
    assert.equal(movement.new_quantity, 15);
  });

  it('never takes stock below zero, even with two adjustments at once', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 5 });

    const results = await Promise.all([adjust(product, batch, -4), adjust(product, batch, -4)]);

    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
    assert.equal(await t.stockOf(batch), 1);
    assert.equal(await t.count('stock_movements', { product_id: product.id }), 1);
  });

  it('rejects a return to supplier larger than the stock', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 3 });

    const { status } = await t.request('POST', `/inventory/${batch.id}/return`, { body: { quantity: 4 } });

    assert.equal(status, 400);
    assert.equal(await t.stockOf(batch), 3);
  });

  it('adds received stock to an existing batch', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 3 });

    const { status } = await t.request('POST', '/inventory', {
      body: { product_id: product.id, batch_number: batch.batch_number, quantity: '2' },
    });

    assert.equal(status, 200);
    assert.equal(await t.stockOf(batch), 5);
  });
});
