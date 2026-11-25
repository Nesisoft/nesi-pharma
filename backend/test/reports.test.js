// Local days are the PC's days: run in a zone that is not UTC, so a sale at
// 00:30 local time is stored on the previous UTC day. Set in code: a TZ set
// in the environment from Git Bash is not honoured by Node on Windows.
process.env.TZ = 'Africa/Lagos';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

const ROLES = ['admin', 'cashier', 'pharmacist', 'technician', 'inventory_manager', 'accountant'];

let t;
let helpers;

before(async () => {
  t = await startTestServer({ roles: ROLES });
  helpers = await import('../src/utils/helpers.js');
});

after(async () => {
  await t?.close();
});

// A local time `daysAgo` days before today at hours:minutes, as stored (UTC ISO)
function localAt(daysAgo, hours, minutes = 0) {
  const date = new Date();
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo, hours, minutes).toISOString();
}

// Each scenario gets its own branch, so its figures stand alone
async function makeBranch(name, organizationId = t.organization.id) {
  const branch = { id: helpers.generateId(), organization_id: organizationId, name, is_main: 0, created_at: helpers.now() };
  await t.db('branches').insert(branch);
  return branch;
}

async function stock(branch, { name, cost = 5, price = 10, quantity = 100, categoryId } = {}) {
  const product = await t.createProduct({ name });
  if (categoryId) await t.db('products').where('id', product.id).update({ category_id: categoryId });
  const batch = await t.createBatch(product, { quantity, cost_price: cost, selling_price: price });
  await t.db('inventory').where('id', batch.id).update({ branch_id: branch.id });
  return { product, batch };
}

// lines: [[item, quantity, lineDiscount?]]. A sale always goes to the
// seller's own branch, so the admin is moved to `branch` while selling.
async function sell(branch, lines, { at, discount, payments } = {}) {
  await t.db('users').where('id', t.users.admin.id).update({ branch_id: branch.id });
  try {
    return await sellInOwnBranch(lines, { at, discount, payments });
  } finally {
    await t.db('users').where('id', t.users.admin.id).update({ branch_id: t.branch.id });
  }
}

async function sellInOwnBranch(lines, { at, discount, payments }) {
  const body = {
    payment_method: 'Cash',
    items: lines.map(([item, quantity, lineDiscount]) => ({
      product_id: item.product.id,
      batch_number: item.batch.batch_number,
      quantity,
      discount_amount: lineDiscount,
    })),
  };
  if (discount) body.discount_amount = discount;
  if (payments) body.payments = payments;
  const { status, body: response } = await t.request('POST', '/sales', { body });
  assert.equal(status, 201, JSON.stringify(response));
  if (at) await t.db('sales').where('id', response.data.id).update({ sale_date: at });
  return { sale: response.data, items: await t.db('sale_items').where('sale_id', response.data.id) };
}

// lines: [[item, quantity]]
async function refund(sold, lines, { at, method = 'cash', restore = true } = {}) {
  const { status, body } = await t.request('POST', '/returns', {
    body: {
      sale_id: sold.sale.id,
      refund_method: method,
      ...(await t.storeCreditCustomer(method)),
      items: lines.map(([item, quantity]) => ({
        sale_item_id: sold.items.find((line) => line.batch_number === item.batch.batch_number).id,
        quantity_returned: quantity,
        restore_inventory: restore,
      })),
    },
  });
  assert.equal(status, 201, JSON.stringify(body));
  if (at) await t.db('returns').where('id', body.data.id).update({ return_date: at });
  return body.data;
}

// A sale written straight into the table, the way older versions and the
// /sync import could leave one (no sale_payments rows)
async function legacySale(branch, fields) {
  const total = fields.total_amount;
  await t.db('sales').insert(t.storedMoney('sales', {
    id: helpers.generateId(),
    branch_id: branch.id,
    sale_number: `OLD-${Math.random().toString(36).slice(2, 8)}`,
    sale_date: localAt(0, 9),
    subtotal: total,
    discount_amount: 0,
    tax_amount: 0,
    refund_total: 0,
    net_amount: total,
    created_by: t.users.admin.id,
    created_at: helpers.now(),
    updated_at: helpers.now(),
    ...fields,
  }));
}

