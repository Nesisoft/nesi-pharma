/**
 * What the pharmacy paid for its stock is only for users who may see stock at
 * cost (inventory.view_cost_prices or reports.view_financial): a sale's lines
 * and the expiry alerts leave costs out for everyone else (cashiers).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';

let t;
let sale;

before(async () => {
  t = await startTestServer();
  const product = await t.createProduct({ name: 'Amoxicillin 500mg' });
  const batch = await t.createBatch(product, { quantity: 20, cost_price: 6.4, selling_price: 10, expiry_date: daysFromToday(10) });
  const sold = await t.request('POST', '/sales', {
    as: 'cashier',
    body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }] },
  });
  assert.equal(sold.status, 201, JSON.stringify(sold.body));
  sale = sold.body.data;
});

after(async () => {
  await t?.close();
});

describe('A sale\'s lines', () => {
  for (const route of ['', '/receipt']) {
    it(`GET /sales/:id${route}: the cashier who sold gets no cost, an administrator does`, async () => {
      const cashier = await t.request('GET', `/sales/${sale.id}${route}`, { as: 'cashier' });
      assert.equal(cashier.status, 200, JSON.stringify(cashier.body));
      const [line] = cashier.body.data.items;
      assert.equal('cost_price' in line, false);
      assert.equal(line.unit_price, 10);
      assert.equal(line.paid_amount, 20);

      const admin = await t.request('GET', `/sales/${sale.id}${route}`, { as: 'admin' });
      assert.equal(admin.body.data.items[0].cost_price, 6.4);
    });
  }

  it('the permission alone lets a cashier see it', async () => {
    await t.setPermission('cashier', 'inventory.view_cost_prices', true);
    try {
      const answer = await t.request('GET', `/sales/${sale.id}`, { as: 'cashier' });
      assert.equal(answer.body.data.items[0].cost_price, 6.4);
    } finally {
      await t.setPermission('cashier', 'inventory.view_cost_prices', false);
    }
  });
});

describe('Expiry alerts', () => {
  it('a cashier sees what expires but not its cost or value at cost', async () => {
    const list = await t.request('GET', '/alerts/expiry?range=all', { as: 'cashier' });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const [item] = list.body.data.filter((row) => row.product_name === 'Amoxicillin 500mg');
    assert.equal(item.quantity_in_stock, 18);
    assert.equal(item.cost_price, null);
    assert.equal(item.total_value, null);

    const summary = (await t.request('GET', '/alerts/expiry/summary', { as: 'cashier' })).body.data;
    assert.equal(summary.warning.count, 1);
    for (const bucket of ['expired', 'critical', 'warning', 'upcoming', 'total']) {
      assert.equal(summary[bucket].value, null, bucket);
    }
  });

  it('an administrator sees the cost and the value at risk', async () => {
    const [item] = (await t.request('GET', '/alerts/expiry?range=all')).body.data.filter((row) => row.product_name === 'Amoxicillin 500mg');
    assert.equal(item.cost_price, 6.4);
    assert.equal(item.total_value, 115.2);
    const summary = (await t.request('GET', '/alerts/expiry/summary')).body.data;
    assert.equal(summary.warning.value, 115.2);
    assert.equal(summary.total.value, 115.2);
  });
});
