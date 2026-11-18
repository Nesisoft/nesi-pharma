// The list contract every list endpoint follows (backend/src/utils/listQuery.js):
// page, limit (at most 100), search with LIKE's wildcards taken literally,
// a whitelisted sort and order, filters, and { data, total, page, limit }.
// Local days are the PC's days: run in a zone that is not UTC (UTC+1). Set in
// code: a TZ set in the environment from Git Bash is not honoured by Node on
// Windows.
process.env.TZ = 'Africa/Lagos';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';

let t;
let helpers;

before(async () => {
  t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist'] });
  helpers = await import('../src/utils/helpers.js');
});

after(async () => {
  await t?.close();
});

function localAt(daysAgo, hours, minutes = 0) {
  const date = new Date();
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo, hours, minutes).toISOString();
}

async function get(path, { as = 'admin', status = 200 } = {}) {
  const response = await t.request('GET', path, { as });
  assert.equal(response.status, status, `${as} GET ${path}: ${JSON.stringify(response.body).slice(0, 400)}`);
  return response.body;
}

const names = (body, key = 'name') => body.data.map((row) => row[key]);

// A row with an id and timestamps (`updated: false` for tables without
// updated_at)
function row(fields, { updated = true } = {}) {
  const stamp = helpers.now();
  return { id: helpers.generateId(), created_at: stamp, ...(updated ? { updated_at: stamp } : {}), ...fields };
}

// A product row with every column the tests set (batchInsert writes NULL,
// not the column default, for a key some rows of a chunk lack)
const productRow = (fields) => row({ organization_id: t.organization.id, is_active: 1, barcode: null, deleted_at: null, ...fields });

describe('Every list endpoint', () => {
  const LISTS = [
    '/products',
    '/product-categories',
    '/inventory',
    '/sales',
    '/returns',
    '/customers',
    '/suppliers',
    '/suppliers/accounts',
    '/users',
    '/audit-logs',
    '/purchase-orders',
    '/goods-receipts',
    '/supplier-invoices',
    '/supplier-payments',
    '/prescriptions',
    '/held-carts',
    '/branches',
    '/feedback',
  ];

  for (const path of LISTS) {
    it(`${path} pages, caps the page size and refuses unknown sorts`, async () => {
      const body = await get(`${path}?limit=1000`);
      assert.equal(body.success, true);
      assert.ok(Array.isArray(body.data));
      assert.equal(typeof body.total, 'number');
      assert.equal(body.page, 1);
      assert.equal(body.limit, 100);

      assert.equal((await get(`${path}?page=3&limit=5`)).page, 3);
      // Older screens send offset: a multiple of limit is a page
      assert.equal((await get(`${path}?offset=10&limit=5`)).page, 3);
      await get(`${path}?offset=7&limit=5`, { status: 400 });
      await get(`${path}?sort=password_hash`, { status: 400 });
      await get(`${path}?limit=lots`, { status: 400 });
    });
  }
});

describe('Products', () => {
  before(async () => {
    const products = [];
    for (let i = 0; i < 150; i += 1) {
      products.push(productRow({ name: `Drug ${String(i).padStart(3, '0')}` }));
    }
    products.push(productRow({ name: 'aspirin 300mg' }));
    products.push(productRow({ name: 'Zinc Sulphate 20mg', barcode: '6009999999999' }));
    products.push(productRow({ name: '100% Cotton Wool' }));
    products.push(productRow({ name: 'Gauze_Swab' }));
    products.push(productRow({ name: 'Old Cough Syrup', is_active: 0 }));
    products.push(productRow({ name: 'Deleted Drug', is_active: 0, deleted_at: helpers.now() }));
    await t.db.batchInsert('products', products, 50);
  });

  it('pages the whole catalogue in name order, ignoring case', async () => {
    const first = await get('/products?limit=100');
    assert.equal(first.total, 155);
    assert.equal(first.data[0].name, '100% Cotton Wool');
    assert.equal(first.data[1].name, 'aspirin 300mg');
    const second = await get('/products?limit=100&page=2');
    assert.equal(second.data.length, 55);
    assert.equal(second.data.at(-1).name, 'Zinc Sulphate 20mg');
  });

  it('searches the whole catalogue on the server', async () => {
    assert.deepEqual(names(await get('/products?search=zinc')), ['Zinc Sulphate 20mg']);
    assert.deepEqual(names(await get('/products?search=99999')), ['Zinc Sulphate 20mg']);
    // % and _ are plain characters, not wildcards
    assert.deepEqual(names(await get(`/products?search=${encodeURIComponent('%')}`)), ['100% Cotton Wool']);
    assert.deepEqual(names(await get('/products?search=_')), ['Gauze_Swab']);
  });

  it('never lists deleted products, and filters active ones', async () => {
    assert.equal((await get('/products?search=Deleted')).total, 0);
    assert.deepEqual(names(await get('/products?status=inactive')), ['Old Cough Syrup']);
    assert.deepEqual(names(await get('/products?is_active=0')), ['Old Cough Syrup']);
    assert.equal((await get('/products?status=active')).total, 154);
    await get('/products?status=maybe', { status: 400 });
  });
});

