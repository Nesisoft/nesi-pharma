/**
 * Each sale line's share of the total (sale_items.paid_amount) is stored when
 * the sale is made, and refunds, reports and receipts read it: refunds add
 * up exactly to what was paid, never more, and product figures add up to the
 * sales totals.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Exact refunds and line amounts', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  async function ok(method, path, body) {
    const response = await t.request(method, path, { body });
    assert.ok(response.status >= 200 && response.status < 300, `${method} ${path}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body.data;
  }

  // One line per [quantity, price], each from a new product and batch
  async function sell(lines, fields = {}) {
    const items = [];
    for (const [quantity, price] of lines) {
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 50, selling_price: price });
      items.push({ product_id: product.id, batch_number: batch.batch_number, quantity });
    }
    const sale = await ok('POST', '/sales', { payment_method: 'Cash', items, ...fields });
    return ok('GET', `/sales/${sale.id}`);
  }

  const refund = (sale, returns) =>
    ok('POST', '/returns', {
      sale_id: sale.id,
      refund_method: 'cash',
      items: returns.map(([index, quantity]) => ({ sale_item_id: sale.items[index].id, quantity_returned: quantity })),
    });

  it('splits the total over the lines when sold, so they add up to it', async () => {
    // 3 x 10.00, less 1.00 = 29.00: 9.67 + 9.67 + 9.66
    const sale = await sell([[1, 10], [1, 10], [1, 10]], { discount_amount: 1 });
    assert.equal(sale.total_amount, 29);
    assert.deepEqual(sale.items.map((item) => item.paid_amount), [9.67, 9.67, 9.66]);
  });

  it('refunds a line in several goes to exactly what it was paid', async () => {
    // 3 x 1.00 less 0.01 = 2.99, given back one at a time: 1.00, 0.99, 1.00
    const sale = await sell([[3, 1]], { discount_amount: 0.01 });
    const amounts = [];
    for (let i = 0; i < 3; i += 1) amounts.push((await refund(sale, [[0, 1]])).total_refund_amount);
    assert.deepEqual(amounts, [1, 0.99, 1]);

    const after = await ok('GET', `/sales/${sale.id}`);
    assert.equal(after.refund_total, 2.99);
    assert.equal(after.net_amount, 0);
    assert.equal(after.status, 'refunded');
    assert.equal(after.items[0].refunded_amount, 2.99);
    // Every refund is the sum of its lines
    const refunds = await ok('GET', `/returns?sale_id=${sale.id}`);
    for (const row of refunds) {
      const detail = await ok('GET', `/returns/${row.id}`);
      assert.equal(detail.items.reduce((sum, item) => sum + item.refund_amount, 0), detail.total_refund_amount);
    }
  });

  it('never refunds more than was paid before the last unit is back', async () => {
    // 2 x 0.05 + 1 x 0.05 = 0.15, less 0.04 = 0.11 (0.07 and 0.04)
    const sale = await sell([[2, 0.05], [1, 0.05]], { discount_amount: 0.04 });
    assert.deepEqual(sale.items.map((item) => item.paid_amount), [0.07, 0.04]);
    const first = await refund(sale, [[0, 1]]);
    const second = await refund(sale, [[1, 1]]);
    const third = await refund(sale, [[0, 1]]);
    const amounts = [first.total_refund_amount, second.total_refund_amount, third.total_refund_amount];
    assert.equal(Math.round(amounts.reduce((a, b) => a + b, 0) * 100), 11);
    assert.ok(amounts.every((amount) => amount >= 0));
    assert.deepEqual(amounts, [0.04, 0.04, 0.03]);
  });

  it('refunds what a line was paid when lines and quantities come back in any order', async () => {
    // 2 x 7.33 + 3 x 1.11 = 17.99, less 2.00 = 15.99
    const sale = await sell([[2, 7.33], [3, 1.11]], { discount_amount: 2 });
    const paid = sale.items.map((item) => item.paid_amount);
    assert.equal(Math.round((paid[0] + paid[1]) * 100), 1599);

    const all = [
      await refund(sale, [[1, 2], [0, 1]]),
      await refund(sale, [[0, 1]]),
      await refund(sale, [[1, 1]]),
    ];
    const total = all.reduce((sum, row) => sum + Math.round(row.total_refund_amount * 100), 0);
    assert.equal(total, 1599);
    const after = await ok('GET', `/sales/${sale.id}`);
    assert.deepEqual(after.items.map((item) => item.refunded_amount), paid);
  });

  it('gives product figures that add up to the sales totals', async () => {
    const branchSales = await ok('GET', '/reports/sales-summary?period=today');
    const performance = await ok('GET', '/reports/product-performance?period=today&limit=500');
    const byCategory = await ok('GET', '/reports/sales-by-category?period=today');
    const cents = (value) => Math.round(value * 100);
    const productGross = performance.products.reduce((sum, product) => sum + cents(product.grossSales), 0);
    const productRefunds = performance.products.reduce((sum, product) => sum + cents(product.refunds), 0);
    assert.equal(productGross, cents(branchSales.totalRevenue));
    assert.equal(productRefunds, cents(branchSales.totalRefunds));
    assert.equal(cents(byCategory.totalRevenue), cents(branchSales.totalRevenue));
    assert.equal(cents(byCategory.netRevenue), cents(branchSales.netRevenue));
  });
});