async function get(path, { branch, as = 'admin', status = 200 } = {}) {
  const separator = path.includes('?') ? '&' : '?';
  const url = `/reports/${path}${branch ? `${separator}branch_id=${branch.id}` : ''}`;
  const response = await t.request('GET', url, { as });
  assert.equal(response.status, status, `${as} GET ${url}: ${JSON.stringify(response.body)}`);
  return status === 200 ? response.body.data : response.body;
}

describe('Report totals with refunds', () => {
  let branch;
  let para;

  before(async () => {
    // S1: 2 x 10 (cost 5), 1 refunded; S2: 1 x 10; S3: 1 x 10, fully refunded
    branch = await makeBranch('Refunds');
    para = await stock(branch, { name: 'Paracetamol', cost: 5, price: 10 });
    const s1 = await sell(branch, [[para, 2]], { at: localAt(0, 9) });
    await sell(branch, [[para, 1]], { at: localAt(0, 9, 30) });
    const s3 = await sell(branch, [[para, 1]], { at: localAt(0, 10) });
    await refund(s1, [[para, 1]], { at: localAt(0, 11) });
    await refund(s3, [[para, 1]], { at: localAt(0, 12), method: 'store_credit' });
  });

  it('keeps refunded sales in gross sales and shows the refunds', async () => {
    const summary = await get('sales-summary?period=today', { branch });
    assert.equal(summary.totalRevenue, 40);
    assert.equal(summary.totalRefunds, 20);
    assert.equal(summary.refundCount, 2);
    assert.equal(summary.netRevenue, 20);
    assert.equal(summary.totalTransactions, 3);
    assert.equal(summary.averageTransaction, 13.33);
    assert.equal(summary.itemsSold, 2);
    assert.deepEqual(summary.paymentBreakdown, { Cash: { amount: 40, count: 3 } });
    assert.equal(summary.dailyTrend.length, 1);
    assert.equal(summary.dailyTrend[0].revenue, 20);
  });

  it('takes restocked returns off the cost', async () => {
    const analysis = await get('profit-analysis?period=today', { branch });
    assert.equal(analysis.totalRevenue, 40);
    assert.equal(analysis.totalRefunds, 20);
    assert.equal(analysis.netRevenue, 20);
    assert.equal(analysis.totalCost, 10);
    assert.equal(analysis.grossProfit, 10);
    assert.equal(analysis.profitMargin, '50.0');
    assert.equal(analysis.transactions, 3);
    assert.equal(analysis.itemsSold, 2);

    const marginReport = await get('profit-margin?period=today', { branch });
    assert.deepEqual(marginReport, {
      totalRevenue: 40,
      totalRefunds: 20,
      netRevenue: 20,
      totalCost: 10,
      grossProfit: 10,
      profitMargin: '50.00',
    });
  });

  it('gives the same figures per day, per product and per category', async () => {
    const [day] = await get('daily-trend?days=1', { branch });
    assert.equal(day.grossSales, 40);
    assert.equal(day.refunds, 20);
    assert.equal(day.revenue, 20);
    assert.equal(day.profit, 10);
    assert.equal(day.transactions, 3);

    const [top] = await get('top-products?period=today', { branch });
    assert.equal(top.name, 'Paracetamol');
    assert.equal(top.quantity, 2);
    assert.equal(top.grossSales, 40);
    assert.equal(top.refunds, 20);
    assert.equal(top.revenue, 20);
    assert.equal(top.cost, 10);
    assert.equal(top.profit, 10);

    const performance = await get('product-performance?period=today', { branch });
    assert.equal(performance.products[0].revenue, 20);
    assert.equal(performance.summary.netRevenue, 20);
    assert.equal(performance.summary.totalProfit, 10);

    const byCategory = await get('sales-by-category?period=today', { branch });
    assert.equal(byCategory.categories.length, 1);
    assert.equal(byCategory.categories[0].revenue, 20);
    assert.equal(byCategory.categories[0].profit, 10);
    assert.equal(byCategory.categories[0].revenuePercentage, '100.0');
    assert.equal(byCategory.totalRevenue, 40);
    assert.equal(byCategory.netRevenue, 20);

    // The pie shares gross sales, so it never goes negative
    assert.deepEqual(await get('category-breakdown?period=today', { branch }), [
      { name: 'Uncategorized', value: 40, quantity: 4, percentage: '100.0' },
    ]);

    const comparison = await get('period-comparison?period=today', { branch });
    assert.equal(comparison.period1.netRevenue, 20);
    assert.equal(comparison.period1.profit, 10);
    assert.equal(comparison.period1.transactions, 3);
  });

  it('counts refunded sales on the dashboard and lists them', async () => {
    const stats = await get('dashboard-stats', { branch });
    assert.equal(stats.todaySales, 20);
    assert.equal(stats.todayGrossSales, 40);
    assert.equal(stats.todayRefunds, 20);
    assert.equal(stats.recentSales.length, 3);
    assert.deepEqual(
      stats.recentSales.map((sale) => sale.status).sort(),
      ['completed', 'partially_refunded', 'refunded']
    );
  });

  it('puts sales in their local hour', async () => {
    const hours = await get('sales-by-hour?period=today', { branch });
    assert.equal(hours.length, 24);
    assert.deepEqual(hours[9], { hour: 9, label: '09:00', transactions: 2, revenue: 30 });
    assert.deepEqual(hours[10], { hour: 10, label: '10:00', transactions: 1, revenue: 10 });
  });

  it('does not list a product sold in a partly refunded sale as dead stock', async () => {
    const dead = await get('dead-stock?days=30', { branch });
    assert.equal(dead.products.length, 0);
  });
});