describe('Product categories', () => {
  it('lists up to 100 categories on one page (the product form shows them all)', async () => {
    const categories = [];
    for (let i = 0; i < 60; i += 1) {
      categories.push(row({ organization_id: t.organization.id, name: `Category ${String(i).padStart(2, '0')}` }));
    }
    await t.db.batchInsert('product_categories', categories, 50);
    const body = await get('/product-categories');
    assert.equal(body.data.length, 60);
    assert.deepEqual(names(await get('/product-categories?search=Category 5')).length, 10);
  });
});

describe('Customers', () => {
  let ama;
  let foreignCustomer;

  before(async () => {
    const customers = [
      row({ organization_id: t.organization.id, full_name: 'Yaw Boateng', phone: '0201111111', created_at: '2026-01-01T10:00:00.000Z' }),
      row({ organization_id: t.organization.id, full_name: 'Ama Mensah', phone: '0242222222', created_at: '2026-03-01T10:00:00.000Z' }),
      row({ organization_id: t.organization.id, full_name: 'Kofi Asante', phone: '0273333333', created_at: '2026-02-01T10:00:00.000Z' }),
    ];
    await t.db('customers').insert(customers);
    ama = customers[1];
    const otherOrganization = row({ name: 'Another Pharmacy' });
    await t.db('organizations').insert(otherOrganization);
    foreignCustomer = row({ organization_id: otherOrganization.id, full_name: 'Not Ours' });
    await t.db('customers').insert(foreignCustomer);
  });

  it('sorts as asked (the page asks for the newest first)', async () => {
    assert.deepEqual(names(await get('/customers?sort_by=created_at&sort_order=desc'), 'full_name'), ['Ama Mensah', 'Kofi Asante', 'Yaw Boateng']);
    assert.deepEqual(names(await get('/customers'), 'full_name'), ['Ama Mensah', 'Kofi Asante', 'Yaw Boateng']);
    assert.deepEqual(names(await get('/customers?sort=created_at&order=asc'), 'full_name'), ['Yaw Boateng', 'Kofi Asante', 'Ama Mensah']);
  });

  it("shows a customer's purchases and what they spent, net of refunds", async () => {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 10 });
    const sold = [];
    for (const quantity of [2, 1]) {
      const { status, body } = await t.request('POST', '/sales', {
        body: { customer_id: ama.id, payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity }] },
      });
      assert.equal(status, 201, JSON.stringify(body));
      sold.push(body.data);
    }
    const [line] = await t.db('sale_items').where('sale_id', sold[0].id);
    const refund = await t.request('POST', '/returns', {
      body: { sale_id: sold[0].id, refund_method: 'cash', items: [{ sale_item_id: line.id, quantity_returned: 1 }] },
    });
    assert.equal(refund.status, 201, JSON.stringify(refund.body));

    const purchases = await get(`/customers/${ama.id}/purchases`);
    assert.equal(purchases.total, 2);
    assert.deepEqual(purchases.data.map((sale) => sale.id), [sold[1].id, sold[0].id]);
    assert.equal(purchases.data[1].items.length, 1);
    assert.equal(purchases.data[1].items[0].product_name, product.name);

    const stats = (await get(`/customers/${ama.id}/stats`)).data;
    assert.equal(stats.totalTransactions, 2);
    assert.equal(stats.totalSpent, 20);
    assert.equal(stats.averageTransaction, 10);

    await get(`/customers/${foreignCustomer.id}/purchases`, { status: 404 });
    await get(`/customers/${foreignCustomer.id}/stats`, { status: 404 });
  });
});

