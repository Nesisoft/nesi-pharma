// Sales History (GET /sales, /sales/summary, /sales/:id): paging, receipt
// search, filters, who sees which sales, and totals by the reports rules.
// Local days are the PC's days: run in a zone that is not UTC (UTC+1), so a
// sale at 00:15 local time today is stored on yesterday's UTC date. Set in
// code: a TZ set in the environment from Git Bash is not honoured by Node on
// Windows.
process.env.TZ = 'Africa/Lagos';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, sqliteOnly } from './harness.js';

const ROLES = ['admin', 'cashier', 'pharmacist', 'technician', 'accountant'];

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

// A local day `daysAgo` days before today, as YYYY-MM-DD
function localDay(daysAgo) {
  const date = new Date();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

async function makeBranch(name, organizationId = t.organization.id) {
  const branch = { id: helpers.generateId(), organization_id: organizationId, name, is_main: 0, created_at: helpers.now() };
  await t.db('branches').insert(branch);
  return branch;
}

// Every seeded user works in `branch` from now on (each scenario has its own)
async function moveStaff(branch) {
  await t.db('users').update({ branch_id: branch.id });
}

async function stock(branch, { price = 10 } = {}) {
  const product = await t.createProduct();
  const batch = await t.createBatch(product, { quantity: 10000, selling_price: price });
  await t.db('inventory').where('id', batch.id).update({ branch_id: branch.id });
  return { product, batch };
}

async function sell(item, { as = 'admin', quantity = 1, payments, at, customerId, branch } = {}) {
  const body = {
    payment_method: payments ? payments[0].method : 'Cash',
    items: [{ product_id: item.product.id, batch_number: item.batch.batch_number, quantity }],
  };
  if (payments) body.payments = payments;
  if (customerId) body.customer_id = customerId;
  // A sale is always made in the seller's own branch (the till rule): the
  // seller works in `branch` for this sale
  const seller = t.users[as];
  const homeBranch = branch ? (await t.db('users').where('id', seller.id).first('branch_id')).branch_id : null;
  if (branch) await t.db('users').where('id', seller.id).update({ branch_id: branch.id });
  const { status, body: response } = await t.request('POST', '/sales', { as, body });
  if (branch) await t.db('users').where('id', seller.id).update({ branch_id: homeBranch });
  assert.equal(status, 201, JSON.stringify(response));
  if (at) await t.db('sales').where('id', response.data.id).update({ sale_date: at });
  return {
    ...response.data,
    items: await t.db('sale_items').where('sale_id', response.data.id),
  };
}

async function refund(sale, quantity, { as = 'admin', at } = {}) {
  const { status, body } = await t.request('POST', '/returns', {
    as,
    body: {
      sale_id: sale.id,
      refund_method: 'cash',
      items: [{ sale_item_id: sale.items[0].id, quantity_returned: quantity, restore_inventory: true }],
    },
  });
  assert.equal(status, 201, JSON.stringify(body));
  if (at) await t.db('returns').where('id', body.data.id).update({ return_date: at });
  return body.data;
}

async function get(path, { as = 'admin', status = 200 } = {}) {
  const response = await t.request('GET', path, { as });
  assert.equal(response.status, status, `${as} GET ${path}: ${JSON.stringify(response.body)}`);
  return response.body;
}

const numbers = (body) => body.data.map((sale) => sale.sale_number);

describe('Sales History list', () => {
  let branch;
  let item;
  const sales = [];

  before(async () => {
    branch = await makeBranch('History');
    await moveStaff(branch);
    item = await stock(branch);
    for (let i = 0; i < 105; i += 1) {
      sales.push(await sell(item, { quantity: 2 }));
    }
  });

  it('pages every sale, newest first, and finds an old receipt by its number', async () => {
    const first = await get('/sales?limit=500');
    assert.equal(first.limit, 100);
    assert.equal(first.page, 1);
    assert.equal(first.total, 105);
    assert.equal(first.data.length, 100);
    assert.equal(first.data[0].id, sales[104].id);

    const second = await get('/sales?limit=100&page=2');
    assert.deepEqual(numbers(second), sales.slice(0, 5).reverse().map((sale) => sale.sale_number));

    // The oldest receipt, long past the first page
    const oldest = sales[0].sale_number;
    const found = await get(`/sales?search=${oldest}`);
    assert.equal(found.total, 1);
    assert.equal(found.data[0].id, sales[0].id);

    // As typed on a keyboard: lower case, without the leading zeros
    const [prefix, year, number] = oldest.split('-');
    const typed = await get(`/sales?search=${prefix.toLowerCase()}-${year}-${Number(number)}`);
    assert.deepEqual(numbers(typed), [oldest]);

    // Just the number printed on the receipt
    const digits = await get(`/sales?search=${Number(sales[5].sale_number.split('-')[2])}`);
    assert.deepEqual(numbers(digits), [sales[5].sale_number]);

    // The year's receipts
    assert.equal((await get(`/sales?search=${prefix}-${year}`)).total, 105);
  });

  it('lists fully refunded sales too, with a status filter', async () => {
    await refund(sales[1], 2);
    await refund(sales[2], 1);

    const refunded = await get(`/sales?search=${sales[1].sale_number}`);
    assert.equal(refunded.data[0].status, 'refunded');
    assert.deepEqual(numbers(await get('/sales?status=refunded')), [sales[1].sale_number]);
    assert.deepEqual(numbers(await get('/sales?status=partially_refunded')), [sales[2].sale_number]);
    assert.equal((await get('/sales?status=completed,partially_refunded')).total, 104);
    assert.equal((await get('/sales?status=all')).total, 105);
    await get('/sales?status=lost', { status: 400 });
  });

  it('shows old sale numbers that were used twice side by side', { skip: sqliteOnly('a PostgreSQL database never had sales from before migration 023') }, async () => {
    // Databases from before 1.2.0 may hold two sales with one number
    const twin = {
      id: helpers.generateId(),
      branch_id: branch.id,
      sale_number: sales[3].sale_number,
      sale_date: '2020-03-01T10:00:00.000Z',
      subtotal: 5,
      discount_amount: 0,
      tax_amount: 0,
      total_amount: 5,
      refund_total: 0,
      net_amount: 5,
      payment_method: 'Cash',
      status: 'Completed',
      created_by: t.users.admin.id,
      created_at: '2020-03-01T10:00:00.000Z',
      updated_at: '2020-03-01T10:00:00.000Z',
    };
    await t.db('sales').insert(twin);

    const found = await get(`/sales?search=${sales[3].sale_number}`);
    assert.deepEqual(found.data.map((sale) => sale.id), [sales[3].id, twin.id]);
    // 'Completed' (an older spelling) is a completed sale
    assert.ok((await get('/sales?status=completed&period=all&limit=100&page=2')).data.some((sale) => sale.id === twin.id));
    await t.db('sales').where('id', twin.id).delete();
  });

  it('finds sales by customer name or phone', async () => {
    const customer = {
      id: helpers.generateId(),
      organization_id: t.organization.id,
      full_name: 'Abena Mensah',
      phone: '0244 555 019',
      created_at: helpers.now(),
      updated_at: helpers.now(),
    };
    await t.db('customers').insert(customer);
    const sale = await sell(item, { customerId: customer.id });

    for (const search of ['mensah', '555', '0244 555']) {
      const found = await get(`/sales?search=${encodeURIComponent(search)}`);
      assert.deepEqual(numbers(found), [sale.sale_number], search);
    }
    // % and _ are plain characters
    assert.equal((await get(`/sales?search=${encodeURIComponent('%')}`)).total, 0);
    assert.equal((await get(`/sales?search=${encodeURIComponent('_')}`)).total, 0);
  });

  it('limits the dates to local days', async () => {
    const lateLastNight = await sell(item, { at: localAt(1, 23, 30) });
    const earlyToday = await sell(item, { at: localAt(0, 0, 15) });

    // The sale at 00:15 is today's, though stored on yesterday's UTC date; the
    // one at 23:30 last night is yesterday's. Only these two are looked at:
    // the other tests' sales are made now, which just after midnight (local)
    // is before 00:15, and just before it is yesterday
    const yesterday = localDay(1);
    const listed = async (query, sale) => numbers(await get(`/sales?${query}&search=${sale.sale_number}`)).includes(sale.sale_number);
    for (const [query, inside, outside] of [
      ['period=today', earlyToday, lateLastNight],
      ['period=yesterday', lateLastNight, earlyToday],
      [`date_from=${yesterday}&date_to=${yesterday}`, lateLastNight, earlyToday],
    ]) {
      assert.ok(await listed(query, inside), `${query} lists ${inside.sale_number}`);
      assert.ok(!(await listed(query, outside)), `${query} leaves out ${outside.sale_number}`);
    }
    await get('/sales?date_from=2026-02-30', { status: 400 });
    await get(`/sales?date_from=${localDay(0)}&date_to=${yesterday}`, { status: 400 });
    await get('/sales?period=fortnight', { status: 400 });
  });

  it('filters by how the sale was paid, split payments included', async () => {
    const split = await sell(item, { quantity: 2, payments: [{ method: 'Cash', amount: 5 }, { method: 'Card', amount: 15 }] });
    const momo = await sell(item, { payments: [{ method: 'Mobile Money', amount: 10 }] });

    const cash = await get('/sales?payment_method=cash&limit=100');
    assert.ok(cash.data.some((sale) => sale.id === split.id));
    assert.ok(!cash.data.some((sale) => sale.id === momo.id));
    assert.deepEqual(numbers(await get('/sales?payment_method=card')), [split.sale_number]);
    assert.deepEqual(numbers(await get('/sales?payment_method=mobile_money')), [momo.sale_number]);
    await get('/sales?payment_method=cheque', { status: 400 });
  });

  it('answers the list contract', async () => {
    const byTotal = await get('/sales?sort=total_amount&order=asc&limit=1');
    assert.equal(byTotal.data[0].total_amount, 10);
    assert.equal((await get('/sales?offset=100&limit=100')).page, 2);
    await get('/sales?offset=30&limit=100', { status: 400 });
    await get('/sales?sort=cashier_name', { status: 400 });
    await get('/sales?order=sideways', { status: 400 });
    await get('/sales?page=0', { status: 400 });
  });
});

describe('Who sees which sales', () => {
  let home;
  let other;
  let foreign;
  let sold;

  before(async () => {
    home = await makeBranch('Home');
    other = await makeBranch('Other');
    const otherOrganization = { id: helpers.generateId(), name: 'Another Pharmacy', created_at: helpers.now(), updated_at: helpers.now() };
    await t.db('organizations').insert(otherOrganization);
    foreign = await makeBranch('Elsewhere', otherOrganization.id);
    await moveStaff(home);

    const item = await stock(home);
    const otherItem = await stock(other);
    sold = {
      admin: [await sell(item), await sell(item)],
      cashier: await sell(item, { as: 'cashier' }),
      pharmacist: await sell(item, { as: 'pharmacist' }),
      other: await sell(otherItem, { branch: other }),
    };
    sold.foreign = { id: helpers.generateId() };
    await t.db('sales').insert({
      id: sold.foreign.id,
      branch_id: foreign.id,
      sale_number: 'SL-FOREIGN-1',
      sale_date: helpers.now(),
      subtotal: 10,
      total_amount: 10,
      payment_method: 'Cash',
      status: 'completed',
      created_by: t.users.admin.id,
      created_at: helpers.now(),
      updated_at: helpers.now(),
    });
  });

  it("shows a cashier only their own sales, whatever they ask for", async () => {
    assert.deepEqual(numbers(await get('/sales', { as: 'cashier' })), [sold.cashier.sale_number]);
    const asked = await get(`/sales?created_by=${t.users.admin.id}`, { as: 'cashier' });
    assert.deepEqual(numbers(asked), [sold.cashier.sale_number]);
  });

  it('shows staff with sales.view_all every sale of their branch', async () => {
    assert.equal((await get('/sales', { as: 'pharmacist' })).total, 4);
    const cashiers = await get(`/sales?created_by=${t.users.cashier.id}`, { as: 'pharmacist' });
    assert.deepEqual(numbers(cashiers), [sold.cashier.sale_number]);
  });

  it("shows an admin their own branch, and another of the pharmacy's branches on request", async () => {
    assert.equal((await get('/sales')).total, 4);
    assert.deepEqual(numbers(await get(`/sales?branch_id=${other.id}`)), [sold.other.sale_number]);
  });

  it("refuses other branches to everyone else, and other pharmacies' branches to everyone", async () => {
    await get(`/sales?branch_id=${other.id}`, { as: 'pharmacist', status: 403 });
    await get(`/sales?branch_id=${other.id}`, { as: 'cashier', status: 403 });
    await get(`/sales/summary?branch_id=${other.id}`, { as: 'pharmacist', status: 403 });
    await get(`/sales?branch_id=${foreign.id}`, { status: 403 });
    await get('/sales?branch_id=no-such-branch', { status: 403 });
    // Their own branch, named, is fine
    assert.equal((await get(`/sales?branch_id=${home.id}`, { as: 'pharmacist' })).total, 4);
  });

  it('counts the same sales in the list and in the totals', async () => {
    const list = await get('/sales?period=today');
    const summary = await get('/sales/summary?period=today');
    assert.equal(summary.data.transactions, list.total);
  });

  it('opens one sale only for those who may see it', async () => {
    const path = (sale) => `/sales/${sale.id}`;
    // The seller, for the receipt reprint
    assert.equal((await get(path(sold.cashier), { as: 'cashier' })).data.id, sold.cashier.id);
    assert.equal((await get(`${path(sold.cashier)}/receipt`, { as: 'cashier' })).data.id, sold.cashier.id);
    // Not another user's sale without sales.view_all
    await get(path(sold.admin[0]), { as: 'cashier', status: 404 });
    await get(`${path(sold.admin[0])}/receipt`, { as: 'cashier', status: 404 });
    // No sales key at all
    await get(path(sold.cashier), { as: 'technician', status: 403 });
    await get(`${path(sold.cashier)}/receipt`, { as: 'technician', status: 403 });
    // Another branch: admins only
    await get(path(sold.other), { as: 'pharmacist', status: 404 });
    assert.equal((await get(path(sold.other))).data.id, sold.other.id);
    // Another pharmacy: nobody
    await get(path(sold.foreign), { status: 404 });
    await get(`${path(sold.foreign)}/receipt`, { status: 404 });
  });
});

describe('Sales History totals', () => {
  let branch;

  before(async () => {
    branch = await makeBranch('Totals');
    await moveStaff(branch);
    const item = await stock(branch);
    // Yesterday: 10 cash, refunded today
    const yesterdays = await sell(item, { at: localAt(1, 10) });
    // Today: 10 cash, 20 mobile money (2 units), 20 split 5 cash + 15 card
    await sell(item);
    const momo = await sell(item, { quantity: 2, payments: [{ method: 'Mobile Money', amount: 20 }] });
    await sell(item, { quantity: 2, payments: [{ method: 'Cash', amount: 5 }, { method: 'Card', amount: 15 }] });
    // The cashier's own sale: 20 cash (2 units)
    const cashiers = await sell(item, { as: 'cashier', quantity: 2 });

    await refund(yesterdays, 1);
    // A refund the cashier makes on someone else's sale, and one the admin
    // makes on the cashier's sale
    await t.setPermission('cashier', 'sales.process_refund', 1);
    await refund(momo, 1, { as: 'cashier' });
    await refund(cashiers, 1);
  });

  it('adds up the day by the reports rules', async () => {
    const summary = (await get('/sales/summary?period=today')).data;
    assert.equal(summary.own, false);
    assert.equal(summary.transactions, 4);
    assert.equal(summary.grossSales, 70);
    assert.equal(summary.refunds, 30);
    assert.equal(summary.refundCount, 3);
    assert.equal(summary.netSales, 40);
    assert.equal(summary.averageTransaction, 17.5);
    assert.deepEqual(summary.payments, {
      Cash: { amount: 35, count: 3 },
      Card: { amount: 15, count: 1 },
      'Mobile Money': { amount: 20, count: 1 },
    });

    // The same figures as Reports
    const report = (await get('/reports/sales-summary?period=today')).data;
    assert.equal(summary.grossSales, report.totalRevenue);
    assert.equal(summary.refunds, report.totalRefunds);
    assert.equal(summary.netSales, report.netRevenue);
    assert.equal(summary.transactions, report.totalTransactions);
    assert.deepEqual(summary.payments, report.paymentBreakdown);
  });

  it('counts a refund on the day it was made, not on the day of the sale', async () => {
    const yesterday = (await get('/sales/summary?period=yesterday')).data;
    assert.equal(yesterday.grossSales, 10);
    assert.equal(yesterday.refunds, 0);
    assert.equal(yesterday.netSales, 10);
    assert.equal(yesterday.from, localDay(1));
    assert.equal(yesterday.to, localDay(1));
  });

  it("gives a cashier their own sales and the refunds they made", async () => {
    const summary = (await get('/sales/summary?period=today', { as: 'cashier' })).data;
    assert.equal(summary.own, true);
    assert.equal(summary.transactions, 1);
    assert.equal(summary.grossSales, 20);
    assert.equal(summary.refunds, 10);
    assert.equal(summary.netSales, 10);
    assert.deepEqual(summary.payments, { Cash: { amount: 20, count: 1 } });
  });

  it('adds up at most 92 days, and never all time', async () => {
    await get('/sales/summary?period=all', { status: 400 });
    const year = await get('/sales/summary?period=year', { status: 400 });
    assert.equal(year.error.code, 'PERIOD_TOO_LONG');
    await get(`/sales/summary?date_from=${localDay(92)}&date_to=${localDay(0)}`, { status: 400 });
    assert.equal((await get(`/sales/summary?date_from=${localDay(91)}&date_to=${localDay(0)}`)).data.days, 92);
    assert.equal((await get('/sales/summary?period=quarter')).data.grossSales, 80);
    await get(`/sales/summary?date_from=${localDay(3)}`, { status: 400 });
    // Today when no period is given
    assert.equal((await get('/sales/summary')).data.grossSales, 70);
  });

  it('needs a sales key', async () => {
    await get('/sales/summary', { as: 'technician', status: 403 });
    await get('/sales', { as: 'technician', status: 403 });
  });
});

describe('Till product list', () => {
  let home;
  let other;

  before(async () => {
    home = await makeBranch('Till');
    other = await makeBranch('Till elsewhere');
    await moveStaff(home);
    await stock(home);
  });

  it('is for the till and the prescription form only', async () => {
    await get('/sales/pos-products', { as: 'technician', status: 403 });
    assert.equal((await get('/sales/pos-products', { as: 'cashier' })).data.length, 1);
  });

  it('shows batch cost prices only to users who may see stock at cost', async () => {
    const [cashiers] = (await get('/sales/pos-products', { as: 'cashier' })).data;
    assert.ok(cashiers.batches.length > 0);
    for (const batch of cashiers.batches) assert.ok(!('cost_price' in batch), JSON.stringify(batch));
    const [pharmacists] = (await get('/sales/pos-products', { as: 'pharmacist' })).data;
    assert.equal(pharmacists.batches[0].cost_price, 5);
  });

  it("shows only the user's own branch", async () => {
    await get(`/sales/pos-products?branch_id=${other.id}`, { as: 'cashier', status: 403 });
    await get(`/sales/pos-products?branch_id=${other.id}`, { status: 403 });
    assert.equal((await get(`/sales/pos-products?branch_id=${home.id}`, { as: 'cashier' })).data.length, 1);
  });
});
