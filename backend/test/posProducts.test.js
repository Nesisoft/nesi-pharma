// The till's product list (GET /sales/pos-products) and the barcode lookup
// of GET /products: searched on the server, so every product can be sold,
// not only the first ones loaded.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

let t;
let helpers;
const products = {};

before(async () => {
  t = await startTestServer({ roles: ['admin', 'cashier'] });
  helpers = await import('../src/utils/helpers.js');

  // 130 products in stock: more than any page the till ever loaded
  const rows = [];
  const batches = [];
  for (let n = 0; n < 130; n += 1) {
    const id = helpers.generateId();
    const name = `Stock item ${String(n).padStart(3, '0')}`;
    rows.push({ id, organization_id: t.organization.id, name, barcode: `600${String(n).padStart(6, '0')}`, is_active: 1, created_at: helpers.now(), updated_at: helpers.now() });
    batches.push({
      id: helpers.generateId(), branch_id: t.branch.id, product_id: id, batch_number: `B${n}`, expiry_date: '2099-12-31',
      quantity_in_stock: 50, cost_price: 5, selling_price: 10, is_active: 1, created_at: helpers.now(), updated_at: helpers.now(),
    });
    products[name] = id;
  }
  for (let n = 0; n < rows.length; n += 40) {
    await t.db('products').insert(rows.slice(n, n + 40));
    await t.db('inventory').insert(batches.slice(n, n + 40));
  }

  // Zinc: the last by name, with an extra barcode and two batches (FEFO)
  const zinc = await t.createProduct({ name: 'Zinc sulphate' });
  await t.db('products').where('id', zinc.id).update({ generic_name: 'Zinc', barcode: '5000001' });
  await t.db('product_barcodes').insert({ id: helpers.generateId(), product_id: zinc.id, barcode: 'ALT-777', created_at: helpers.now() });
  await t.createBatch(zinc, { batch_number: 'Z-LATE', expiry_date: '2099-12-31', quantity: 5 });
  await t.createBatch(zinc, { batch_number: 'Z-SOON', expiry_date: '2098-01-31', quantity: 4 });
  products.zinc = zinc.id;

  // Not sellable: out of stock, only expired, inactive
  const empty = await t.createProduct({ name: 'Aaa empty' });
  await t.createBatch(empty, { quantity: 0 });
  const expired = await t.createProduct({ name: 'Aaa expired' });
  await t.createBatch(expired, { expiry_date: '2020-01-01' });
  const inactive = await t.createProduct({ name: 'Aaa inactive' });
  await t.createBatch(inactive);
  await t.db('products').where('id', inactive.id).update({ is_active: 0 });

  // Best sellers this month: item 120 (5 units), Zinc (3), item 090 (1)
  for (const [productId, quantity] of [[products['Stock item 120'], 5], [products.zinc, 3], [products['Stock item 090'], 1]]) {
    const batch = await t.db('inventory').where({ product_id: productId }).orderBy('expiry_date').first();
    const { status, body } = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: productId, batch_number: batch.batch_number, quantity }] },
    });
    assert.equal(status, 201, JSON.stringify(body));
  }
});

after(async () => {
  await t?.close();
});

async function pos(query = '', { as = 'cashier' } = {}) {
  const response = await t.request('GET', `/sales/pos-products${query}`, { as });
  assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 300));
  return response.body.data;
}

describe('The till product list', () => {
  it('opens on the 20 best sellers of the last 30 days, then by name', async () => {
    const list = await pos();
    assert.equal(list.length, 20);
    assert.deepEqual(list.slice(0, 3).map((p) => p.name), ['Stock item 120', 'Zinc sulphate', 'Stock item 090']);
    assert.equal(list[3].name, 'Stock item 000');
    assert.ok(!list.some((p) => p.name.startsWith('Aaa')), 'only sellable products');
  });

  it('searches every product on the server, by name', async () => {
    const list = await pos('?search=sulph');
    assert.deepEqual(list.map((p) => p.name), ['Zinc sulphate']);
    // Its batches, soonest expiry first, with prices but no cost for a cashier
    assert.deepEqual(list[0].batches.map((b) => b.batch_number), ['Z-SOON', 'Z-LATE']);
    assert.equal(list[0].stock, 6); // 5 + 4, less the 3 sold from the soonest batch
    assert.equal(list[0].batches[0].cost_price, undefined);

    const many = await pos('?search=Stock item&limit=100');
    assert.equal(many.length, 100);
    assert.equal(many[0].name, 'Stock item 000');
    assert.deepEqual(await pos('?search=Aaa'), []);
  });

  it('finds a product by its barcode or one of its extra barcodes', async () => {
    assert.deepEqual((await pos('?barcode=600000125')).map((p) => p.name), ['Stock item 125']);
    assert.deepEqual((await pos('?barcode=ALT-777')).map((p) => p.name), ['Zinc sulphate']);
    assert.deepEqual(await pos('?barcode=NO-SUCH-CODE'), []);
  });

  it('refreshes the products of a cart by id', async () => {
    const list = await pos(`?ids=${products.zinc},${products['Stock item 129']}`);
    assert.deepEqual(list.map((p) => p.name), ['Stock item 129', 'Zinc sulphate']);
  });

  it('gives cost prices only to users who may see stock at cost', async () => {
    const [zinc] = await pos('?barcode=5000001', { as: 'admin' });
    assert.equal(zinc.batches[0].cost_price, 5);
  });
});

describe('The products barcode lookup', () => {
  it("matches a product's extra barcodes too", async () => {
    const { body } = await t.request('GET', '/products?barcode=ALT-777&status=active');
    assert.deepEqual(body.data.map((p) => p.name), ['Zinc sulphate']);
  });
});