describe('Users', () => {
  it('searches staff and hides deactivated accounts when asked', async () => {
    await t.db('users').where('id', t.users.pharmacist.id).update({ is_active: 0 });
    assert.deepEqual(names(await get('/users?search=pharm'), 'username'), ['pharmacist']);
    assert.equal((await get('/users?search=nobody-matches-this')).total, 0);
    assert.deepEqual(names(await get('/users?include_inactive=false'), 'username'), ['admin', 'cashier']);
    assert.deepEqual(names(await get('/users?status=inactive'), 'username'), ['pharmacist']);
    assert.equal((await get('/users')).total, 3);
    for (const user of (await get('/users')).data) assert.ok(!('password_hash' in user));
    await t.db('users').where('id', t.users.pharmacist.id).update({ is_active: 1 });
    await get('/users', { as: 'cashier', status: 403 });
  });
});

describe('Suppliers', () => {
  it('searches e-mail addresses and answers accounts in the list shape', async () => {
    const supplier = await t.createSupplier({ name: 'Zenith Pharma Ltd' });
    await t.db('suppliers').where('id', supplier.id).update({ email: 'orders@zenith.example' });
    assert.deepEqual(names(await get('/suppliers?search=zenith.example')), ['Zenith Pharma Ltd']);

    const accounts = await get('/suppliers/accounts?search=Zenith');
    assert.equal(accounts.total, 1);
    assert.equal(accounts.page, 1);
    assert.equal(accounts.data[0].supplier_name, 'Zenith Pharma Ltd');
    assert.equal(typeof accounts.summary.total_balance_due, 'number');
  });
});

describe('Audit trail', () => {
  before(async () => {
    const entry = (fields) =>
      row({ organization_id: t.organization.id, user_id: t.users.admin.id, entity_type: 'inventory', action: 'adjust', ...fields }, { updated: false });
    const entries = [];
    for (let i = 0; i < 60; i += 1) {
      entries.push(entry({ entity_type: 'product', action: 'update', description: `Changed price ${i}`, created_at: localAt(0, 12, i % 60) }));
    }
    entries.push(entry({ user_id: t.users.cashier.id, entity_type: 'sale', action: 'create', description: 'Just after midnight', created_at: localAt(0, 0, 30) }));
    entries.push(entry({ description: 'Stock written off last night', created_at: localAt(1, 23, 0) }));
    entries.push(entry({ description: 'Old write-off', created_at: '2025-01-05T10:00:00.000Z' }));
    await t.db('audit_logs').where('organization_id', t.organization.id).delete();
    await t.db.batchInsert('audit_logs', entries, 50);
  });

  it('pages back through the trail', async () => {
    const first = await get('/audit-logs?limit=50&offset=0');
    const second = await get('/audit-logs?limit=50&offset=50');
    assert.equal(first.total, 63);
    assert.equal(second.page, 2);
    assert.equal(second.data.length, 13);
    assert.ok(!second.data.some((entry) => first.data.some((seen) => seen.id === entry.id)));
  });

  it('limits the dates to local days', async () => {
    const today = await get(`/audit-logs?date_from=${daysFromToday(0)}&limit=100`);
    assert.equal(today.total, 61);
    assert.ok(today.data.some((entry) => entry.description === 'Just after midnight'));
    assert.deepEqual(names(await get('/audit-logs?period=yesterday'), 'description'), ['Stock written off last night']);
    // The Audit Trail page sends its dates as Date objects
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    assert.equal((await get(`/audit-logs?start_date=${encodeURIComponent(String(since))}&limit=100`)).total, 61);
  });

  it('searches descriptions and user names', async () => {
    assert.deepEqual(names(await get('/audit-logs?search=old write'), 'description'), ['Old write-off']);
    assert.deepEqual(names(await get('/audit-logs?search=Test cashier'), 'description'), ['Just after midnight']);
  });

  it('adds up the same rows in the summary, all time included', async () => {
    assert.equal((await get('/audit-logs/summary?period=today')).data.totalEvents, 61);
    assert.equal((await get('/audit-logs/summary?period=all')).data.totalEvents, 63);
  });
});