describe('A refund on a later day', () => {
  let branch;

  before(async () => {
    branch = await makeBranch('Later refund');
    const ibu = await stock(branch, { name: 'Ibuprofen', cost: 4, price: 10 });
    const sold = await sell(branch, [[ibu, 2]], { at: localAt(1, 15) });
    await refund(sold, [[ibu, 1]], { at: localAt(0, 8) });
  });

  it('leaves the day of the sale as it was', async () => {
    const yesterday = await get('profit-analysis?period=yesterday', { branch });
    assert.equal(yesterday.totalRevenue, 20);
    assert.equal(yesterday.totalRefunds, 0);
    assert.equal(yesterday.netRevenue, 20);
    assert.equal(yesterday.transactions, 1);
    assert.equal(yesterday.totalCost, 8);
    assert.equal(yesterday.grossProfit, 12);
  });

  it('shows a day with only a refund as negative', async () => {
    const today = await get('profit-analysis?period=today', { branch });
    assert.equal(today.totalRevenue, 0);
    assert.equal(today.transactions, 0);
    assert.equal(today.totalRefunds, 10);
    assert.equal(today.refundCount, 1);
    assert.equal(today.netRevenue, -10);
    assert.equal(today.totalCost, -4);
    assert.equal(today.grossProfit, -6);
    assert.equal(today.profitMargin, null);

    const summary = await get('sales-summary?period=today', { branch });
    assert.equal(summary.totalRevenue, 0);
    assert.equal(summary.netRevenue, -10);
    assert.deepEqual(summary.paymentBreakdown, {});

    const trend = await get('daily-trend?days=2', { branch });
    assert.deepEqual(
      trend.map(({ grossSales, refunds, revenue, profit, transactions }) => ({ grossSales, refunds, revenue, profit, transactions })),
      [
        { grossSales: 20, refunds: 0, revenue: 20, profit: 12, transactions: 1 },
        { grossSales: 0, refunds: 10, revenue: -10, profit: -6, transactions: 0 },
      ]
    );

    assert.equal((await get('dashboard-stats', { branch })).todaySales, -10);
  });

  it('keeps share charts at zero or more', async () => {
    assert.deepEqual(await get('category-breakdown?period=today', { branch }), []);
    const byCategory = await get('sales-by-category?period=today', { branch });
    assert.equal(byCategory.categories.length, 1);
    assert.equal(byCategory.categories[0].grossSales, 0);
    assert.equal(byCategory.categories[0].revenue, -10);
    assert.equal(byCategory.categories[0].revenuePercentage, '0.0');
    assert.deepEqual(await get('top-products?period=today', { branch }), []);
  });

  it('counts a refund made the same day once', async () => {
    const same = await makeBranch('Same-day refund');
    const item = await stock(same, { cost: 4, price: 10 });
    const sold = await sell(same, [[item, 2]], { at: localAt(0, 9) });
    await refund(sold, [[item, 1]], { at: localAt(0, 10) });
    const today = await get('sales-summary?period=today', { branch: same });
    assert.equal(today.totalRevenue, 20);
    assert.equal(today.totalRefunds, 10);
    assert.equal(today.netRevenue, 10);
  });

  it('keeps the cost of returned units that were not restocked', async () => {
    const other = await makeBranch('Not restocked');
    const item = await stock(other, { cost: 6, price: 10 });
    const sold = await sell(other, [[item, 1]], { at: localAt(0, 9) });
    await refund(sold, [[item, 1]], { at: localAt(0, 10), restore: false });
    const today = await get('profit-analysis?period=today', { branch: other });
    assert.equal(today.netRevenue, 0);
    assert.equal(today.totalCost, 6);
    assert.equal(today.grossProfit, -6);
  });
});

