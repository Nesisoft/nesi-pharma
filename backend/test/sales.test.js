import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';

describe('POST /sales', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  function sell(items, fields = {}, as = 'admin') {
    return t.request('POST', '/sales', { as, body: { payment_method: 'Cash', items, ...fields } });
  }

  it('prices lines from the batch, decrements stock and records one payment', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 12.5, cost_price: 7 });

    const { status, body } = await sell(
      // The client's unit price is ignored
      [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2, unit_price: 0.01 }],
      { total_amount: 25, amount_tendered: 30 }
    );

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.subtotal, 25);
    assert.equal(body.data.total_amount, 25);
    assert.equal(body.data.change_amount, 5);
    assert.equal(await t.stockOf(batch), 8);

    const [item] = (await t.db('sale_items').where('sale_id', body.data.id)).map((row) => t.cedisRow('sale_items', row));
    assert.equal(item.unit_price, 12.5);
    assert.equal(item.cost_price, 7);
    assert.equal(item.subtotal, 25);

    const payments = await t.db('sale_payments').where('sale_id', body.data.id);
    assert.deepEqual(
      payments.map((p) => [p.payment_method, t.cedis(p.amount)]),
      [['Cash', 25]]
    );

    const [movement] = await t.db('stock_movements').where('reference_id', body.data.id);
    assert.equal(movement.previous_quantity, 10);
    assert.equal(movement.new_quantity, 8);
  });

  it('rolls the whole sale back when a later line cannot be filled', async () => {
    const product = await t.createProduct();
    const first = await t.createBatch(product, { quantity: 10 });
    const second = await t.createBatch(product, { quantity: 1 });
    const salesBefore = await t.count('sales');

    const { status, body } = await sell([
      { product_id: product.id, batch_number: first.batch_number, quantity: 3 },
      { product_id: product.id, batch_number: second.batch_number, quantity: 5 },
    ]);

    assert.equal(status, 400);
    assert.equal(body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(await t.stockOf(first), 10, 'stock taken for the first line is restored');
    assert.equal(await t.stockOf(second), 1);
    assert.equal(await t.count('sales'), salesBefore);
    assert.equal(await t.count('sale_items', { product_id: product.id }), 0);
    assert.equal(await t.count('stock_movements', { product_id: product.id }), 0);
  });

  it('counts two lines on the same batch against its stock', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 4 });

    const { status } = await sell([
      { product_id: product.id, batch_number: batch.batch_number, quantity: 3 },
      { product_id: product.id, batch_number: batch.batch_number, quantity: 3 },
    ]);

    assert.equal(status, 400);
    assert.equal(await t.stockOf(batch), 4);
  });

  it('never oversells when two tills sell the last units at once', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 5 });
    const line = [{ product_id: product.id, batch_number: batch.batch_number, quantity: 3 }];

    const results = await Promise.all([sell(line), sell(line, {}, 'cashier'), sell(line)]);

    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 400, 400]);
    assert.equal(await t.stockOf(batch), 2);
    assert.equal(await t.count('sale_items', { product_id: product.id }), 1);
  });

  it('rejects quantities that are not positive numbers', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10 });

    for (const quantity of [0, -1, 'abc', null, '1e400']) {
      const { status, body } = await sell([
        { product_id: product.id, batch_number: batch.batch_number, quantity },
      ]);
      assert.equal(status, 400, `quantity ${quantity}`);
      assert.equal(body.error.code, 'VALIDATION_ERROR');
    }
    assert.equal(await t.stockOf(batch), 10);
  });

  it('rejects a total that differs from the server price', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 10 });

    const { status, body } = await sell(
      [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }],
      { total_amount: 8 }
    );

    assert.equal(status, 409);
    assert.equal(body.error.code, 'PRICE_CHANGED');
    assert.equal(await t.stockOf(batch), 10);
  });

  describe('discounts', () => {
    it('need pos.apply_discount', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10, selling_price: 10 });
      const line = [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }];

      // Cashiers don't have it by default
      const denied = await sell(line, { discount_amount: 5, total_amount: 15 }, 'cashier');
      assert.equal(denied.status, 403);
      assert.equal(await t.stockOf(batch), 10);

      await t.setPermission('cashier', 'pos.apply_discount', true);
      const allowed = await sell(line, { discount_amount: 5, total_amount: 15 }, 'cashier');
      assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
      assert.equal(allowed.body.data.subtotal, 20);
      assert.equal(allowed.body.data.discount_amount, 5);
      assert.equal(allowed.body.data.total_amount, 15);
    });

    it('cannot exceed the subtotal', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10, selling_price: 10 });

      const { status } = await sell(
        [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }],
        { discount_amount: 11 }
      );

      assert.equal(status, 400);
      assert.equal(await t.stockOf(batch), 10);
    });
  });

  describe('split tenders', () => {
    it('writes one sale_payments row per tender', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10, selling_price: 33.4 });

      const { status, body } = await sell(
        [{ product_id: product.id, batch_number: batch.batch_number, quantity: 3 }],
        {
          payment_method: 'Mixed (Cash, Mobile Money)',
          total_amount: 100.2,
          payments: [
            { method: 'Cash', amount: 60.1 },
            { method: 'Mobile Money', amount: '40.10', reference: 'MOMO-123' },
          ],
        }
      );

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.is_mixed_payment, true);
      assert.equal(body.data.payment_method, 'Mixed (Cash, Mobile Money)');
      const payments = await t.db('sale_payments').where('sale_id', body.data.id).orderBy('amount', 'desc');
      assert.deepEqual(
        payments.map((p) => [p.payment_method, t.cedis(p.amount), p.reference]),
        [
          ['Cash', 60.1, null],
          ['Mobile Money', 40.1, 'MOMO-123'],
        ]
      );
    });

    it('rejects tenders that do not add up to the total', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10, selling_price: 50 });
      const salesBefore = await t.count('sales');

      const { status, body } = await sell(
        [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }],
        {
          payments: [
            { method: 'Cash', amount: 60 },
            { method: 'Card', amount: 39.99 },
          ],
        }
      );

      assert.equal(status, 400);
      assert.equal(body.error.code, 'PAYMENT_MISMATCH');
      assert.equal(await t.stockOf(batch), 10);
      assert.equal(await t.count('sales'), salesBefore);
    });

    it('rejects a cash tender below the total', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10, selling_price: 50 });

      const { status } = await sell(
        [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }],
        { amount_tendered: 40 }
      );

      assert.equal(status, 400);
      assert.equal(await t.stockOf(batch), 10);
    });
  });

  describe('expired batches', () => {
    it('are left out of pos-products', async () => {
      const product = await t.createProduct();
      const expired = await t.createBatch(product, { expiry_date: daysFromToday(-1), selling_price: 1 });
      const current = await t.createBatch(product, { expiry_date: daysFromToday(0), selling_price: 2 });

      const { status, body } = await t.request('GET', '/sales/pos-products');

      assert.equal(status, 200);
      const listed = body.data.find((p) => p.id === product.id);
      assert.deepEqual(
        listed.batches.map((b) => b.batch_number),
        [current.batch_number]
      );
      assert.equal(listed.price, 2);
      assert.ok(!listed.batches.some((b) => b.batch_number === expired.batch_number));
    });

    it('cannot be sold', async () => {
      const product = await t.createProduct();
      const expired = await t.createBatch(product, { quantity: 10, expiry_date: daysFromToday(-1) });

      const { status, body } = await sell([
        { product_id: product.id, batch_number: expired.batch_number, quantity: 1 },
      ]);

      assert.equal(status, 400);
      assert.equal(body.error.code, 'BATCH_EXPIRED');
      assert.equal(await t.stockOf(expired), 10);
    });
  });

  describe('idempotency', () => {
    it('returns the first sale when the same checkout is sent twice', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10 });
      const line = [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }];
      const key = `checkout-${Date.now()}`;

      const first = await sell(line, { idempotency_key: key });
      const second = await sell(line, { idempotency_key: key });

      assert.equal(first.status, 201);
      assert.equal(second.status, 200);
      assert.equal(second.body.data.id, first.body.data.id);
      assert.equal(await t.stockOf(batch), 9);
      assert.equal(await t.count('sales', { idempotency_key: key }), 1);
      assert.equal(await t.count('sale_payments', { sale_id: first.body.data.id }), 1);
    });

    it('sells once when a double click sends both requests at once', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10 });
      const line = [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }];
      const key = `double-click-${Date.now()}`;

      const results = await Promise.all([
        sell(line, { idempotency_key: key }),
        sell(line, { idempotency_key: key }),
      ]);

      assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
      assert.equal(results[0].body.data.id, results[1].body.data.id);
      assert.equal(await t.stockOf(batch), 8);
    });

    it('does not hand another user\'s sale back', async () => {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 10 });
      const line = [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }];
      const key = `shared-${Date.now()}`;

      await sell(line, { idempotency_key: key }, 'admin');
      const other = await sell(line, { idempotency_key: key }, 'cashier');

      assert.equal(other.status, 409);
      assert.equal(await t.stockOf(batch), 9);
    });
  });
});