describe('Purchasing documents', () => {
  let supplier;

  before(async () => {
    supplier = await t.createSupplier({ name: 'Kama Supplies' });
  });

  const document = (fields) =>
    row({ organization_id: t.organization.id, branch_id: t.branch.id, supplier_id: supplier.id, ...fields });

  it('finds a purchase order by number beyond the first page', async () => {
    const orders = [];
    for (let i = 1; i <= 15; i += 1) {
      orders.push(document({ po_number: `PO-L-${String(i).padStart(4, '0')}`, total_estimated_cost: 0, created_by: t.users.admin.id, created_at: `2026-01-${String(i).padStart(2, '0')}T10:00:00.000Z` }));
    }
    await t.db('purchase_orders').insert(orders);
    const found = await get('/purchase-orders?search=PO-L-0001&limit=5');
    assert.deepEqual(names(found, 'po_number'), ['PO-L-0001']);
    assert.equal((await get('/purchase-orders?status=draft,approved')).total, 15);
    await get('/purchase-orders?status=lost', { status: 400 });
  });

  it('marks overdue supplier invoices with the statistics rule', async () => {
    const invoice = (number, fields) =>
      document({ invoice_number: number, invoice_date: daysFromToday(-60), subtotal: 100, total_amount: 100, balance_due: 100, created_by: t.users.admin.id, ...fields });
    await t.db('supplier_invoices').insert([
      invoice('SI-L-1', { status: 'posted', due_date: daysFromToday(-30) }),
      invoice('SI-L-2', { status: 'paid', due_date: daysFromToday(-30), balance_due: 0 }),
      invoice('SI-L-3', { status: 'posted', due_date: daysFromToday(10) }),
    ]);
    const all = await get('/supplier-invoices?search=SI-L');
    const overdue = Object.fromEntries(all.data.map((row) => [row.invoice_number, row.is_overdue]));
    assert.deepEqual(overdue, { 'SI-L-1': 1, 'SI-L-2': 0, 'SI-L-3': 0 });
    assert.deepEqual(names(await get('/supplier-invoices?overdue_only=1'), 'invoice_number'), ['SI-L-1']);
    const statistics = (await get('/supplier-invoices/statistics')).data;
    assert.equal(statistics.overdueCount ?? statistics.overdue_count, 1);
  });

  it('lists goods receipts still to be invoiced', async () => {
    const grn = (number) => document({ grn_number: number, status: 'posted', received_date: daysFromToday(-5), total_received_cost: 0, received_by: t.users.admin.id });
    const receipts = [grn('GRN-L-1'), grn('GRN-L-2'), grn('GRN-L-3')];
    await t.db('goods_receipts').insert(receipts);
    const invoiceFor = (receipt, number, status) =>
      document({ grn_id: receipt.id, invoice_number: number, status, invoice_date: daysFromToday(-5), subtotal: 0, total_amount: 0, balance_due: 0, created_by: t.users.admin.id });
    await t.db('supplier_invoices').insert([invoiceFor(receipts[0], 'SI-G-1', 'posted'), invoiceFor(receipts[1], 'SI-G-2', 'cancelled')]);

    assert.deepEqual(names(await get('/goods-receipts?uninvoiced=1&search=GRN-L&sort=grn_number&order=asc'), 'grn_number'), ['GRN-L-2', 'GRN-L-3']);
    assert.equal((await get(`/goods-receipts?date_from=${daysFromToday(-5)}&date_to=${daysFromToday(-5)}&search=GRN-L`)).total, 3);
    assert.equal((await get(`/goods-receipts?date_from=${daysFromToday(-4)}&search=GRN-L`)).total, 0);
  });
});

