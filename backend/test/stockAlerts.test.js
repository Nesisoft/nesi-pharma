import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';

// Low stock is judged per product on sellable stock: active batches that
// have not expired, added up. Reorder level 10 unless stated.
describe('Low stock per product', () => {
  let t;
  const products = {};

  async function product(name, batches, fields = {}) {
    const created = await t.createProduct({ name });
    if (Object.keys(fields).length) await t.db('products').where('id', created.id).update(fields);
    for (const batch of batches) {
      const row = await t.createBatch(created, { quantity: batch.quantity, expiry_date: batch.expiry_date, cost_price: 5 });
      if (batch.inactive) await t.db('inventory').where('id', row.id).update({ is_active: 0 });
    }
    products[name] = created;
    return created;
  }

  before(async () => {
    t = await startTestServer();
    await product('A split 3+50', [{ quantity: 3 }, { quantity: 50 }]);
    await product('B split 6+3', [{ quantity: 6 }, { quantity: 3 }]);
    await product('C 4', [{ quantity: 4 }]);
    await product('D only expired', [{ quantity: 50, expiry_date: daysFromToday(-1) }]);
    await product('E expired 2 + good 30', [{ quantity: 2, expiry_date: daysFromToday(-1) }, { quantity: 30 }]);
    await product('F inactive 50 + active 3', [{ quantity: 50, inactive: true }, { quantity: 3 }]);
    await product('G never stocked', []);
    await product('H 0+20', [{ quantity: 0 }, { quantity: 20 }]);
    await product('I deactivated product', [{ quantity: 1 }], { is_active: 0 });
    await product('J reorder 0, none left', [{ quantity: 0 }], { reorder_level: 0 });
    await product('K 2', [{ quantity: 2 }]);
    await product('L deleted product', [{ quantity: 1 }], { deleted_at: new Date().toISOString() });
    await product('M reorder 0, 5 left', [{ quantity: 5 }], { reorder_level: 0 });
    await product('N expires today 4', [{ quantity: 4, expiry_date: daysFromToday(0) }]);
  });

  after(async () => {
    await t?.close();
  });

  const names = (rows, key = 'name') => rows.map((row) => row[key]);

  it('lists each low product once, on its sellable stock', async () => {
    const { body } = await t.request('GET', '/reports/low-stock');
    assert.deepEqual(
      body.data.map((row) => [row.name, row.currentStock, row.status]),
      [
        ['K 2', 2, 'critical'],
        ['F inactive 50 + active 3', 3, 'low'],
        ['C 4', 4, 'low'],
        ['N expires today 4', 4, 'low'],
        ['B split 6+3', 9, 'low'],
      ]
    );
  });

  it('lists stocked products with nothing sellable as out of stock', async () => {
    const { body } = await t.request('GET', '/reports/out-of-stock');
    assert.deepEqual(names(body.data), ['D only expired', 'J reorder 0, none left']);
    assert.equal(body.data[0].expiredStock, 50);
  });

  it('counts products on the dashboard', async () => {
    const { body } = await t.request('GET', '/reports/dashboard-stats');
    assert.equal(body.data.lowStock, 5);
    assert.equal(body.data.outOfStock, 2);
    assert.deepEqual(names(body.data.lowStockItems), [
      'D only expired',
      'J reorder 0, none left',
      'K 2',
      'F inactive 50 + active 3',
      'C 4',
    ]);
    assert.equal(body.data.lowStockItems[2].status, 'critical');
  });

  it('gives the Low Stock Alerts page one row per product in its shape', async () => {
    const { body } = await t.request('GET', '/alerts/stock');
    const rows = body.data;
    assert.deepEqual(names(rows, 'product_name'), [
      'D only expired',
      'J reorder 0, none left',
      'K 2',
      'F inactive 50 + active 3',
      'C 4',
      'N expires today 4',
      'B split 6+3',
    ]);
    const k = rows.find((row) => row.product_name === 'K 2');
    assert.equal(k.stock_status, 'critical');
    assert.equal(k.current_stock, 2);
    assert.equal(k.reorder_level, 10);
    assert.equal(k.units_needed, 8);
    assert.equal(k.unit_cost, 5);
    assert.equal(k.restock_cost, 40);
    assert.equal(k.suggested_order, 18);
    assert.equal(k.estimated_cost, 90);
    assert.equal(k.batch_count, 1);
    const d = rows.find((row) => row.product_name === 'D only expired');
    assert.equal(d.expired_stock, 50);
    assert.equal(d.batch_count, 0);
    assert.equal(d.priority, 'Out of Stock');

    const critical = await t.request('GET', '/alerts/stock?status=critical');
    assert.deepEqual(names(critical.body.data, 'product_name'), ['K 2']);
    const low = await t.request('GET', '/alerts/stock?status=low');
    assert.equal(low.body.data.length, 4);
    const search = await t.request('GET', '/alerts/stock?search=split');
    assert.deepEqual(names(search.body.data, 'product_name'), ['B split 6+3']);
    const bad = await t.request('GET', '/alerts/stock?status=everything');
    assert.equal(bad.status, 400);
  });

  it('searches the alert pages without regard to case, a % typed as a plain character', async () => {
    const stock = await t.request('GET', '/alerts/stock?search=SPLIT');
    assert.deepEqual(names(stock.body.data, 'product_name'), ['B split 6+3']);
    const stockPercent = await t.request('GET', '/alerts/stock?search=%25');
    assert.deepEqual(stockPercent.body.data, []);

    const expiry = await t.request('GET', '/alerts/expiry?range=all&search=EXPIRED');
    assert.deepEqual([...new Set(names(expiry.body.data, 'product_name'))].sort(), ['D only expired', 'E expired 2 + good 30']);
    const expiryPercent = await t.request('GET', '/alerts/expiry?range=all&search=%25');
    assert.deepEqual(expiryPercent.body.data, []);
  });

  it('sums the alerts per status with their restock cost', async () => {
    const { body } = await t.request('GET', '/alerts/stock/summary');
    assert.deepEqual(body.data, {
      // D: 10 x 5; J: reorder level 0
      out_of_stock: { count: 2, restock_cost: 50 },
      // K: 8 x 5
      critical: { count: 1, restock_cost: 40 },
      // F 7, C 6, N 6, B 1 units at 5
      low: { count: 4, restock_cost: 100 },
      total: { count: 7, restock_cost: 190 },
    });
  });

  it('hides restock costs from users who cannot see cost prices', async () => {
    const summary = await t.request('GET', '/alerts/stock/summary', { as: 'cashier' });
    assert.equal(summary.status, 200);
    assert.equal(summary.body.data.total.count, 7);
    assert.equal(summary.body.data.total.restock_cost, null);
    const rows = await t.request('GET', '/alerts/stock', { as: 'cashier' });
    assert.equal(rows.body.data[0].unit_cost, null);
    assert.equal(rows.body.data[0].restock_cost, null);
    const report = await t.request('GET', '/reports/low-stock', { as: 'cashier' });
    assert.equal('costPrice' in report.body.data[0], false);
  });

  it('builds the reorder list per product', async () => {
    const { body } = await t.request('GET', '/alerts/stock/reorder-list');
    assert.equal(body.data.length, 7);
    const b = body.data.find((row) => row.product_name === 'B split 6+3');
    assert.equal(b.current_stock, 9);
    assert.equal(b.suggested_order, 11);
    assert.equal(b.estimated_cost, 55);
    assert.equal(b.priority, 'Low Stock');
  });

  it('judges /inventory/low-stock and the inventory list per product', async () => {
    const { body } = await t.request('GET', '/inventory/low-stock');
    assert.deepEqual(
      body.data.map((row) => [row.product_name, row.total_stock]),
      [
        ['D only expired', 0],
        ['J reorder 0, none left', 0],
        ['K 2', 2],
        ['F inactive 50 + active 3', 3],
        ['C 4', 4],
        ['N expires today 4', 4],
        ['B split 6+3', 9],
      ]
    );

    // A threshold replaces every product's reorder level
    const threshold = await t.request('GET', '/inventory/low-stock?threshold=5');
    assert.deepEqual(names(threshold.body.data, 'product_name').sort(), [
      'C 4',
      'D only expired',
      'F inactive 50 + active 3',
      'J reorder 0, none left',
      'K 2',
      'M reorder 0, 5 left',
      'N expires today 4',
    ]);

    const list = await t.request('GET', '/inventory?low_stock=true&limit=100');
    const listed = new Set(list.body.data.map((row) => row.product_name));
    assert.deepEqual([...listed].sort(), [
      'B split 6+3',
      'C 4',
      'D only expired',
      'F inactive 50 + active 3',
      'J reorder 0, none left',
      'K 2',
      'N expires today 4',
    ]);
    const bRows = list.body.data.filter((row) => row.product_name === 'B split 6+3');
    assert.equal(bRows.length, 2);
    assert.ok(bRows.every((row) => row.product_stock === 9 && row.product_stock_status === 'low'));

    const all = await t.request('GET', '/inventory?limit=100');
    const aRow = all.body.data.find((row) => row.product_name === 'A split 3+50' && row.quantity_in_stock === 3);
    assert.equal(aRow.product_stock, 53);
    assert.equal(aRow.product_stock_status, 'ok');
  });

  it('values expired stock separately', async () => {
    const { body } = await t.request('GET', '/reports/inventory-value');
    // Expired: D 50 + E 2 units at cost 5
    assert.equal(body.data.expiredUnits, 52);
    assert.equal(body.data.expiredCostValue, 260);
    // Sellable units in active batches with stock of active products, at cost 5
    const sellable = 53 + 9 + 4 + 30 + 3 + 20 + 2 + 5 + 4;
    assert.equal(body.data.totalUnits, sellable);
    assert.equal(body.data.totalCostValue, sellable * 5);
    // I (deactivated) and L (deleted product), 1 unit each, apart
    assert.equal(body.data.inactiveUnits, 2);
    assert.equal(body.data.inactiveCostValue, 10);
  });

  it('follows sales and deliveries', async () => {
    const item = await product('O 11', [{ quantity: 11 }]);
    const [batch] = await t.db('inventory').where('product_id', item.id);
    const listed = async () =>
      (await t.request('GET', '/alerts/stock')).body.data.some((row) => row.product_name === 'O 11');

    assert.equal(await listed(), false);
    const sale = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: item.id, batch_number: batch.batch_number, quantity: 1 }] },
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal(await listed(), true);
    await t.createBatch(item, { quantity: 20 });
    assert.equal(await listed(), false);
  });
});