describe('Discounts', () => {
  let branch;

  before(async () => {
    // A: 2 x 10 (cost 5) with a cart discount of 2 -> 18; B: 1 x 10 with a line discount of 1 -> 9
    branch = await makeBranch('Discounts');
    const a = await stock(branch, { name: 'Amoxicillin', cost: 5, price: 10 });
    const b = await stock(branch, { name: 'Bisacodyl', cost: 5, price: 10 });
    await sell(branch, [[a, 2]], { discount: 2, at: localAt(0, 9) });
    await sell(branch, [[b, 1, 1]], { at: localAt(0, 9) });
    // The batch cost changes after the sale: the sale keeps its cost
    await t.db('inventory').where('id', a.batch.id).update({ cost_price: 9 });
  });

  it('agrees across every report', async () => {
    const analysis = await get('profit-analysis?period=today', { branch });
    assert.equal(analysis.netRevenue, 27);
    assert.equal(analysis.totalCost, 15);
    assert.equal(analysis.grossProfit, 12);
    assert.equal(analysis.profitMargin, '44.4');

    const marginReport = await get('profit-margin?period=today', { branch });
    assert.equal(marginReport.netRevenue, 27);
    assert.equal(marginReport.grossProfit, 12);
    assert.equal(marginReport.profitMargin, '44.44');

    const top = await get('top-products?period=today', { branch });
    const byName = Object.fromEntries(top.map((product) => [product.name, product]));
    assert.equal(byName.Amoxicillin.revenue, 18);
    assert.equal(byName.Amoxicillin.profit, 8);
    assert.equal(byName.Bisacodyl.revenue, 9);
    assert.equal(byName.Bisacodyl.profit, 4);

    const byCategory = await get('sales-by-category?period=today', { branch });
    assert.equal(byCategory.netRevenue, 27);
    assert.equal(byCategory.totalProfit, 12);

    const performance = await get('product-performance?period=today', { branch });
    assert.equal(performance.summary.netRevenue, 27);
    assert.equal(performance.summary.totalProfit, 12);
    assert.equal(performance.summary.avgProfitMargin, '44.4');
    assert.equal(performance.products.reduce((sum, product) => sum + product.revenue, 0), 27);
  });

  it('spreads refunds the way they were paid, so products add up to the sale', async () => {
    // 3 x 10 with a cart discount of 1 (total 29), returned one unit at a time:
    // 9.67 + 9.67 + the last return's 9.66
    const other = await makeBranch('Discounted returns');
    const item = await stock(other, { name: 'Cetirizine', cost: 5, price: 10 });
    const sold = await sell(other, [[item, 3]], { discount: 1, at: localAt(0, 9) });
    for (let i = 0; i < 3; i += 1) {
      await refund(sold, [[item, 1]], { at: localAt(0, 10) });
    }

    const summary = await get('sales-summary?period=today', { branch: other });
    assert.equal(summary.totalRevenue, 29);
    assert.equal(summary.totalRefunds, 29);
    assert.equal(summary.netRevenue, 0);

    const [product] = await get('product-performance?period=today', { branch: other }).then((data) => data.products);
    assert.equal(product.grossSales, 29);
    assert.equal(product.refunds, 29);
    assert.equal(product.revenue, 0);
    assert.equal(product.profit, 0);
  });
});

