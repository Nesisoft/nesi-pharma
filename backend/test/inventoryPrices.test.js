// Batch prices: whole pesewas only, and the inventory.edit_prices permission
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Batch prices', () => {
  let t;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist', 'technician', 'inventory_manager'] });
  });

  after(async () => {
    await t?.close();
  });

  function setPrice(batch, selling_price, as = 'admin') {
    return t.request('PATCH', `/inventory/${batch.id}`, { as, body: { selling_price } });
  }

  async function priceOf(batch) {
    const row = await t.db('inventory').where('id', batch.id).first('selling_price', 'cost_price');
    return t.cedisRow('inventory', row);
  }

  it('refuses a selling price with 3 decimals, text, a negative or zero, and keeps the old price', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { selling_price: 10 });

    for (const [value, message] of [
      [1.005, /at most 2 decimal places/],
      ['12.5abc', /must be a number/],
      ['abc', /must be a number/],
      [-4, /can't be negative/],
      [0, /must be more than 0/],
    ]) {
      const { status, body } = await setPrice(batch, value);
      assert.equal(status, 400, `${value}: ${JSON.stringify(body)}`);
      assert.equal(body.error.code, 'VALIDATION_ERROR');
      assert.match(body.error.message, /^The selling price /);
      assert.match(body.error.message, message);
    }
    assert.equal((await priceOf(batch)).selling_price, 10);
    assert.equal(await t.count('audit_logs', { entity_id: batch.id }), 0);
  });

  it('stores a valid price, audits the change once, and the till sells at it', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 10 });

    const { status, body } = await setPrice(batch, '8.75');
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.selling_price, 8.75);
    // The same price again is not a change
    assert.equal((await setPrice(batch, 8.75)).status, 200);
    const audits = await t.db('audit_logs').where({ entity_id: batch.id, action: 'price_update' });
    assert.equal(audits.length, 1);
    assert.equal(JSON.parse(audits[0].new_values).selling_price, 8.75);

    const sale = await t.request('POST', '/sales', {
      body: {
        payment_method: 'Cash',
        items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }],
        total_amount: 17.5,
        amount_tendered: 20,
      },
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal(sale.body.data.total_amount, 17.5);
  });

  it('needs inventory.edit_prices: pharmacists and inventory managers have it, technicians and cashiers do not', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { selling_price: 10 });

    assert.equal((await setPrice(batch, 9, 'pharmacist')).status, 200);
    assert.equal((await setPrice(batch, 8, 'inventory_manager')).status, 200);
    assert.equal((await setPrice(batch, 7, 'technician')).status, 403);
    assert.equal((await setPrice(batch, 7, 'cashier')).status, 403);
    assert.equal((await priceOf(batch)).selling_price, 8);

    // An administrator can take it away from a pharmacist
    await t.setPermission('pharmacist', 'inventory.edit_prices', 0);
    try {
      assert.equal((await setPrice(batch, 6, 'pharmacist')).status, 403);
    } finally {
      await t.db('user_permissions').where({ user_id: t.users.pharmacist.id }).delete();
      await t.setPermission('pharmacist', 'inventory.edit_prices', 1);
    }
  });

  it('checks the prices of received stock the same way', async () => {
    const product = await t.createProduct();

    const bad = await t.request('POST', '/inventory', {
      body: { product_id: product.id, batch_number: 'NEW-1', quantity: 5, cost_price: 0.333333, selling_price: '2.4999' },
    });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.match(bad.body.error.message, /^The cost price can have at most 2 decimal places/);
    assert.equal(await t.count('inventory', { product_id: product.id }), 0);

    const noPrice = await t.request('POST', '/inventory', {
      body: { product_id: product.id, batch_number: 'NEW-1', quantity: 5, cost_price: 3 },
    });
    assert.equal(noPrice.status, 400);
    assert.match(noPrice.body.error.message, /needs a selling price/);

    const good = await t.request('POST', '/inventory', {
      body: { product_id: product.id, batch_number: 'NEW-1', quantity: 5, cost_price: '3.10', selling_price: 'GHS 4.50' },
    });
    assert.equal(good.status, 201, JSON.stringify(good.body));
    assert.equal(good.body.data.cost_price, 3.1);
    assert.equal(good.body.data.selling_price, 4.5);
  });

  it('lets a technician receive more of a batch at its price, but not reprice it', async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 3, selling_price: 10, cost_price: 5 });
    const receive = (selling_price, as) => t.request('POST', '/inventory', {
      as,
      body: { product_id: product.id, batch_number: batch.batch_number, quantity: 2, cost_price: 5, selling_price },
    });

    assert.equal((await receive('10.00', 'technician')).status, 200);
    assert.equal(await t.stockOf(batch), 5);

    const repriced = await receive(12, 'technician');
    assert.equal(repriced.status, 403, JSON.stringify(repriced.body));
    assert.match(repriced.body.error.message, /already sells at 10\.00/);
    assert.equal(await t.stockOf(batch), 5);
    assert.equal((await priceOf(batch)).selling_price, 10);

    // Someone allowed to change prices can
    assert.equal((await receive(12, 'inventory_manager')).status, 200);
    assert.equal((await priceOf(batch)).selling_price, 12);
    assert.equal(await t.stockOf(batch), 7);
  });
});