describe('Counter lists', () => {
  it('lists every held cart (60 held carts are 60, not 50)', async () => {
    const carts = [];
    for (let i = 0; i < 60; i += 1) {
      carts.push({ id: helpers.generateId(), branch_id: t.branch.id, created_by: t.users.cashier.id, label: `Cart ${i}`, items: '[]', item_count: 0, subtotal: 0, created_at: helpers.now() });
    }
    await t.db.batchInsert('held_carts', carts, 50);
    const body = await get('/held-carts', { as: 'cashier' });
    assert.equal(body.total, 60);
    assert.equal(body.data.length, 60);
  });

  it("searches prescriptions by the patient's phone", async () => {
    const customer = row({ organization_id: t.organization.id, full_name: 'Esi Owusu', phone: '0558889999' });
    await t.db('customers').insert(customer);
    await t.db('prescriptions').insert(
      row({ organization_id: t.organization.id, branch_id: t.branch.id, prescription_number: 'RX-L-1', customer_id: customer.id }, { updated: false })
    );
    assert.deepEqual(names(await get('/prescriptions?search=888999'), 'prescription_number'), ['RX-L-1']);
  });

  it('searches branches and feedback', async () => {
    assert.deepEqual(names(await get('/branches?search=main')), ['Main']);
    await t.db('feedback').insert(row({ organization_id: t.organization.id, email: 'a@example.com', subject: 'Printer', message: 'Receipt cut off', status: 'pending' }));
    assert.deepEqual(names(await get('/feedback?status=pending,reviewed&search=receipt'), 'subject'), ['Printer']);
  });
});

describe('Stock list', () => {
  let products;

  before(async () => {
    products = [];
    for (let i = 0; i < 120; i += 1) {
      products.push(productRow({ name: `Stock item ${String(i).padStart(3, '0')}`, reorder_level: 10 }));
    }
    await t.db.batchInsert('products', products, 50);
    const batches = products.map((product, i) => row({
      branch_id: t.branch.id,
      product_id: product.id,
      batch_number: `SB-${String(i).padStart(3, '0')}`,
      // The last three are low (2 left); two expire within 30 days, one
      // within 60, one has expired
      quantity_in_stock: i >= 117 ? 2 : 50,
      expiry_date: i === 0 ? daysFromToday(20) : i === 1 ? daysFromToday(25) : i === 2 ? daysFromToday(60) : i === 3 ? daysFromToday(-2) : '2099-12-31',
      cost_price: 5,
      selling_price: 10,
      is_active: 1,
    }));
    await t.db.batchInsert('inventory', batches, 50);
  });

  it('searches every batch on the server, by product or batch number', async () => {
    assert.deepEqual(names(await get('/inventory?search=Stock item 119'), 'product_name'), ['Stock item 119']);
    assert.deepEqual(names(await get('/inventory?search=SB-118'), 'batch_number'), ['SB-118']);
  });

  it('filters low, expiring and expired stock over all batches', async () => {
    // Low includes out of stock: item 003's only batch has expired
    assert.deepEqual(names(await get('/inventory?status=low&search=Stock item'), 'product_name'), ['Stock item 003', 'Stock item 117', 'Stock item 118', 'Stock item 119']);
    assert.deepEqual(names(await get('/inventory?status=out&search=Stock item'), 'product_name'), ['Stock item 003']);
    assert.deepEqual(names(await get('/inventory?status=expiring&expiring_within_days=30'), 'batch_number'), ['SB-000', 'SB-001']);
    assert.deepEqual(names(await get('/inventory?status=expiring&sort=expiry_date'), 'batch_number'), ['SB-000', 'SB-001', 'SB-002']);
    assert.deepEqual(names(await get('/inventory?status=expired&search=Stock item'), 'batch_number'), ['SB-003']);
    await get('/inventory?status=expiring&expiring_within_days=400', { status: 400 });
  });

  it("gives each batch its product's sellable stock and status", async () => {
    const [low] = (await get('/inventory?search=SB-119')).data;
    assert.equal(low.product_stock, 2);
    assert.equal(low.product_stock_status, 'critical');
    const [expired] = (await get('/inventory?search=SB-003')).data;
    assert.equal(expired.product_stock, 0);
    assert.equal(expired.product_stock_status, 'out_of_stock');
  });
});
