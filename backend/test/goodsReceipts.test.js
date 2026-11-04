import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Goods receipts', () => {
  let t;
  let supplier;

  before(async () => {
    t = await startTestServer();
    supplier = await t.createSupplier();
  });

  after(async () => {
    await t?.close();
  });

  async function createDraft(items) {
    const { status, body } = await t.request('POST', '/goods-receipts', {
      body: { supplier_id: supplier.id, items },
    });
    assert.equal(status, 201, JSON.stringify(body));
    return body.data;
  }

  async function batchStock(product, batchNumber) {
    const row = await t.db('inventory').where({ product_id: product.id, batch_number: batchNumber }).first();
    return row ? parseFloat(row.quantity_in_stock) : null;
  }

  it('computes the receipt total on the server', async () => {
    const product = await t.createProduct();
    const receipt = await createDraft([
      { product_id: product.id, batch_number: 'GR-1', received_quantity: '3', unit_cost: 1.1, selling_price: 2 },
    ]);
    assert.equal(receipt.total_received_cost, 3.3);
  });

  it('rejects lines without a positive quantity', async () => {
    const product = await t.createProduct();
    const { status } = await t.request('POST', '/goods-receipts', {
      body: {
        supplier_id: supplier.id,
        items: [{ product_id: product.id, batch_number: 'GR-0', received_quantity: 0, unit_cost: 1, selling_price: 2 }],
      },
    });
    assert.equal(status, 400);
  });

  it('posts once even when Post is clicked twice', async () => {
    const product = await t.createProduct();
    const existing = await t.createBatch(product, { batch_number: 'GR-2', quantity: 4 });
    const receipt = await createDraft([
      { product_id: product.id, batch_number: 'GR-2', received_quantity: 6, unit_cost: 1, selling_price: 2 },
      { product_id: product.id, batch_number: 'GR-3', received_quantity: 5, unit_cost: 1, selling_price: 2 },
    ]);

    const results = await Promise.all([
      t.request('PUT', `/goods-receipts/${receipt.id}/post`),
      t.request('PUT', `/goods-receipts/${receipt.id}/post`),
    ]);

    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
    assert.equal(await t.stockOf(existing), 10);
    assert.equal(await batchStock(product, 'GR-3'), 5);
    assert.equal(await t.count('stock_movements', { reference_id: receipt.id }), 2);
    const posted = await t.db('goods_receipts').where('id', receipt.id).first();
    assert.equal(posted.status, 'posted');
  });

  it('rolls the whole posting back when a line fails', async () => {
    const product = await t.createProduct();
    const existing = await t.createBatch(product, { batch_number: 'GR-4', quantity: 4 });
    const receipt = await createDraft([
      { product_id: product.id, batch_number: 'GR-4', received_quantity: 6, unit_cost: 1, selling_price: 2 },
      { product_id: product.id, batch_number: 'GR-5', received_quantity: 5, unit_cost: 1, selling_price: 2 },
    ]);
    // A draft saved before validation existed, with a line that can't be posted
    await t.db('goods_receipt_items').where({ grn_id: receipt.id, batch_number: 'GR-5' }).update({ received_quantity: -5 });

    const { status } = await t.request('PUT', `/goods-receipts/${receipt.id}/post`);

    assert.equal(status, 400);
    assert.equal(await t.stockOf(existing), 4, 'the first line is not added');
    assert.equal(await batchStock(product, 'GR-5'), null);
    assert.equal(await t.count('stock_movements', { reference_id: receipt.id }), 0);
    const draft = await t.db('goods_receipts').where('id', receipt.id).first();
    assert.equal(draft.status, 'draft');
  });

  it('cannot cancel a posted receipt', async () => {
    const product = await t.createProduct();
    const receipt = await createDraft([
      { product_id: product.id, batch_number: 'GR-6', received_quantity: 1, unit_cost: 1, selling_price: 2 },
    ]);
    await t.request('PUT', `/goods-receipts/${receipt.id}/post`);

    const { status } = await t.request('PUT', `/goods-receipts/${receipt.id}/cancel`, { body: {} });

    assert.equal(status, 400);
    const row = await t.db('goods_receipts').where('id', receipt.id).first();
    assert.equal(row.status, 'posted');
  });
});
