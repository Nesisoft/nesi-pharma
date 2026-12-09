/**
 * The Branches report (cloud phase 4 step 2, services/branchesReport.js):
 * every active branch side by side, each row equal to what that branch's own
 * reports show, the totals their sum, for users who may see every branch.
 * (A branch's PCs, on the cloud, are tested in branchJoin.test.js.)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

let t;
let helpers;
let home;
let other;

async function sellAndRefund(branch, product, batch) {
  // A sale and its refund are made in the seller's own branch: the admin
  // works in this branch while making them
  await t.db('users').where('id', t.users.admin.id).update({ branch_id: branch.id });
  try {
    const sale = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 3 }] },
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    const items = await t.db('sale_items').where('sale_id', sale.body.data.id);
    const refund = await t.request('POST', '/returns', {
      body: { sale_id: sale.body.data.id, refund_method: 'cash', items: [{ sale_item_id: items[0].id, quantity_returned: 1 }] },
    });
    assert.equal(refund.status, 201, JSON.stringify(refund.body));
  } finally {
    await t.db('users').where('id', t.users.admin.id).update({ branch_id: home.id });
  }
}

before(async () => {
  t = await startTestServer({ roles: ['admin', 'pharmacist'] });
  helpers = await import('../src/utils/helpers.js');
  home = t.branch;
  other = { id: helpers.generateId(), organization_id: t.organization.id, name: 'Kumasi', code: 'KSI', is_main: 0, is_active: 1, created_at: helpers.now() };
  await t.db('branches').insert(other);
  // A closed branch isn't listed
  await t.db('branches').insert({ id: helpers.generateId(), organization_id: t.organization.id, name: 'Closed', is_main: 0, is_active: 0, created_at: helpers.now() });

  const product = await t.createProduct({ name: 'Paracetamol' });
  await t.db('products').where('id', product.id).update({ reorder_level: 20 });
  // Home: a little (low stock); Kumasi: plenty, and a second product it has run out of
  const homeBatch = await t.createBatch(product, { quantity: 12, selling_price: 4, cost_price: 2 });
  const otherBatch = await t.createBatch(product, { quantity: 80, selling_price: 5, cost_price: 2 });
  await t.db('inventory').where('id', otherBatch.id).update({ branch_id: other.id });
  const syrup = await t.createProduct({ name: 'Syrup' });
  await t.db('products').where('id', syrup.id).update({ reorder_level: 5 });
  const emptied = await t.createBatch(syrup, { quantity: 0, selling_price: 9, cost_price: 6 });
  await t.db('inventory').where('id', emptied.id).update({ branch_id: other.id });

  await sellAndRefund(home, product, homeBatch);
  await sellAndRefund(other, product, otherBatch);
  await sellAndRefund(other, product, otherBatch);

  const stamp = new Date().toISOString();
  await t.db('cash_sessions').insert({
    id: helpers.generateId(),
    session_number: 'CS-KSI-OPEN',
    branch_id: other.id,
    user_id: t.users.pharmacist.id,
    opening_balance: 0,
    status: 'open',
    opened_at: stamp,
    created_at: stamp,
    updated_at: stamp,
  });
});

after(async () => {
  await t?.close();
});

const get = async (path, as) => {
  const { status, body } = await t.request('GET', path, { as });
  assert.equal(status, 200, `GET ${path}: ${JSON.stringify(body).slice(0, 300)}`);
  return body.data;
};

describe('The Branches report', () => {
  it("lists each active branch with its own reports' figures, and adds them up", async () => {
    const report = await get('/reports/branches?period=today');
    assert.deepEqual(
      report.branches.map((row) => row.name),
      [home.name, 'Kumasi'].sort()
    );
    assert.equal(report.quietAfterMinutes, 60);

    for (const row of report.branches) {
      const summary = await get(`/reports/sales-summary?period=today&branch_id=${row.id}`);
      assert.equal(row.sales.transactions, summary.totalTransactions, row.name);
      assert.equal(row.sales.grossSales, summary.totalRevenue, row.name);
      assert.equal(row.sales.refunds, summary.totalRefunds, row.name);
      assert.equal(row.sales.netSales, summary.netRevenue, row.name);
      const profit = await get(`/reports/profit-margin?period=today&branch_id=${row.id}`);
      assert.equal(row.sales.profit, profit.grossProfit, row.name);
      const value = await get(`/reports/inventory-value?branch_id=${row.id}`);
      assert.equal(row.stock.retailValue, value.totalRetailValue, row.name);
      assert.equal(row.stock.costValue, value.totalCostValue, row.name);
      const dashboard = await get(`/reports/dashboard-stats?branch_id=${row.id}`);
      assert.equal(row.stock.lowStock, dashboard.lowStock, row.name);
      assert.equal(row.stock.outOfStock, dashboard.outOfStock, row.name);
      // Off the cloud there's no record of PCs
      assert.equal(row.pcs, null);
    }

    const [kumasi] = report.branches.filter((row) => row.id === other.id);
    const [mine] = report.branches.filter((row) => row.id === home.id);
    assert.equal(kumasi.sales.transactions, 2);
    assert.equal(mine.sales.transactions, 1);
    assert.equal(kumasi.openTills, 1);
    assert.equal(mine.openTills, 0);
    assert.equal(mine.stock.lowStock, 1, 'Paracetamol is low at home');
    assert.equal(kumasi.stock.lowStock, 0);
    assert.equal(kumasi.stock.outOfStock, 1, 'Syrup ran out at Kumasi');

    const sum = (pick) => report.branches.reduce((total, row) => total + pick(row), 0);
    const cents = (value) => Math.round(value * 100);
    assert.equal(report.totals.sales.transactions, 3);
    assert.equal(cents(report.totals.sales.grossSales), cents(sum((row) => row.sales.grossSales)));
    assert.equal(cents(report.totals.sales.refunds), cents(sum((row) => row.sales.refunds)));
    assert.equal(cents(report.totals.sales.netSales), cents(sum((row) => row.sales.netSales)));
    assert.equal(cents(report.totals.stock.retailValue), cents(sum((row) => row.stock.retailValue)));
    assert.equal(report.totals.stock.lowStock + report.totals.stock.outOfStock, 2);
    assert.equal(report.totals.openTills, 1);
  });

  it('is for users who may see every branch, and leaves profit to those who may see it', async () => {
    const refused = await t.request('GET', '/reports/branches', { as: 'pharmacist' });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    try {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
      const report = await get('/reports/branches?period=today', 'pharmacist');
      assert.equal(report.branches.length, 2);
      for (const row of [...report.branches, report.totals]) {
        assert.ok(!('profit' in row.sales) && !('profitMargin' in row.sales), JSON.stringify(row.sales));
        assert.ok('netSales' in row.sales);
      }
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
    }
  });

  it('refuses an unknown period', async () => {
    const { status, body } = await t.request('GET', '/reports/branches?period=decade');
    assert.equal(status, 400, JSON.stringify(body));
  });
});
