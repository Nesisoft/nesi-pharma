/**
 * Which branch a write goes to (services/branchWrites.js):
 * - sales, opening a till and held carts always go to the user's own branch
 *   (a different branch_id in the body is ignored);
 * - back-office writes go to the user's own branch, and only an admin may
 *   name another branch of the organization (else 403 BRANCH_FORBIDDEN);
 * - a stock batch or a sale of another branch can be changed or refunded
 *   by an admin only;
 * - a user's branch must be one of the organization's.
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const GHOST = 'no-such-branch';

let t;
let helpers;
let other;
let otherUsers;
let otherTokens;
let supplier;

before(async () => {
  t = await startTestServer();
  // Several users and branches: a paid plan without limits
  await t.useFullPlan();
  helpers = await import('../src/utils/helpers.js');
  const { generateId, now } = helpers;

  // A second branch of the organization, with a cashier and an admin of its own
  other = { id: generateId(), organization_id: t.organization.id, name: 'Second', is_main: 0, created_at: now() };
  await t.db('branches').insert(other);
  otherUsers = {};
  otherTokens = {};
  for (const role of ['cashier', 'pharmacist']) {
    const user = {
      id: generateId(),
      organization_id: t.organization.id,
      branch_id: other.id,
      username: `${role}-second`,
      password_hash: 'not used',
      full_name: `Second ${role}`,
      role,
      created_at: now(),
      updated_at: now(),
    };
    await t.db('users').insert(user);
    otherUsers[role] = user;
    otherTokens[role] = await t.tokenFor(user);
  }
  supplier = await t.createSupplier();
});

after(async () => {
  await t?.close();
});

const asOther = (role, method, path, body) => t.request(method, path, { body, token: otherTokens[role] });

async function batchIn(branchId, fields = {}) {
  const product = await t.createProduct();
  const batch = await t.createBatch(product, fields);
  if (branchId !== t.branch.id) {
    await t.db('inventory').where('id', batch.id).update({ branch_id: branchId });
  }
  return { product, batch: { ...batch, branch_id: branchId } };
}

describe('Till writes always go to the user\'s own branch', () => {
  it("a sale naming another branch takes the seller's own branch's stock, never the other branch's", async () => {
    // The batch is only stocked in the other branch: refused, nothing changes there
    const onlyThere = await batchIn(other.id, { quantity: 5, selling_price: 7 });
    const otherTill = (await asOther('cashier', 'POST', '/cash-sessions/open', { opening_balance: 0 })).body.data;
    const refused = await t.request('POST', '/sales', {
      as: 'cashier',
      body: { branch_id: other.id, payment_method: 'Cash', items: [{ product_id: onlyThere.product.id, batch_number: onlyThere.batch.batch_number, quantity: 2 }] },
    });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'INVENTORY_ERROR');
    assert.equal(await t.stockOf(onlyThere.batch), 5);
    const expected = (await asOther('cashier', 'GET', `/cash-sessions/${otherTill.id}/expected`)).body.data;
    assert.equal(expected.cashSales, 0);

    // The same batch in both branches: sold from the seller's branch
    const own = await t.createBatch(onlyThere.product, { batch_number: onlyThere.batch.batch_number, quantity: 4, selling_price: 7 });
    const sold = await t.request('POST', '/sales', {
      as: 'cashier',
      body: { branch_id: other.id, payment_method: 'Cash', items: [{ product_id: onlyThere.product.id, batch_number: own.batch_number, quantity: 2 }] },
    });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    assert.equal(sold.body.data.branch_id, t.branch.id);
    assert.equal(await t.stockOf(own), 2);
    assert.equal(await t.stockOf(onlyThere.batch), 5);
    assert.notEqual(sold.body.data.cash_session_id, otherTill.id);

    await asOther('cashier', 'POST', `/cash-sessions/${otherTill.id}/close`, { closing_balance: 0 });
  });

  it('a till opened naming another branch, or one that does not exist, opens in the user\'s branch', async () => {
    for (const asked of [other.id, GHOST]) {
      const { status, body } = await t.request('POST', '/cash-sessions/open', { as: 'pharmacist', body: { opening_balance: 0, branch_id: asked } });
      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.branch_id, t.branch.id);
      assert.equal(await t.count('document_counters', { scope_id: GHOST }), 0);
      const closed = await t.request('POST', `/cash-sessions/${body.data.id}/close`, { as: 'pharmacist', body: { closing_balance: 0 } });
      assert.equal(closed.status, 200, JSON.stringify(closed.body));
    }
  });

  it('a held cart naming another branch is held in the user\'s branch', async () => {
    const { status, body } = await t.request('POST', '/held-carts', {
      as: 'cashier',
      body: { branch_id: other.id, items: [{ product_id: 'p', quantity: 1, price: 2 }] },
    });
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.branch_id, t.branch.id);
  });

  it('a user without a branch is told to ask an admin', async () => {
    await t.db('users').where('id', t.users.cashier.id).update({ branch_id: null });
    try {
      const open = await t.request('POST', '/cash-sessions/open', { as: 'cashier', body: { opening_balance: 0 } });
      assert.equal(open.status, 400);
      assert.equal(open.body.error.code, 'NO_BRANCH');
      const { batch, product } = await batchIn(t.branch.id);
      const sale = await t.request('POST', '/sales', {
        as: 'cashier',
        body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }] },
      });
      assert.equal(sale.status, 400);
      assert.equal(sale.body.error.code, 'NO_BRANCH');
    } finally {
      await t.db('users').where('id', t.users.cashier.id).update({ branch_id: t.branch.id });
    }
  });
});

describe('Back-office writes', () => {
  // Each route: the request for a branch, and how to find what it saved
  const ROUTES = {
    'add stock (POST /inventory)': {
      send: async (as, branchId) => {
        const product = await t.createProduct();
        const batchNumber = `ADD-${helpers.generateId().slice(0, 6)}`;
        const response = await t.request('POST', '/inventory', {
          as,
          body: { product_id: product.id, batch_number: batchNumber, quantity: 5, cost_price: 1, selling_price: 2, branch_id: branchId },
        });
        return { response, saved: () => t.db('inventory').where('batch_number', batchNumber).first() };
      },
    },
    'adjust stock (POST /inventory/adjust)': {
      send: async (as, branchId) => {
        const { product, batch } = await batchIn(branchId === undefined || branchId === GHOST ? t.branch.id : branchId, { quantity: 10 });
        const response = await t.request('POST', '/inventory/adjust', {
          as,
          body: { product_id: product.id, batch_number: batch.batch_number, adjustment_quantity: -1, branch_id: branchId },
        });
        return {
          response,
          saved: async () => {
            const row = await t.db('inventory').where('id', batch.id).first();
            return Number(row.quantity_in_stock) === 9 ? row : null;
          },
        };
      },
    },
    'goods receipt (POST /goods-receipts)': {
      send: async (as, branchId) => {
        const product = await t.createProduct();
        const response = await t.request('POST', '/goods-receipts', {
          as,
          body: {
            supplier_id: supplier.id,
            branch_id: branchId,
            items: [{ product_id: product.id, batch_number: 'GRN-B', received_quantity: 1, unit_cost: 1, selling_price: 2 }],
          },
        });
        return { response, saved: () => t.db('goods_receipt_items as i').join('goods_receipts as gr', 'gr.id', 'i.grn_id').where('i.product_id', product.id).first('gr.branch_id') };
      },
    },
    'purchase order (POST /purchase-orders)': {
      send: async (as, branchId) => {
        const product = await t.createProduct();
        const response = await t.request('POST', '/purchase-orders', {
          as,
          body: { supplier_id: supplier.id, branch_id: branchId, items: [{ product_id: product.id, expected_quantity: 1, unit_cost: 1 }] },
        });
        return { response, saved: () => t.db('purchase_order_items as i').join('purchase_orders as po', 'po.id', 'i.po_id').where('i.product_id', product.id).first('po.branch_id') };
      },
    },
    'supplier invoice (POST /supplier-invoices)': {
      send: async (as, branchId) => {
        const product = await t.createProduct();
        const response = await t.request('POST', '/supplier-invoices', {
          as,
          body: { supplier_id: supplier.id, branch_id: branchId, items: [{ product_id: product.id, quantity: 1, unit_cost: 5 }] },
        });
        return { response, saved: () => t.db('supplier_invoice_items as i').join('supplier_invoices as si', 'si.id', 'i.invoice_id').where('i.product_id', product.id).first('si.branch_id') };
      },
    },
    'prescription (POST /prescriptions)': {
      send: async (as, branchId) => {
        const product = await t.createProduct();
        const response = await t.request('POST', '/prescriptions', {
          as,
          body: { branch_id: branchId, items: [{ product_id: product.id, quantity: 1 }] },
        });
        return { response, saved: () => t.db('prescription_items as i').join('prescriptions as p', 'p.id', 'i.prescription_id').where('i.product_id', product.id).first('p.branch_id') };
      },
    },
  };

  for (const [name, route] of Object.entries(ROUTES)) {
    describe(name, () => {
      it("goes to the user's own branch when no branch (or their own) is named", async () => {
        for (const asked of [undefined, t.branch.id]) {
          const { response, saved } = await route.send('pharmacist', asked);
          assert.ok([200, 201].includes(response.status), JSON.stringify(response.body));
          const row = await saved();
          assert.ok(row, 'saved');
          assert.equal(row.branch_id, t.branch.id);
        }
      });

      it('refuses anyone but an admin naming another branch, and saves nothing', async () => {
        const { response, saved } = await route.send('pharmacist', other.id);
        assert.equal(response.status, 403, JSON.stringify(response.body));
        assert.equal(response.body.error.code, 'BRANCH_FORBIDDEN');
        assert.ok(!(await saved()), 'nothing saved');
      });

      it('lets an admin name another branch of the pharmacy', async () => {
        const { response, saved } = await route.send('admin', other.id);
        assert.ok([200, 201].includes(response.status), JSON.stringify(response.body));
        assert.equal((await saved()).branch_id, other.id);
      });

      it('refuses a branch that does not exist, even for an admin, and saves nothing', async () => {
        for (const as of ['admin', 'pharmacist']) {
          const { response, saved } = await route.send(as, GHOST);
          assert.equal(response.status, 403, `${as}: ${JSON.stringify(response.body)}`);
          assert.equal(response.body.error.code, 'BRANCH_FORBIDDEN');
          assert.ok(!(await saved()), `${as}: nothing saved`);
        }
      });
    });
  }
});

describe('Changing a stock batch of another branch', () => {
  const ACTIONS = {
    dispose: (as, batch) => t.request('POST', `/inventory/${batch.id}/dispose`, { as, body: { reason: 'Expired' } }),
    'return to supplier': (as, batch) => t.request('POST', `/inventory/${batch.id}/return`, { as, body: { quantity: 1 } }),
    'change the price': (as, batch) => t.request('PATCH', `/inventory/${batch.id}`, { as, body: { selling_price: 99 } }),
  };

  for (const [name, act] of Object.entries(ACTIONS)) {
    it(`${name}: refused for a pharmacist of another branch, allowed for an admin and in the own branch`, async () => {
      const { batch } = await batchIn(other.id, { quantity: 9, selling_price: 5 });
      const movementsBefore = await t.count('stock_movements', { product_id: batch.product_id });

      const refused = await act('pharmacist', batch);
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(refused.body.error.code, 'BRANCH_FORBIDDEN');
      const row = await t.db('inventory').where('id', batch.id).first();
      assert.equal(Number(row.quantity_in_stock), 9);
      assert.equal(t.cedis(row.selling_price), 5);
      assert.equal(await t.count('stock_movements', { product_id: batch.product_id }), movementsBefore);

      assert.equal((await act('admin', batch)).status, 200);

      const own = (await batchIn(t.branch.id, { quantity: 9 })).batch;
      assert.equal((await act('pharmacist', own)).status, 200);
    });
  }
});

describe('Refunding a sale of another branch', () => {
  it('is refused for a pharmacist of another branch, and changes nothing', async () => {
    const { product, batch } = await batchIn(other.id, { quantity: 5, selling_price: 7 });
    const till = (await asOther('cashier', 'POST', '/cash-sessions/open', { opening_balance: 0 })).body.data;
    const sale = (await asOther('cashier', 'POST', '/sales', {
      payment_method: 'Cash',
      items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 2 }],
    })).body.data;
    const item = await t.db('sale_items').where('sale_id', sale.id).first();
    const returnsBefore = await t.count('returns');
    const refundBody = { sale_id: sale.id, refund_method: 'cash', items: [{ sale_item_id: item.id, quantity_returned: 1 }] };

    const refused = await t.request('POST', '/returns', { as: 'pharmacist', body: refundBody });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'BRANCH_FORBIDDEN');
    assert.match(refused.body.error.message, /another branch: refund it there/);
    assert.equal(await t.count('returns'), returnsBefore);
    assert.equal(await t.stockOf(batch), 3);
    const expected = (await asOther('cashier', 'GET', `/cash-sessions/${till.id}/expected`)).body.data;
    assert.equal(expected.cashRefunds, 0);

    // The sale's own branch refunds it; so may an admin, from that branch's till
    const there = await asOther('pharmacist', 'POST', '/returns', refundBody);
    assert.equal(there.status, 201, JSON.stringify(there.body));
    const byAdmin = await t.request('POST', '/returns', { as: 'admin', body: refundBody });
    assert.equal(byAdmin.status, 201, JSON.stringify(byAdmin.body));
    assert.equal(byAdmin.body.data.branch_id, other.id);
    assert.equal(byAdmin.body.data.cash_session_id, till.id);
  });
});

describe("A user's branch", () => {
  it('must be one of the pharmacy\'s branches', async () => {
    const created = await t.request('POST', '/users', {
      body: { username: 'second-shop', password: 'Password-123', role: 'cashier', branch_id: other.id },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.branch_id, other.id);

    const ghost = await t.request('POST', '/users', {
      body: { username: 'ghost-shop', password: 'Password-123', role: 'cashier', branch_id: GHOST },
    });
    assert.equal(ghost.status, 400);
    assert.equal(ghost.body.error.code, 'VALIDATION_ERROR');
    assert.equal(await t.count('users', { username: 'ghost-shop' }), 0);

    // A branch of another organization
    const foreignOrg = { id: helpers.generateId(), name: 'Elsewhere', created_at: helpers.now(), updated_at: helpers.now() };
    await t.db('organizations').insert(foreignOrg);
    const foreign = { id: helpers.generateId(), organization_id: foreignOrg.id, name: 'Elsewhere', is_main: 1, created_at: helpers.now() };
    await t.db('branches').insert(foreign);

    const userId = created.body.data.id;
    for (const branchId of [GHOST, foreign.id, null]) {
      const moved = await t.request('PUT', `/users/${userId}`, { body: { branch_id: branchId } });
      assert.equal(moved.status, 400, `${branchId}: ${JSON.stringify(moved.body)}`);
    }
    assert.equal((await t.db('users').where('id', userId).first()).branch_id, other.id);

    const back = await t.request('PUT', `/users/${userId}`, { body: { branch_id: t.branch.id } });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.data.branch_id, t.branch.id);
  });
});
