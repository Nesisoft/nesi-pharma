import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('POST /returns', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  // Sells `quantities` of one batch each (price 10) and returns the sale with its items
  async function makeSale(lines, fields = {}) {
    const items = [];
    const batches = [];
    for (const quantity of lines) {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 20, selling_price: 10 });
      batches.push(batch);
      items.push({ product_id: product.id, batch_number: batch.batch_number, quantity });
    }
    const { status, body } = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items, ...fields },
    });
    assert.equal(status, 201, JSON.stringify(body));
    const saleItems = await t.db('sale_items').where('sale_id', body.data.id);
    const itemFor = (batch) => saleItems.find((si) => si.batch_number === batch.batch_number);
    return { sale: body.data, batches, itemFor };
  }

  it('restores stock and updates the sale in one go', async () => {
    const { sale, batches, itemFor } = await makeSale([3]);

    const { status, body } = await t.request('POST', '/returns', {
      body: {
        sale_id: sale.id,
        return_reason: 'Wrong item',
        items: [{ sale_item_id: itemFor(batches[0]).id, quantity_returned: 1 }],
      },
    });

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.total_refund_amount, 10);
    assert.equal(body.data.refund_reason, 'Wrong item');
    assert.equal(await t.stockOf(batches[0]), 18);
    const updated = t.cedisRow('sales', await t.db('sales').where('id', sale.id).first());
    assert.equal(updated.status, 'partially_refunded');
    assert.equal(updated.refund_total, 10);
    assert.equal(updated.net_amount, 20);
  });

  it('changes nothing when one of the items is invalid', async () => {
    const { sale, batches, itemFor } = await makeSale([2, 2]);
    const returnsBefore = await t.count('returns');

    const { status } = await t.request('POST', '/returns', {
      body: {
        sale_id: sale.id,
        items: [
          { sale_item_id: itemFor(batches[0]).id, quantity_returned: 1 },
          { sale_item_id: itemFor(batches[1]).id, quantity_returned: 5 },
        ],
      },
    });

    assert.equal(status, 400);
    assert.equal(await t.count('returns'), returnsBefore);
    assert.equal(await t.stockOf(batches[0]), 18);
    const firstItem = await t.db('sale_items').where('id', itemFor(batches[0]).id).first();
    assert.equal(firstItem.quantity_refunded, 0);
  });

  it('refuses to return more than was sold across several returns', async () => {
    const { sale, batches, itemFor } = await makeSale([2]);
    const item = { sale_item_id: itemFor(batches[0]).id, quantity_returned: 2 };

    const results = await Promise.all([
      t.request('POST', '/returns', { body: { sale_id: sale.id, items: [item] } }),
      t.request('POST', '/returns', { body: { sale_id: sale.id, items: [item] } }),
    ]);

    assert.deepEqual(results.map((r) => r.status).sort(), [201, 400]);
    assert.equal(await t.stockOf(batches[0]), 20);
    const updated = t.cedisRow('sales', await t.db('sales').where('id', sale.id).first());
    assert.equal(updated.status, 'refunded');
    assert.equal(updated.refund_total, 20);
  });

  it('refunds what was paid when the sale had a discount', async () => {
    // 2 x 10 + 1 x 10 = 30, less 3 discount = 27 paid
    const { sale, batches, itemFor } = await makeSale([2, 1], { discount_amount: 3 });

    const first = await t.request('POST', '/returns', {
      body: { sale_id: sale.id, items: [{ sale_item_id: itemFor(batches[0]).id, quantity_returned: 2 }] },
    });
    assert.equal(first.body.data.total_refund_amount, 18);

    const second = await t.request('POST', '/returns', {
      body: { sale_id: sale.id, items: [{ sale_item_id: itemFor(batches[1]).id, quantity_returned: 1 }] },
    });
    assert.equal(second.body.data.total_refund_amount, 9);

    const updated = t.cedisRow('sales', await t.db('sales').where('id', sale.id).first());
    assert.equal(updated.refund_total, 27);
    assert.equal(updated.net_amount, 0);
    assert.equal(updated.status, 'refunded');
  });

  it('previews the refund with discounts, line by line, without booking anything', async () => {
    // 2 x 10 + 1 x 10 = 30, less 3 discount = 27 paid: each unit refunds 9
    const { sale, batches, itemFor } = await makeSale([2, 1], { discount_amount: 3 });
    const returnsBefore = await t.count('returns');
    const items = [
      { sale_item_id: itemFor(batches[0]).id, quantity_returned: 1 },
      { sale_item_id: itemFor(batches[1]).id, quantity_returned: 1 },
    ];

    const preview = await t.request('POST', '/returns/preview', { as: 'pharmacist', body: { sale_id: sale.id, items } });

    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.data.total_refund_amount, 18);
    assert.equal(preview.body.data.is_full_refund, false);
    assert.deepEqual(preview.body.data.items.map((line) => line.refund_amount), [9, 9]);
    // Nothing written: no return, no stock back, the sale unchanged
    assert.equal(await t.count('returns'), returnsBefore);
    assert.equal(await t.stockOf(batches[0]), 18);
    assert.equal((await t.db('sales').where('id', sale.id).first()).status, 'completed');

    // The refund then pays exactly what the preview showed
    const booked = await t.request('POST', '/returns', { body: { sale_id: sale.id, items } });
    assert.equal(booked.status, 201, JSON.stringify(booked.body));
    assert.equal(booked.body.data.total_refund_amount, preview.body.data.total_refund_amount);
    assert.deepEqual(booked.body.data.items.map((line) => line.refund_amount), [9, 9]);

    // The last unit: the preview gives what is left of the 27, as the refund will
    const last = [{ sale_item_id: itemFor(batches[0]).id, quantity_returned: 1 }];
    const lastPreview = await t.request('POST', '/returns/preview', { body: { sale_id: sale.id, items: last } });
    assert.equal(lastPreview.body.data.total_refund_amount, 9);
    assert.equal(lastPreview.body.data.is_full_refund, true);
  });

  it('refuses a preview the refund would refuse, and needs sales.process_refund', async () => {
    const { sale, batches, itemFor } = await makeSale([1]);
    const tooMany = await t.request('POST', '/returns/preview', {
      body: { sale_id: sale.id, items: [{ sale_item_id: itemFor(batches[0]).id, quantity_returned: 2 }] },
    });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error.message, /Cannot return more than was sold/);

    assert.equal((await t.request('POST', '/returns/preview', { body: { sale_id: sale.id, items: [] } })).status, 400);
    assert.equal((await t.request('POST', '/returns/preview', {
      body: { sale_id: 'missing', items: [{ sale_item_id: 'x', quantity_returned: 1 }] },
    })).status, 404);

    // The cashier role has no sales.process_refund by default
    const cashier = await t.request('POST', '/returns/preview', {
      as: 'cashier',
      body: { sale_id: sale.id, items: [{ sale_item_id: itemFor(batches[0]).id, quantity_returned: 1 }] },
    });
    assert.equal(cashier.status, 403);
  });
});
