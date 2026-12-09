/**
 * Plan features on the server (middleware/features.js): routes that belong
 * to a plan feature refuse a pharmacy whose plan doesn't include it
 * (403 FEATURE_NOT_IN_PLAN), whatever feature_config says.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';
import { FULL_PLAN } from './licenceSigning.js';
import { generateId } from '../src/utils/helpers.js';

describe('Plan features on the server', () => {
  let t;

  const refused = async (method, path, body) => {
    const { status, body: answer } = await t.request(method, path, { body });
    assert.equal(status, 403, `${method} ${path}: ${JSON.stringify(answer)}`);
    assert.equal(answer.error.code, 'FEATURE_NOT_IN_PLAN', `${method} ${path}`);
    return answer;
  };
  const allowed = async (method, path, body) => {
    const { status, body: answer } = await t.request(method, path, { body });
    assert.notEqual(answer?.error?.code, 'FEATURE_NOT_IN_PLAN', `${method} ${path}: ${JSON.stringify(answer)}`);
    return { status, answer };
  };

  before(async () => {
    t = await startTestServer({ plan: 'free' });
  });

  after(async () => {
    await t?.close();
  });

  it('refuses on the free plan what the free plan does not include, naming the feature', async () => {
    const answer = await refused('GET', '/customers');
    assert.match(answer.error.message, /^Customer Management isn't included in this pharmacy's plan\./);
    for (const [method, path] of [
      ['GET', '/prescriptions'],
      ['GET', '/purchase-orders'],
      ['GET', '/goods-receipts'],
      ['GET', '/supplier-invoices'],
      ['GET', '/supplier-payments'],
      ['GET', '/supplier-returns'],
      ['GET', '/supplier-invoices/aging'],
      ['GET', '/expenses'],
      ['POST', '/expenses'],
      ['GET', '/audit-logs'],
      ['GET', '/held-carts'],
      ['GET', '/notifications'],
      ['POST', '/notifications/check'],
      ['POST', '/suppliers'],
      ['POST', '/returns'],
      ['POST', '/returns/preview'],
      ['POST', '/cash-sessions/open'],
      ['GET', '/alerts/expiry'],
      ['GET', '/alerts/expiry/summary'],
      ['GET', '/alerts/stock'],
      ['GET', '/alerts/stock/reorder-list'],
      ['GET', '/reports/sales-summary'],
      ['GET', '/reports/top-products'],
      ['GET', '/reports/inventory-value'],
      ['GET', '/reports/period-comparison'],
      ['GET', '/reports/daily-trend'],
      ['GET', '/reports/fefo-recommendations'],
      // Every branch side by side: the cloud edition's (Cloud Sync)
      ['GET', '/reports/branches'],
    ]) {
      await refused(method, path, method === 'GET' ? undefined : {});
    }
  });

  it('leaves the basics and shared lists open on the free plan', async () => {
    for (const path of ['/reports/dashboard-stats', '/alerts/stock/summary', '/suppliers', '/inventory', '/sales', '/cash-sessions/current']) {
      const { status } = await allowed('GET', path);
      assert.equal(status, 200, path);
    }
    // The free plan has Stock Adjustments: the request gets past the plan check
    await allowed('POST', '/inventory/adjust', {});
    // and so stock takes (the same feature)
    assert.equal((await allowed('GET', '/stock-takes')).status, 200);
  });

  it('refuses discounts, split payments and barcode lookups the free plan does not include', async () => {
    const product = await t.createProduct({ name: 'Plan sale product' });
    const batch = await t.createBatch(product, { quantity: 20, selling_price: 10 });
    const line = { product_id: product.id, batch_number: batch.batch_number, quantity: 1 };

    const plain = await t.request('POST', '/sales', { body: { items: [line], payment_method: 'Cash' } });
    assert.equal(plain.status, 201, 'a plain sale needs no plan feature');

    let answer = await refused('POST', '/sales', { items: [line], payment_method: 'Cash', discount_amount: 1 });
    assert.match(answer.error.message, /^Discounts isn't included/);
    await refused('POST', '/sales', { items: [{ ...line, discount_amount: 1 }], payment_method: 'Cash' });
    answer = await refused('POST', '/sales', {
      items: [line],
      payments: [
        { method: 'Cash', amount: 4 },
        { method: 'Mobile Money', amount: 6 },
      ],
    });
    assert.match(answer.error.message, /^Multi-Payment isn't included/);
    assert.equal(await t.count('sales'), 1, 'nothing refused was saved');

    await refused('GET', '/products?barcode=6001234567890');
    await refused('GET', '/sales/pos-products?barcode=6001234567890');
    // A barcode typed into the search still finds the product, like any text
    assert.equal((await allowed('GET', '/products?search=Plan%20sale')).status, 200);
  });

  it('lets a till opened before be closed while Cash Reconciliation is not in the plan', async () => {
    const till = {
      id: generateId(),
      session_number: 'CS-OLD-1',
      branch_id: t.branch.id,
      user_id: t.users.admin.id,
      opening_balance: 0,
      status: 'open',
      opened_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    await t.db('cash_sessions').insert(t.storedMoney('cash_sessions', till));
    const { status, answer } = await allowed('POST', `/cash-sessions/${till.id}/close`, { closing_balance: 0 });
    assert.equal(status, 200, JSON.stringify(answer));
    await refused('POST', `/cash-sessions/${till.id}/movements`, { kind: 'pay_in', amount: 5, reason: 'Change' });
  });

  it('switches nothing on when feature_config is edited in the database', async () => {
    await t.db('system_settings').where('setting_key', 'feature_config').delete();
    await t.db('system_settings').insert({
      id: generateId(),
      organization_id: t.organization.id,
      setting_key: 'feature_config',
      setting_value: JSON.stringify({ ...FULL_PLAN }),
      setting_type: 'json',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await refused('GET', '/customers');
    await refused('POST', '/returns', {});
  });

  it('lets a list another feature picks from be read with that feature, but not written', async () => {
    const plan = { ...FULL_PLAN, purchaseOrders: false, supplierInvoicing: false, suppliers: false };
    const stored = await t.request('POST', '/licenses/store', {
      body: t.storeBody({ licenseKey: 'TEST-GRN-ONLY-0000-0001', features: plan }),
    });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));

    assert.equal((await allowed('GET', '/purchase-orders')).status, 200, 'goods receiving picks a purchase order');
    await refused('POST', '/purchase-orders', {});
    assert.equal((await allowed('GET', '/goods-receipts')).status, 200);
    await refused('GET', '/supplier-invoices');
    await refused('POST', '/suppliers', {});
    assert.equal((await allowed('GET', '/customers')).status, 200);
  });

  it('allows everything on a plan with every feature', async () => {
    await t.useFullPlan();
    for (const path of ['/customers', '/prescriptions', '/purchase-orders', '/supplier-invoices', '/audit-logs', '/held-carts', '/notifications', '/alerts/stock', '/reports/sales-summary', '/reports/period-comparison', '/products?barcode=6001234567890']) {
      const { status } = await allowed('GET', path);
      assert.equal(status, 200, path);
    }
    const product = await t.createProduct({ name: 'Full plan sale product' });
    const batch = await t.createBatch(product, { quantity: 20, selling_price: 10 });
    const sale = await t.request('POST', '/sales', {
      body: {
        items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }],
        discount_amount: 1,
        payments: [
          { method: 'Cash', amount: 4 },
          { method: 'Mobile Money', amount: 5 },
        ],
      },
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
  });

  it('gives features newer than the saved switches the plan\'s value until the plan is applied again', async () => {
    await t.useFullPlan();
    const row = await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: 'feature_config' }).first();
    const saved = JSON.parse(row.setting_value);
    delete saved.discounts;
    delete saved.multiPayment;
    saved.customers = false;
    await t.db('system_settings').where('id', row.id).update({ setting_value: JSON.stringify(saved) });

    const { body } = await t.request('GET', '/licenses/features');
    assert.equal(body.data.features.discounts, true, 'new in the app and in the plan: on');
    assert.equal(body.data.features.multiPayment, true);
    assert.equal(body.data.features.customers, false, 'the pharmacy\'s own switch stays');
  });
});
