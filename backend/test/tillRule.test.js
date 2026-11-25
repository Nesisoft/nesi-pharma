/**
 * "Require cash session for POS" on the server (owner's decision): only
 * while the setting is on AND the plan has Cash Reconciliation,
 * - POST /sales needs the seller's own open till (409 CASH_SESSION_REQUIRED);
 * - a refund that pays out cash needs an open till in the branch.
 * Without the rule nothing is refused for want of a till (1.2.0).
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let t;
let helpers;

before(async () => {
  t = await startTestServer();
  helpers = await import('../src/utils/helpers.js');
  await storeLicence();
});

after(async () => {
  await t?.close();
});

// A licence whose plan includes cash-up and refunds: Settings > Features can
// only switch on what the licence allows
async function storeLicence() {
  const { status, body } = await t.request('POST', '/licenses/store', {
    // Signed for this PC, as activation answers it
    body: t.storeBody({
      licenseKey: 'PLAN-CASH-UP-TEST-0001',
      plan: 'standard',
      features: { cashReconciliation: true, salesRefund: true, maxUsers: -1, maxBranches: -1, maxProducts: -1 },
    }),
  });
  assert.equal(status, 201, JSON.stringify(body));
}

async function saveSetting(key, value, type) {
  const { status, body } = await t.request('POST', '/system-settings', {
    body: { setting_key: key, setting_value: value, setting_type: type },
  });
  assert.ok(status === 200 || status === 201, JSON.stringify(body));
}

async function setRule({ setting, feature }) {
  await saveSetting('require_cash_session', setting ? 'true' : 'false', 'boolean');
  await saveSetting('feature_config', { cashReconciliation: feature, salesRefund: true }, 'json');
}

async function openTill(as) {
  const { status, body } = await t.request('POST', '/cash-sessions/open', { as, body: { opening_balance: 0 } });
  assert.equal(status, 201, JSON.stringify(body));
  return body.data;
}

async function closeTill(as, session) {
  const { status, body } = await t.request('POST', `/cash-sessions/${session.id}/close`, { as, body: { closing_balance: 0 } });
  assert.equal(status, 200, JSON.stringify(body));
}

async function newLine(quantity = 10, price = 10) {
  const product = await t.createProduct();
  const batch = await t.createBatch(product, { quantity, selling_price: price });
  return { product, batch, line: { product_id: product.id, batch_number: batch.batch_number } };
}

function sell(as, line, { quantity = 1, payments, paymentMethod = 'Cash', idempotencyKey } = {}) {
  return t.request('POST', '/sales', {
    as,
    body: {
      items: [{ ...line, quantity }],
      payment_method: paymentMethod,
      payments,
      idempotency_key: idempotencyKey,
    },
  });
}

async function saleWithoutRule(as, options) {
  const { line } = await newLine();
  const { status, body } = await sell(as, line, options);
  assert.equal(status, 201, JSON.stringify(body));
  const item = await t.db('sale_items').where('sale_id', body.data.id).first();
  return { ...body.data, item };
}

async function refund(as, sale, refundMethod, quantity = 1) {
  return t.request('POST', '/returns', {
    as,
    body: {
      sale_id: sale.id,
      refund_method: refundMethod,
      ...(await t.storeCreditCustomer(refundMethod)),
      items: [{ sale_item_id: sale.item.id, quantity_returned: quantity }],
    },
  });
}

async function closeAllTills() {
  await t.db('cash_sessions').where('status', 'open').update({ status: 'closed', closed_at: helpers.now() });
}

describe('Require cash session on the server', () => {
  beforeEach(async () => {
    await closeAllTills();
    await setRule({ setting: false, feature: true });
  });

  describe('sales', () => {
    it('are refused without the seller\'s own open till when the rule is on, and nothing is saved', async () => {
      await setRule({ setting: true, feature: true });
      const { batch, line } = await newLine(10);
      const salesBefore = await t.count('sales');
      const countersBefore = await t.count('document_counters');

      const { status, body } = await sell('cashier', line, { quantity: 2 });

      assert.equal(status, 409, JSON.stringify(body));
      assert.equal(body.error.code, 'CASH_SESSION_REQUIRED');
      assert.match(body.error.message, /^Open your till first/);
      assert.equal(await t.count('sales'), salesBefore);
      assert.equal(await t.stockOf(batch), 10);
      assert.equal(await t.count('document_counters'), countersBefore);
    });

    it('go through once the seller opens a till, into that till', async () => {
      await setRule({ setting: true, feature: true });
      const till = await openTill('cashier');
      const { line } = await newLine();
      const { status, body } = await sell('cashier', line);
      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.cash_session_id, till.id);
    });

    it("need the seller's own till: another user's open till in the branch is not enough", async () => {
      await setRule({ setting: true, feature: true });
      await openTill('cashier');
      const { line } = await newLine();
      const { status, body } = await sell('pharmacist', line);
      assert.equal(status, 409, JSON.stringify(body));
      assert.equal(body.error.code, 'CASH_SESSION_REQUIRED');
    });

    it('say where the till is when the seller\'s open till is in another branch', async () => {
      await setRule({ setting: true, feature: true });
      const other = { id: helpers.generateId(), organization_id: t.organization.id, name: 'Old branch', is_main: 0, created_at: helpers.now() };
      await t.db('branches').insert(other);
      await t.db('cash_sessions').insert({
        id: helpers.generateId(),
        session_number: 'CS-OLD-BRANCH',
        branch_id: other.id,
        user_id: t.users.cashier.id,
        opening_balance: 0,
        status: 'open',
        opened_at: helpers.now(),
        created_at: helpers.now(),
        updated_at: helpers.now(),
      });
      const { line } = await newLine();
      const { status, body } = await sell('cashier', line);
      assert.equal(status, 409);
      assert.match(body.error.message, /Your open till is in another branch/);
    });

    it('are not refused when the setting is off, or when the plan has no Cash Reconciliation', async () => {
      for (const rule of [{ setting: false, feature: true }, { setting: true, feature: false }]) {
        await setRule(rule);
        const { line } = await newLine();
        const { status, body } = await sell('cashier', line);
        assert.equal(status, 201, `${JSON.stringify(rule)}: ${JSON.stringify(body)}`);
        assert.equal(body.data.cash_session_id, null);
      }
    });

    it('a repeated checkout still gets its sale after the till was closed', async () => {
      await setRule({ setting: true, feature: true });
      const till = await openTill('cashier');
      const { line } = await newLine();
      const first = await sell('cashier', line, { idempotencyKey: 'till-rule-replay-1' });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      await closeTill('cashier', till);

      const again = await sell('cashier', line, { idempotencyKey: 'till-rule-replay-1' });
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(again.body.data.id, first.body.data.id);
    });
  });

  describe('refunds', () => {
    it('that pay out cash are refused with no till open in the branch, and nothing is saved', async () => {
      const sale = await saleWithoutRule('cashier', { quantity: 2 });
      await setRule({ setting: true, feature: true });
      const returnsBefore = await t.count('returns');

      for (const method of ['cash', 'original_method']) {
        const { status, body } = await refund('pharmacist', sale, method);
        assert.equal(status, 409, `${method}: ${JSON.stringify(body)}`);
        assert.equal(body.error.code, 'CASH_SESSION_REQUIRED');
        assert.match(body.error.message, /No till is open in this branch\. This refund pays out 10\.00 in cash/);
      }
      assert.equal(await t.count('returns'), returnsBefore);
      const saleRow = await t.db('sales').where('id', sale.id).first();
      assert.equal(saleRow.status, 'completed');
      assert.equal(Number(saleRow.refund_total), 0);
    });

    it('that pay out no cash go through without a till: store credit, or the original method on a card sale', async () => {
      const cashSale = await saleWithoutRule('cashier');
      const cardSale = await saleWithoutRule('cashier', { paymentMethod: 'Card' });
      await setRule({ setting: true, feature: true });

      const credit = await refund('pharmacist', cashSale, 'store_credit');
      assert.equal(credit.status, 201, JSON.stringify(credit.body));
      const card = await refund('pharmacist', cardSale, 'original_method');
      assert.equal(card.status, 201, JSON.stringify(card.body));
    });

    it("are paid from any open till in the branch (a pharmacist at the cashier's till)", async () => {
      const sale = await saleWithoutRule('cashier');
      await setRule({ setting: true, feature: true });
      const till = await openTill('cashier');

      const { status, body } = await refund('pharmacist', sale, 'cash');
      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.cash_session_id, till.id);
    });

    it('are not refused when the rule is off (1.2.0)', async () => {
      const sale = await saleWithoutRule('cashier');
      await setRule({ setting: true, feature: false });
      const { status, body } = await refund('pharmacist', sale, 'cash');
      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.cash_session_id, null);
    });
  });

  it('GET /cash-sessions/till tells the refund dialog whether a cash refund needs a till', async () => {
    await setRule({ setting: true, feature: true });
    let { body } = await t.request('GET', '/cash-sessions/till', { as: 'pharmacist' });
    assert.equal(body.data.cashRefundNeedsTill, true);
    assert.equal(body.data.till, null);

    await setRule({ setting: true, feature: false });
    ({ body } = await t.request('GET', '/cash-sessions/till', { as: 'pharmacist' }));
    assert.equal(body.data.cashRefundNeedsTill, false);
  });
});
