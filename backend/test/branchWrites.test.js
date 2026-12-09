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

describe('Changing a purchasing record or prescription of another branch', () => {
  // Permissions the pharmacist lacks by default, for this test only
  const EXTRA = ['purchasing.approve', 'supplier_invoices.void', 'supplier_payments.create'];
  let docs;

  before(async () => {
    for (const key of EXTRA) await t.setPermission('pharmacist', key, 1);
    // The other branch's own pharmacist makes each record there
    const made = async (path, body) => {
      const answer = await asOther('pharmacist', 'POST', path, body);
      assert.ok([200, 201].includes(answer.status), `${path}: ${JSON.stringify(answer.body)}`);
      return answer.body.data;
    };
    const product = await t.createProduct();
    docs = {
      order: await made('/purchase-orders', { supplier_id: supplier.id, items: [{ product_id: product.id, expected_quantity: 2, unit_cost: 1 }] }),
      receipt: await made('/goods-receipts', {
        supplier_id: supplier.id,
        items: [{ product_id: product.id, batch_number: 'OTHER-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }],
      }),
      invoice: await made('/supplier-invoices', { supplier_id: supplier.id, items: [{ product_id: product.id, quantity: 1, unit_cost: 5 }] }),
      prescription: await made('/prescriptions', { items: [{ product_id: product.id, quantity: 1 }] }),
    };
  });

  after(async () => {
    for (const key of EXTRA) await t.setPermission('pharmacist', key, 0);
  });

  const statusOf = async (table, id) => (await t.db(table).where('id', id).first('status')).status;
  const refused = async (method, path, body) => {
    const answer = await t.request(method, path, { as: 'pharmacist', body });
    assert.equal(answer.status, 403, `${method} ${path}: ${JSON.stringify(answer.body)}`);
    assert.equal(answer.body.error.code, 'BRANCH_FORBIDDEN');
  };
  const allowed = async (method, path, body) => {
    const answer = await t.request(method, path, { as: 'admin', body });
    assert.ok([200, 201].includes(answer.status), `admin ${method} ${path}: ${JSON.stringify(answer.body)}`);
  };

  it('a purchase order: refused for a pharmacist of another branch, allowed for an admin', async () => {
    const path = `/purchase-orders/${docs.order.id}`;
    await refused('PUT', path, { notes: 'Changed' });
    await refused('PUT', `${path}/approve`);
    await refused('PUT', `${path}/cancel`, { reason: 'No' });
    assert.equal(await statusOf('purchase_orders', docs.order.id), 'draft');
    assert.equal((await t.db('purchase_orders').where('id', docs.order.id).first('notes')).notes ?? null, null);
    await allowed('PUT', `${path}/approve`);
    assert.equal(await statusOf('purchase_orders', docs.order.id), 'approved');
    await refused('PUT', `${path}/send`);
    assert.equal(await statusOf('purchase_orders', docs.order.id), 'approved');
  });

  it('a goods receipt: received only against an order of its own branch, posted and cancelled there', async () => {
    // Receiving the other branch's order here would change that order
    const lines = await t.db('purchase_order_items').where('po_id', docs.order.id);
    const against = await t.request('POST', '/goods-receipts', {
      as: 'pharmacist',
      body: {
        supplier_id: supplier.id,
        po_id: docs.order.id,
        items: [{ product_id: lines[0].product_id, po_item_id: lines[0].id, batch_number: 'HERE-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }],
      },
    });
    assert.equal(against.status, 400, JSON.stringify(against.body));
    assert.match(against.body.error.message, /another branch/);
    assert.equal(await t.count('goods_receipt_items', { batch_number: 'HERE-GRN' }), 0);

    const path = `/goods-receipts/${docs.receipt.id}`;
    await refused('PUT', `${path}/post`);
    await refused('PUT', `${path}/cancel`, { reason: 'No' });
    assert.equal(await statusOf('goods_receipts', docs.receipt.id), 'draft');
    assert.equal(await t.count('inventory', { batch_number: 'OTHER-GRN' }), 0);
    await allowed('PUT', `${path}/post`);
    assert.equal(await statusOf('goods_receipts', docs.receipt.id), 'posted');

    // Invoiced in its own branch only
    await refused('POST', `${path}/create-invoice`, {});
    const items = await t.db('goods_receipt_items').where('grn_id', docs.receipt.id);
    const invoiceHere = await t.request('POST', '/supplier-invoices', {
      as: 'pharmacist',
      body: { supplier_id: supplier.id, grn_id: docs.receipt.id, items: [{ product_id: items[0].product_id, grn_item_id: items[0].id, quantity: 1, unit_cost: 1 }] },
    });
    assert.equal(invoiceHere.status, 400, JSON.stringify(invoiceHere.body));
    assert.equal(await t.count('supplier_invoices', { grn_id: docs.receipt.id }), 0);
  });

  it('a supplier invoice: posted, paid and voided in its own branch', async () => {
    const path = `/supplier-invoices/${docs.invoice.id}`;
    await refused('POST', `${path}/post`);
    assert.equal(await statusOf('supplier_invoices', docs.invoice.id), 'draft');
    await allowed('POST', `${path}/post`);

    await refused('POST', '/supplier-payments', { invoice_id: docs.invoice.id, amount: 1, payment_method: 'cash' });
    await refused('PUT', `${path}/void`, { reason: 'No' });
    const invoice = await t.db('supplier_invoices').where('id', docs.invoice.id).first();
    assert.equal(invoice.status, 'posted');
    assert.equal(t.cedis(invoice.amount_paid), 0);
    assert.equal(await t.count('supplier_payments', { invoice_id: docs.invoice.id }), 0);
    await allowed('POST', '/supplier-payments', { invoice_id: docs.invoice.id, amount: 1, payment_method: 'cash' });
  });

  it('a prescription and its scans: changed in its own branch', async () => {
    const path = `/prescriptions/${docs.prescription.id}`;
    await refused('PUT', path, { notes: 'Changed' });
    await refused('POST', `${path}/cancel`, { reason: 'Wrong patient' });
    // A scan: another branch's prescription isn't even seen without the
    // permission to see every branch; seen with it, it is still not changed
    const scan = { entity_type: 'prescription', entity_id: docs.prescription.id, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64') };
    assert.equal((await t.request('POST', '/attachments', { as: 'pharmacist', body: scan })).status, 404);
    await t.setPermission('pharmacist', 'reports.view_all_branches', 1);
    try {
      await refused('POST', '/attachments', scan);
    } finally {
      await t.setPermission('pharmacist', 'reports.view_all_branches', 0);
    }
    assert.equal(await statusOf('prescriptions', docs.prescription.id), 'pending');
    assert.equal(await t.count('attachments', { entity_id: docs.prescription.id }), 0);
    await allowed('POST', `${path}/cancel`, { reason: 'Wrong patient' });
    assert.equal(await statusOf('prescriptions', docs.prescription.id), 'cancelled');
  });
});