describe('Sales by category', () => {
  async function category(name) {
    const row = {
      id: helpers.generateId(),
      organization_id: t.organization.id,
      name,
      is_active: 1,
      created_at: helpers.now(),
      updated_at: helpers.now(),
    };
    await t.db('product_categories').insert(row);
    return row;
  }

  it('counts a sale once per category, however many of its products it holds', async () => {
    const branch = await makeBranch('Category counts');
    const analgesics = await category('Analgesics');
    const antibiotics = await category('Antibiotics');
    const para = await stock(branch, { name: 'Paracetamol', price: 10, categoryId: analgesics.id });
    const ibu = await stock(branch, { name: 'Ibuprofen', price: 10, categoryId: analgesics.id });
    const amox = await stock(branch, { name: 'Amoxicillin', price: 10, categoryId: antibiotics.id });
    const plasters = await stock(branch, { name: 'Plasters', price: 5 });
    // Sale 1 holds two analgesics and an antibiotic; sale 2 one analgesic and plasters
    await sell(branch, [[para, 1], [ibu, 1], [amox, 1]], { at: localAt(0, 9) });
    await sell(branch, [[para, 2], [plasters, 1]], { at: localAt(0, 10) });

    const byCategory = await get('sales-by-category?period=today', { branch });
    assert.deepEqual(
      byCategory.categories.map(({ category: name, grossSales, quantity, transactionCount }) => ({
        name,
        grossSales,
        quantity,
        transactionCount,
      })),
      [
        { name: 'Analgesics', grossSales: 40, quantity: 4, transactionCount: 2 },
        { name: 'Antibiotics', grossSales: 10, quantity: 1, transactionCount: 1 },
        { name: 'Uncategorized', grossSales: 5, quantity: 1, transactionCount: 1 },
      ]
    );
    assert.equal(byCategory.totalRevenue, 55);
    assert.equal(byCategory.totalCategories, 3);
  });
});

describe('Money sums', () => {
  it('rounds float sums to the cent', async () => {
    const branch = await makeBranch('Floats');
    const a = await stock(branch, { cost: 0.05, price: 0.1 });
    const b = await stock(branch, { cost: 0.05, price: 0.2 });
    await sell(branch, [[a, 1]], { at: localAt(0, 9) });
    await sell(branch, [[b, 1]], { at: localAt(0, 9) });

    const summary = await get('sales-summary?period=today', { branch });
    assert.equal(summary.totalRevenue, 0.3);
    assert.equal(summary.averageTransaction, 0.15);
    const analysis = await get('profit-analysis?period=today', { branch });
    assert.equal(analysis.grossProfit, 0.2);
    assert.equal(analysis.totalCost, 0.1);
  });
});

describe('Payment methods', () => {
  it('splits tenders from sale_payments and reads older sales without them', async () => {
    const branch = await makeBranch('Payments');
    const item = await stock(branch, { price: 10 });
    await sell(branch, [[item, 2]], {
      at: localAt(0, 9),
      payments: [{ method: 'Cash', amount: 5 }, { method: 'Card', amount: 15 }],
    });
    await sell(branch, [[item, 1]], { at: localAt(0, 9), payments: [{ method: 'Mobile Money', amount: 10 }] });
    // Older rows: a lowercase cash sale with an odd status, an old split
    // sale whose cash part is the amount tendered, and a status that is not
    // a sale at all
    await legacySale(branch, { total_amount: 7, payment_method: 'cash', status: 'Completed' });
    await legacySale(branch, {
      total_amount: 30,
      payment_method: 'Mixed (Cash, Mobile Money)',
      is_mixed_payment: 1,
      amount_tendered: 12,
      status: 'completed',
    });
    await legacySale(branch, { total_amount: 100, payment_method: 'Cash', status: 'voided' });

    const summary = await get('sales-summary?period=today', { branch });
    assert.equal(summary.totalRevenue, 67);
    assert.equal(summary.totalTransactions, 4);
    assert.deepEqual(summary.paymentBreakdown, {
      Cash: { amount: 24, count: 3 },
      Card: { amount: 15, count: 1 },
      'Mobile Money': { amount: 28, count: 2 },
    });
  });
});

