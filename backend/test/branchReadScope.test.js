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
