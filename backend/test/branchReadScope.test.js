/**
 * Which branch a read covers (the reports rule, services/reportAccess.js):
 * the user's own branch; another branch of the pharmacy only for an admin;
 * another pharmacy's branch, or a branch that doesn't exist, for nobody.
 * Also the permission guards on the stock reads and who sees cost prices.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

const ROLES = ['admin', 'cashier', 'pharmacist', 'technician'];

let t;
let helpers;
let home;
let other;
let foreign;
const docs = { home: {}, other: {} };

before(async () => {
  t = await startTestServer({ roles: ROLES });
  helpers = await import('../src/utils/helpers.js');
  home = t.branch;

  other = { id: helpers.generateId(), organization_id: t.organization.id, name: 'Other', is_main: 0, created_at: helpers.now() };
  await t.db('branches').insert(other);
  const otherOrganization = { id: helpers.generateId(), name: 'Another Pharmacy', created_at: helpers.now(), updated_at: helpers.now() };
  await t.db('organizations').insert(otherOrganization);
  foreign = { id: helpers.generateId(), organization_id: otherOrganization.id, name: 'Elsewhere', is_main: 0, created_at: helpers.now() };
  await t.db('branches').insert(foreign);

  const supplier = await t.createSupplier();
  let n = 0;
  for (const [key, branch] of [['home', home], ['other', other]]) {
    n += 1;
    const stamp = helpers.now();
    const product = await t.createProduct({ name: `Product ${key}` });
    // An expired batch (for the expiry alerts) and a sellable one
    const expired = await t.createBatch(product, { quantity: 50, expiry_date: '2020-01-01' });
    await t.db('inventory').where('id', expired.id).update({ branch_id: branch.id });
    const sellable = await t.createBatch(product, { quantity: 50 });
    await t.db('inventory').where('id', sellable.id).update({ branch_id: branch.id });

    // A sale and its refund are always made in the seller's own branch (the
    // till rule): the admin works in this branch while making them
    await t.db('users').where('id', t.users.admin.id).update({ branch_id: branch.id });
    const { status, body } = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: sellable.batch_number, quantity: 2 }] },
    });
    assert.equal(status, 201, JSON.stringify(body));
    const items = await t.db('sale_items').where('sale_id', body.data.id);
    const refund = await t.request('POST', '/returns', {
      body: { sale_id: body.data.id, refund_method: 'cash', items: [{ sale_item_id: items[0].id, quantity_returned: 1 }] },
    });
    assert.equal(refund.status, 201, JSON.stringify(refund.body));
    await t.db('users').where('id', t.users.admin.id).update({ branch_id: home.id });

    const cart = { id: helpers.generateId(), branch_id: branch.id, created_by: t.users.admin.id, label: 'Held', items: '[]', item_count: 0, subtotal: 0, created_at: stamp };
    await t.db('held_carts').insert(cart);
    const common = { organization_id: t.organization.id, branch_id: branch.id, supplier_id: supplier.id, status: 'draft', created_at: stamp, updated_at: stamp };
    await t.db('purchase_orders').insert({ id: helpers.generateId(), ...common, po_number: `PO-T-${n}`, total_estimated_cost: 0, created_by: t.users.admin.id });
    await t.db('goods_receipts').insert({ id: helpers.generateId(), ...common, grn_number: `GRN-T-${n}`, received_date: '2026-01-01', total_received_cost: 0, received_by: t.users.admin.id });
    await t.db('supplier_invoices').insert({
      id: helpers.generateId(),
      ...common,
      invoice_number: `SI-T-${n}`,
      invoice_date: '2026-01-01',
      subtotal: 0,
      total_amount: 0,
      balance_due: 0,
      created_by: t.users.admin.id,
    });
    await t.db('prescriptions').insert({ id: helpers.generateId(), organization_id: t.organization.id, branch_id: branch.id, prescription_number: `RX-T-${n}`, created_at: stamp });

    docs[key] = { product, batch: sellable, sale: body.data, returnId: refund.body.data.id, cart };
  }
});

after(async () => {
  await t?.close();
});

// Each read, and the roles whose default permissions open it
const READS = [
  ['/inventory', ['admin', 'cashier', 'pharmacist', 'technician']],
  ['/inventory/low-stock', ['admin', 'cashier', 'pharmacist', 'technician']],
  [() => `/inventory/product/${docs.home.product.id}`, ['admin', 'cashier', 'pharmacist', 'technician']],
  ['/alerts/expiry', ['admin', 'cashier', 'pharmacist', 'technician']],
  ['/alerts/expiry/summary', ['admin', 'cashier', 'pharmacist', 'technician']],
  ['/sales', ['admin', 'cashier', 'pharmacist']],
  ['/sales/summary', ['admin', 'cashier', 'pharmacist']],
  ['/returns', ['admin', 'cashier', 'pharmacist']],
  ['/held-carts', ['admin', 'cashier', 'pharmacist']],
  ['/purchase-orders', ['admin', 'pharmacist', 'technician']],
  ['/goods-receipts', ['admin', 'pharmacist', 'technician']],
  ['/supplier-invoices', ['admin', 'pharmacist']],
  ['/prescriptions', ['admin', 'pharmacist']],
];

const withBranch = (path, branchId) => `${path}${path.includes('?') ? '&' : '?'}branch_id=${branchId}`;

describe('Reads of another branch', () => {
  for (const [route, roles] of READS) {
    const name = typeof route === 'function' ? '/inventory/product/:id' : route;
    it(`${name}: own branch for everyone, another of the pharmacy's for admins only`, async () => {
      const path = typeof route === 'function' ? route() : route;
      for (const role of roles) {
        const cases = [
          [path, 200],
          [withBranch(path, home.id), 200],
          [withBranch(path, other.id), role === 'admin' ? 200 : 403],
          [withBranch(path, foreign.id), 403],
          [withBranch(path, 'no-such-branch'), 403],
        ];
        for (const [url, expected] of cases) {
          const { status, body } = await t.request('GET', url, { as: role });
          assert.equal(status, expected, `${role} GET ${url}: ${JSON.stringify(body).slice(0, 300)}`);
        }
      }
    });
  }

  it("lists only the branch asked for", async () => {
    const ids = async (url) => (await t.request('GET', url)).body.data.map((row) => row.id);
    assert.ok((await ids('/inventory')).includes(docs.home.batch.id));
    assert.ok(!(await ids('/inventory')).includes(docs.other.batch.id));
    assert.ok((await ids(`/inventory?branch_id=${other.id}`)).includes(docs.other.batch.id));
    assert.deepEqual(await ids('/held-carts'), [docs.home.cart.id]);
    assert.deepEqual(await ids('/returns'), [docs.home.returnId]);
    assert.deepEqual(await ids(`/returns?branch_id=${other.id}`), [docs.other.returnId]);
  });

  it("opens one record of another branch for admins only", async () => {
    const cases = [
      [`/inventory/${docs.other.batch.id}`, 'pharmacist', 404],
      [`/inventory/${docs.other.batch.id}`, 'admin', 200],
      [`/inventory/${docs.home.batch.id}`, 'pharmacist', 200],
      [`/held-carts/${docs.other.cart.id}`, 'cashier', 404],
      [`/held-carts/${docs.home.cart.id}`, 'cashier', 200],
      [`/returns/${docs.other.returnId}`, 'pharmacist', 404],
      [`/returns/${docs.other.returnId}`, 'admin', 200],
    ];
    for (const [url, as, expected] of cases) {
      const { status, body } = await t.request('GET', url, { as });
      assert.equal(status, expected, `${as} GET ${url}: ${JSON.stringify(body).slice(0, 200)}`);
    }
  });
});

describe('Stock read permissions', () => {
  it('needs inventory.view (or the key of the task) for every stock read', async () => {
    await t.setPermission('cashier', 'inventory.view', 0);
    await t.setPermission('technician', 'inventory.view', 0);
    try {
      const cases = [
        ['/inventory', 'cashier', 403],
        ['/inventory/low-stock', 'cashier', 403],
        [`/inventory/${docs.home.batch.id}`, 'cashier', 403],
        // The till looks up a product's batches with pos.access
        [`/inventory/product/${docs.home.product.id}`, 'cashier', 200],
        ['/inventory', 'technician', 403],
        // Stock adjustments read the batch with inventory.adjust_stock
        [`/inventory/${docs.home.batch.id}`, 'technician', 200],
        // Low stock is a basic report too
        ['/inventory/low-stock', 'technician', 200],
      ];
      for (const [url, as, expected] of cases) {
        const { status, body } = await t.request('GET', url, { as });
        assert.equal(status, expected, `${as} GET ${url}: ${JSON.stringify(body).slice(0, 200)}`);
      }
    } finally {
      await t.setPermission('cashier', 'inventory.view', 1);
      await t.setPermission('technician', 'inventory.view', 1);
    }
  });

  it('sends batch cost prices only to users who may see stock at cost', async () => {
    const reads = ['/inventory', `/inventory/product/${docs.home.product.id}`];
    for (const url of reads) {
      const cashiers = (await t.request('GET', url, { as: 'cashier' })).body.data;
      assert.ok(cashiers.length > 0, url);
      for (const row of cashiers) assert.ok(!('cost_price' in row), `${url}: ${JSON.stringify(row)}`);
      const pharmacists = (await t.request('GET', url, { as: 'pharmacist' })).body.data;
      assert.equal(pharmacists[0].cost_price, 5, url);
    }
    const batch = (await t.request('GET', `/inventory/${docs.home.batch.id}`, { as: 'technician' })).body.data;
    assert.ok(!('cost_price' in batch));
    assert.equal((await t.request('GET', `/inventory/${docs.home.batch.id}`, { as: 'pharmacist' })).body.data.cost_price, 5);
  });
});

// Every branch together (cloud phase 4, owner's decisions 2026-12-09): the
// reports and the Dashboard add every branch up with ?branch_id=all; lists
// stay one branch at a time. Admins, and users given
// reports.view_all_branches, may ask for another branch or every branch.
const REPORTS = [
  '/reports/dashboard-stats',
  '/reports/daily-trend',
  '/reports/profit-analysis',
  '/reports/category-breakdown',
  '/reports/sales-summary',
  '/reports/top-products',
  '/reports/low-stock',
  '/reports/out-of-stock',
  '/reports/inventory-value',
  '/reports/sales-by-hour',
  '/reports/profit-margin',
  '/reports/sales-by-category',
  '/reports/batch-stock',
  '/reports/expiring',
  '/reports/fefo-recommendations',
  '/reports/product-performance',
  '/reports/expiry-details',
  '/reports/dead-stock',
  '/reports/period-comparison',
];

describe('Every branch together', () => {
  it('adds every branch up on each report', async () => {
    for (const path of REPORTS) {
      const { status, body } = await t.request('GET', withBranch(path, 'all'));
      assert.equal(status, 200, `GET ${path}?branch_id=all: ${JSON.stringify(body).slice(0, 300)}`);
    }
    const summary = async (branchId) => (await t.request('GET', withBranch('/reports/sales-summary?period=today', branchId))).body.data;
    const [mine, theirs, all] = [await summary(home.id), await summary(other.id), await summary('all')];
    assert.ok(mine.totalTransactions > 0 && theirs.totalTransactions > 0);
    assert.equal(all.totalTransactions, mine.totalTransactions + theirs.totalTransactions);
    assert.equal(all.totalRevenue, mine.totalRevenue + theirs.totalRevenue);
    assert.equal(all.totalRefunds, mine.totalRefunds + theirs.totalRefunds);

    // The stock of every branch, and each recent sale names its branch
    const levels = async (branchId) => (await t.request('GET', withBranch('/reports/batch-stock', branchId))).body.data.batches.map((b) => b.id);
    const everyBatch = await levels('all');
    assert.ok(everyBatch.includes(docs.home.batch.id) && everyBatch.includes(docs.other.batch.id));
    assert.ok(!(await levels(home.id)).includes(docs.other.batch.id));
    const dashboard = (await t.request('GET', withBranch('/reports/dashboard-stats', 'all'))).body.data;
    const recent = new Map(dashboard.recentSales.map((sale) => [sale.id, sale.branch_name]));
    assert.equal(recent.get(docs.home.sale.id), home.name);
    assert.equal(recent.get(docs.other.sale.id), 'Other');
  });

  it("doesn't add lists up: those show one branch at a time", async () => {
    for (const [route] of READS) {
      const path = typeof route === 'function' ? route() : route;
      const { status, body } = await t.request('GET', withBranch(path, 'all'));
      assert.equal(status, 400, `GET ${path}?branch_id=all: ${JSON.stringify(body).slice(0, 300)}`);
      assert.equal(body.error.code, 'ONE_BRANCH_ONLY');
    }
  });

  it('opens other branches to users given the permission, and to nobody else', async () => {
    const cases = (expected) => [
      [withBranch('/reports/sales-summary', other.id), expected],
      [withBranch('/reports/sales-summary', 'all'), expected],
      [withBranch('/returns', other.id), expected],
      [withBranch('/reports/sales-summary', foreign.id), 403],
    ];
    const check = async (expected) => {
      for (const [url, status] of cases(expected)) {
        const answer = await t.request('GET', url, { as: 'pharmacist' });
        assert.equal(answer.status, status, `pharmacist GET ${url}: ${JSON.stringify(answer.body).slice(0, 200)}`);
      }
    };
    await check(403);
    try {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
      await check(200);
      const ids = (await t.request('GET', withBranch('/returns', other.id), { as: 'pharmacist' })).body.data.map((row) => row.id);
      assert.deepEqual(ids, [docs.other.returnId]);
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
    }
    await check(403);
  });
});

describe('One branch at a time: what the lists open', () => {
  it("opens another branch's receipts and tills to users who may see every branch", async () => {
    const stamp = new Date().toISOString();
    const till = {
      id: helpers.generateId(),
      session_number: 'CS-OTHER-READ',
      branch_id: other.id,
      user_id: t.users.cashier.id,
      opening_balance: 0,
      status: 'open',
      opened_at: stamp,
      created_at: stamp,
      updated_at: stamp,
    };
    await t.db('cash_sessions').insert(till);
    const sale = docs.other.sale.id;
    const tillIds = async () =>
      (await t.request('GET', withBranch('/cash-sessions', other.id), { as: 'pharmacist' })).body.data.map((row) => row.id);
    const status = async (url) => (await t.request('GET', url, { as: 'pharmacist' })).status;

    // Every till of their own branch is not every branch's
    await t.setPermission('pharmacist', 'cash_sessions.view_all', 1);
    try {
      assert.equal(await status(`/sales/${sale}/receipt`), 404);
      assert.equal(await status(`/sales/${sale}`), 404);
      assert.ok(!(await tillIds()).includes(till.id), 'another branch asked for: their own branch');
      assert.equal(await status(`/cash-sessions/${till.id}`), 404);

      await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
      assert.equal(await status(`/sales/${sale}/receipt`), 200);
      assert.equal(await status(`/sales/${sale}`), 200);
      assert.deepEqual(await tillIds(), [till.id]);
      assert.equal(await status(`/cash-sessions/${till.id}`), 200);
      assert.equal(await status(withBranch('/cash-sessions/stats', other.id)), 200);
      // Looking is not changing: another branch's till stays closed to them
      const close = await t.request('POST', `/cash-sessions/${till.id}/close`, { as: 'pharmacist', body: { closing_balance: 0 } });
      assert.equal(close.status, 403, JSON.stringify(close.body));
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
      await t.setPermission('pharmacist', 'cash_sessions.view_all', 0);
    }
  });
});

describe('One branch at a time: the back office cards and stock takes', () => {
  it("counts the purchasing cards for the branch shown, as the lists do", async () => {
    const counts = [
      ['/purchase-orders/statistics', 'totalOrders'],
      ['/goods-receipts/statistics', 'totalReceipts'],
      ['/supplier-invoices/statistics', 'totalInvoices'],
    ];
    for (const [path, field] of counts) {
      // Each branch has one: not the pharmacy's two
      const own = await t.request('GET', path);
      assert.equal(own.status, 200, JSON.stringify(own.body));
      assert.equal(own.body.data[field], 1, `${path}: the user's own branch`);
      const asked = await t.request('GET', withBranch(path, other.id));
      assert.equal(asked.body.data[field], 1, `${path}: the branch asked for`);
      assert.equal((await t.request('GET', withBranch(path, 'all'))).status, 400, `${path}: one branch at a time`);
      assert.equal((await t.request('GET', withBranch(path, foreign.id))).status, 403, `${path}: another pharmacy's branch`);
    }

    const paths = [...counts.map(([path]) => path), '/goods-receipts/variance-report'];
    const check = async (expected) => {
      for (const path of paths) {
        const answer = await t.request('GET', withBranch(path, other.id), { as: 'pharmacist' });
        assert.equal(answer.status, expected, `pharmacist GET ${path} of another branch: ${JSON.stringify(answer.body).slice(0, 200)}`);
      }
    };
    await check(403);
    await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
    try {
      await check(200);
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
    }
  });

  it("opens another branch's stock take to look at, never to change", async () => {
    const stamp = helpers.now();
    const take = {
      id: helpers.generateId(),
      organization_id: t.organization.id,
      branch_id: other.id,
      stock_take_number: 'ST-OTHER-READ',
      status: 'counting',
      blind: 0,
      created_by: t.users.admin.id,
      created_at: stamp,
      updated_at: stamp,
    };
    await t.db('stock_takes').insert(take);
    const status = async (method, url) => (await t.request(method, url, { as: 'pharmacist', body: method === 'POST' ? {} : undefined })).status;

    assert.equal(await status('GET', `/stock-takes/${take.id}`), 404);
    assert.equal(await status('GET', `/stock-takes/${take.id}/lines`), 404);
    await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
    try {
      assert.equal(await status('GET', `/stock-takes/${take.id}`), 200);
      assert.equal(await status('GET', `/stock-takes/${take.id}/lines`), 200);
      // Changes keep their rule: another branch's stock take is an admin's
      assert.equal(await status('POST', `/stock-takes/${take.id}/cancel`), 404);
      assert.equal((await t.db('stock_takes').where('id', take.id).first()).status, 'counting');
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
    }
  });
});

describe('One record of another branch', () => {
  it('opens to users who see every branch, and to nobody else', async () => {
    const rowOf = async (table, branch) => (await t.db(table).where('branch_id', branch.id).first('id')).id;
    // A return to a supplier made at the other branch (an admin may name it)
    const supplier = await t.createSupplier();
    const made = await t.request('POST', '/supplier-returns', {
      body: { supplier_id: supplier.id, branch_id: other.id, reason: 'Damaged', items: [{ inventory_id: docs.other.batch.id, quantity: 1 }] },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));

    const paths = async (branch) => {
      const order = await rowOf('purchase_orders', branch);
      const prescription = await rowOf('prescriptions', branch);
      return [
        `/purchase-orders/${order}`,
        `/purchase-orders/${order}/items-for-receiving`,
        `/goods-receipts/${await rowOf('goods_receipts', branch)}`,
        `/supplier-invoices/${await rowOf('supplier_invoices', branch)}`,
        `/prescriptions/${prescription}`,
        `/attachments?entity_type=prescription&entity_id=${prescription}`,
        `/returns/${docs[branch === home ? 'home' : 'other'].returnId}`,
        `/inventory/${docs[branch === home ? 'home' : 'other'].batch.id}`,
      ];
    };
    const check = async (urls, expected) => {
      for (const url of urls) {
        const answer = await t.request('GET', url, { as: 'pharmacist' });
        assert.equal(answer.status, expected, `pharmacist GET ${url}: ${JSON.stringify(answer.body).slice(0, 200)}`);
      }
    };
    const others = [...(await paths(other)), `/supplier-returns/${made.body.data.id}`];
    await check(await paths(home), 200);
    await check(others, 404);
    await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
    try {
      await check(others, 200);
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
    }
  });

  it('lists the orders waiting to be received, and the payments, by the lists\' rule', async () => {
    const order = await t.db('purchase_orders').where('branch_id', other.id).first('id');
    await t.db('purchase_orders').where('id', order.id).update({ status: 'approved' });
    try {
      const ids = async (url, as = 'admin') => (await t.request('GET', url, { as })).body.data.map((row) => row.id);
      assert.ok(!(await ids('/purchase-orders/pending-receiving')).includes(order.id), "not the user's own branch's");
      assert.deepEqual(await ids(withBranch('/purchase-orders/pending-receiving', other.id)), [order.id]);
      for (const path of ['/purchase-orders/pending-receiving', '/supplier-payments']) {
        assert.equal((await t.request('GET', withBranch(path, other.id), { as: 'pharmacist' })).status, 403, `${path}: another branch`);
        assert.equal((await t.request('GET', withBranch(path, foreign.id))).status, 403, `${path}: another pharmacy's branch`);
      }
    } finally {
      await t.db('purchase_orders').where('id', order.id).update({ status: 'draft' });
    }
  });
});