describe('Periods', () => {
  it('compares the last 7 days with the 7 days before', async () => {
    const branch = await makeBranch('Growth');
    const cheap = await stock(branch, { cost: 0.5, price: 1 });
    const dear = await stock(branch, { cost: 2, price: 10 });
    await sell(branch, [[cheap, 1]], { at: localAt(2, 10) });
    // The day just before the 7-day window
    await sell(branch, [[dear, 1]], { at: localAt(7, 10) });

    const week = await get('sales-summary?period=week', { branch });
    assert.equal(week.totalTransactions, 1);
    assert.equal(week.dailyTrend.length, 7);

    const analysis = await get('profit-analysis?period=week', { branch });
    assert.equal(analysis.days, 7);
    assert.equal(analysis.netRevenue, 1);
    assert.equal(analysis.avgDailyRevenue, 0.14);
    assert.equal(analysis.previous.netRevenue, 10);
    assert.equal(analysis.revenueGrowth, '-90.0');
    // Profit fell more than revenue: 0.50 against 8.00
    assert.equal(analysis.profitGrowth, '-93.8');

    const comparison = await get('period-comparison?period=week&compare_to=previous', { branch });
    assert.equal(comparison.period1.label, 'Last 7 Days');
    assert.equal(comparison.period2.label, 'Previous 7 Days');
    assert.equal(comparison.period1.netRevenue, 1);
    assert.equal(comparison.period2.netRevenue, 10);
    assert.equal(comparison.changes.revenue, '-90.0');
  });

  it('shows no change for steady sales, and nothing to compare with an empty period', async () => {
    const branch = await makeBranch('Steady');
    const item = await stock(branch, { cost: 5, price: 10, quantity: 100 });
    for (let daysAgo = 0; daysAgo < 14; daysAgo += 1) {
      await sell(branch, [[item, 1]], { at: localAt(daysAgo, 9) });
    }

    const week = await get('period-comparison?period=week', { branch });
    assert.equal(week.period1.netRevenue, 70);
    assert.equal(week.period2.netRevenue, 70);
    assert.equal(week.changes.revenue, '0.0');
    assert.equal(week.changes.transactions, '0.0');

    const month = await get('period-comparison?period=month', { branch });
    assert.equal(month.period1.netRevenue, 140);
    assert.equal(month.period2.netRevenue, 0);
    assert.equal(month.changes.revenue, null);

    const growth = await get('profit-analysis?period=week', { branch });
    assert.equal(growth.revenueGrowth, '0.0');
    assert.equal(growth.profitGrowth, '0.0');

    const lastYear = await get('period-comparison?period=week&compare_to=last_year', { branch });
    assert.equal(lastYear.period2.label, 'Same dates last year');
    assert.equal(lastYear.period2.netRevenue, 0);
  });

  it('uses local days, not UTC days', async () => {
    // Lagos is UTC+1: 00:30 today is 23:30 yesterday in UTC
    assert.equal(new Date(2026, 0, 15).getTimezoneOffset(), -60, 'process.env.TZ must be in effect');
    assert.match(localAt(0, 0, 30), /T23:30:00\.000Z$/);
    const branch = await makeBranch('Midnight');
    const item = await stock(branch, { cost: 5, price: 10 });
    await sell(branch, [[item, 1]], { at: localAt(0, 0, 30) });
    await sell(branch, [[item, 1]], { at: localAt(0, 0, 0) });
    await sell(branch, [[item, 1]], { at: localAt(1, 23, 30) });

    assert.equal((await get('sales-summary?period=today', { branch })).totalTransactions, 2);
    assert.equal((await get('sales-summary?period=yesterday', { branch })).totalTransactions, 1);
    assert.equal((await get('dashboard-stats', { branch })).todayTransactions, 2);

    const trend = await get('daily-trend?days=2', { branch });
    assert.deepEqual(trend.map((day) => day.transactions), [1, 2]);
    const today = new Date();
    assert.equal(trend[1].date, helpers.today());
    assert.equal(trend[1].date, `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`);

    const hours = await get('sales-by-hour?period=today', { branch });
    assert.equal(hours[0].transactions, 2);
    assert.equal(hours[23].transactions, 0);
  });

  it('includes 6 days ago and leaves out 7 days ago in "Last 7 Days"', async () => {
    const branch = await makeBranch('Week edges');
    const item = await stock(branch);
    await sell(branch, [[item, 1]], { at: localAt(6, 10) });
    await sell(branch, [[item, 1]], { at: localAt(7, 10) });
    await sell(branch, [[item, 1]], { at: localAt(29, 10) });
    await sell(branch, [[item, 1]], { at: localAt(30, 10) });
    assert.equal((await get('sales-summary?period=week', { branch })).totalTransactions, 1);
    assert.equal((await get('sales-summary?period=month', { branch })).totalTransactions, 3);
  });

  it('compares 29 February with 28 February last year, not with an empty day', async () => {
    const { localPeriod, previousWindow, sameWindowLastYear, windowDates } = await import('../src/services/reportPeriods.js');
    const lastYear = (period, now) => {
      const window = sameWindowLastYear(localPeriod(period, now));
      return { ...windowDates(window), days: window.days };
    };
    const at = (year, month, day) => new Date(year, month - 1, day, 12);

    // 29 Feb 2028 used to give 1 Mar 2027 to 28 Feb 2027 (end before start)
    assert.deepEqual(lastYear('today', at(2028, 2, 29)), { from: '2027-02-28', to: '2027-02-28', days: 1 });
    assert.deepEqual(lastYear('yesterday', at(2028, 3, 1)), { from: '2027-02-28', to: '2027-02-28', days: 1 });
    // The day before stays a whole day
    assert.deepEqual(lastYear('today', at(2028, 2, 28)), { from: '2027-02-28', to: '2027-02-28', days: 1 });
    assert.deepEqual(lastYear('today', at(2028, 3, 1)), { from: '2027-03-01', to: '2027-03-01', days: 1 });
    // A week starting on 29 Feb keeps all its days
    assert.deepEqual(lastYear('week', at(2028, 3, 6)), { from: '2027-02-28', to: '2027-03-06', days: 7 });
    // Into a leap year: 28 Feb 2029 against 28 Feb 2028
    assert.deepEqual(lastYear('today', at(2029, 2, 28)), { from: '2028-02-28', to: '2028-02-28', days: 1 });
    assert.deepEqual(lastYear('today', at(2026, 11, 11)), { from: '2025-11-11', to: '2025-11-11', days: 1 });

    // Last 12 Months on 29 Feb starts the day after 28 Feb last year
    assert.deepEqual(windowDates(localPeriod('year', at(2028, 2, 29))), { from: '2027-03-01', to: '2028-02-29' });
    assert.deepEqual(windowDates(localPeriod('year', at(2026, 11, 11))), { from: '2025-11-12', to: '2026-11-11' });
    assert.deepEqual(windowDates(previousWindow(localPeriod('today', at(2028, 3, 1)))), { from: '2028-02-29', to: '2028-02-29' });
  });

  it('refuses parameters it cannot use instead of failing', async () => {
    await get('daily-trend?days=100000', { status: 400 });
    await get('daily-trend?days=abc', { status: 400 });
    await get('dead-stock?days=abc', { status: 400 });
    await get('top-products?limit=0', { status: 400 });
    await get('sales-summary?period=fortnight', { status: 400 });
    await get('period-comparison?compare_to=nextweek', { status: 400 });
  });
});

