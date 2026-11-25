/**
 * GET /reports/inventory-value: sellable stock of active products; expired
 * stock and stock of switched-off or deleted products are reported apart
 * (the till sells neither)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';

describe('Stock value report', () => {
  let t;

  before(async () => {
    t = await startTestServer();
    const active = await t.createProduct({ name: 'Active' });
    await t.createBatch(active, { quantity: 10, cost_price: 2, selling_price: 3 });
    await t.createBatch(active, { quantity: 4, cost_price: 2, selling_price: 3, expiry_date: daysFromToday(-2) });
    const off = await t.createProduct({ name: 'Switched off' });
    await t.createBatch(off, { quantity: 5, cost_price: 4, selling_price: 6 });
    await t.db('products').where('id', off.id).update({ is_active: 0 });
    const deleted = await t.createProduct({ name: 'Deleted' });
    await t.createBatch(deleted, { quantity: 1, cost_price: 10, selling_price: 20 });
    await t.db('products').where('id', deleted.id).update({ deleted_at: new Date().toISOString() });
  });

  after(async () => {
    await t?.close();
  });

  it('values only sellable stock of active products and reports the rest apart', async () => {
    const { status, body } = await t.request('GET', '/reports/inventory-value');
    assert.equal(status, 200);
    const value = body.data;
    assert.equal(value.totalCostValue, 20);
    assert.equal(value.totalRetailValue, 30);
    assert.equal(value.totalUnits, 10);
    assert.equal(value.totalItems, 1);
    assert.equal(value.expiredCostValue, 8);
    assert.equal(value.expiredUnits, 4);
    assert.equal(value.inactiveCostValue, 30, 'switched-off 5 x 4 + deleted 1 x 10');
    assert.equal(value.inactiveRetailValue, 50);
    assert.equal(value.inactiveUnits, 6);
    assert.deepEqual(Object.keys(value.categoryBreakdown), ['Uncategorized']);
    assert.equal(value.categoryBreakdown.Uncategorized.units, 10);
  });
});