describe('Who sees what', () => {
  let other;
  let foreign;

  before(async () => {
    // A sale in each user's own branch (the seeded branch)
    const item = await stock(t.branch, { name: 'Main product', cost: 5, price: 10 });
    await sell(t.branch, [[item, 1]], { at: localAt(0, 9) });

    other = await makeBranch('Second branch');
    const elsewhere = await stock(other, { cost: 5, price: 100 });
    await sell(other, [[elsewhere, 1]], { at: localAt(0, 9) });

    const organization = { id: helpers.generateId(), name: 'Another Pharmacy', created_at: helpers.now(), updated_at: helpers.now() };
    await t.db('organizations').insert(organization);
    foreign = await makeBranch('Another pharmacy', organization.id);
  });

  it('leaves cost and profit out without reports.view_financial', async () => {
    const [day] = await get('daily-trend?days=1', { as: 'technician' });
    assert.equal(day.revenue, 10);
    assert.equal('profit' in day, false);
    assert.equal('cost' in day, false);

    const [top] = await get('top-products?period=today', { as: 'technician' });
    assert.equal(top.revenue, 10);
    assert.equal('profit' in top, false);

    const byCategory = await get('sales-by-category?period=today', { as: 'technician' });
    assert.equal('profit' in byCategory.categories[0], false);
    assert.equal('totalProfit' in byCategory, false);

    const performance = await get('product-performance?period=today', { as: 'inventory_manager' });
    assert.equal('cost' in performance.products[0], false);
    assert.equal('profit' in performance.products[0], false);
    assert.equal('totalProfit' in performance.summary, false);
    assert.equal('totalCost' in performance.summary, false);

    const comparison = await get('period-comparison?period=today', { as: 'pharmacist' });
    assert.equal('profit' in comparison.period1, false);
    assert.equal('profit' in comparison.changes, false);

    await get('profit-margin?period=today', { as: 'pharmacist', status: 403 });
    await get('profit-analysis?period=today', { as: 'technician', status: 403 });
  });

  it('shows cost and profit with reports.view_financial', async () => {
    const [top] = await get('top-products?period=today', { as: 'accountant' });
    assert.equal(top.profit, 5);
    const comparison = await get('period-comparison?period=today', { as: 'accountant' });
    assert.equal(comparison.period1.profit, 5);
    assert.equal(comparison.changes.profit, null);
  });

  it('gives a cashier the stock figures of the dashboard but no takings', async () => {
    const stats = await get('dashboard-stats', { as: 'cashier' });
    assert.equal(stats.todaySales, null);
    assert.equal(stats.recentSales, null);
    assert.equal(typeof stats.lowStock, 'number');
    await get('sales-summary?period=today', { as: 'cashier', status: 403 });
  });

  it('keeps users to their own branch', async () => {
    assert.equal((await get('sales-summary?period=today', { as: 'pharmacist' })).totalRevenue, 10);
    await get(`sales-summary?period=today&branch_id=${other.id}`, { as: 'pharmacist', status: 403 });
    await t.request('GET', `/alerts/stock?branch_id=${other.id}`, { as: 'pharmacist' }).then(({ status }) => assert.equal(status, 403));

    // An admin may look at another branch of the same pharmacy, not another pharmacy's
    assert.equal((await get('sales-summary?period=today', { branch: other })).totalRevenue, 100);
    await get('sales-summary?period=today', { branch: foreign, status: 403 });
  });

  it('covers every branch of the pharmacy, and only those, for a user without a branch', async () => {
    const foreignItem = await stock(foreign, { price: 1000 });
    await t.db('inventory').where('id', foreignItem.batch.id).update({ branch_id: foreign.id });
    await t.db('sales').insert(t.storedMoney('sales', {
      id: helpers.generateId(),
      branch_id: foreign.id,
      sale_number: 'OTHER-1',
      sale_date: localAt(0, 9),
      subtotal: 1000,
      discount_amount: 0,
      tax_amount: 0,
      total_amount: 1000,
      payment_method: 'Cash',
      status: 'completed',
      refund_total: 0,
      net_amount: 1000,
      created_by: t.users.admin.id,
      created_at: helpers.now(),
      updated_at: helpers.now(),
    }));

    await t.db('users').where('id', t.users.accountant.id).update({ branch_id: null });
    try {
      const everywhere = await get('sales-summary?period=today', { as: 'accountant' });
      const branches = await t.db('branches').where('organization_id', t.organization.id).pluck('id');
      const expected = await t.db('sales')
        .whereIn('branch_id', branches)
        .where('sale_date', '>=', localAt(0, 0))
        .whereNot('status', 'voided')
        .sum('total_amount as total')
        .first();
      assert.equal(everywhere.totalRevenue, t.cedis(expected.total));
      assert.ok(everywhere.totalRevenue > 100 && everywhere.totalRevenue < 1000);
      const alerts = await t.request('GET', '/alerts/stock/summary', { as: 'accountant' });
      assert.equal(alerts.status, 200);
    } finally {
      await t.db('users').where('id', t.users.accountant.id).update({ branch_id: t.branch.id });
    }
  });

  it('no longer serves the old /reports/sales and /reports/inventory', async () => {
    await get('sales', { as: 'cashier', status: 404 });
    await get('inventory', { status: 404 });
  });
});
