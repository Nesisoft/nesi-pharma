/**
 * Cash-up controls and supervisor approvals (1.5.0, migration 039,
 * services/controlSettings.js, services/approvals.js), with the defaults a
 * new pharmacy gets: blind cash count, GHS 5.00 tolerance, approval above a
 * 10% discount or a GHS 100.00 refund.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, TEST_PASSWORD } from './harness.js';

describe('Cash-up controls and approvals', () => {
  let t;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist', 'accountant'], controls: 'default' });
    await t.setPermission('cashier', 'pos.apply_discount', true);
    await t.setPermission('cashier', 'sales.process_refund', true);
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });

  async function openTill(role, openingBalance) {
    const { status, body } = await as(role, 'POST', '/cash-sessions/open', { opening_balance: openingBalance });
    assert.equal(status, 201, JSON.stringify(body));
    return body.data;
  }

  async function sell(role, { price = 10, discount = 0, approvalId } = {}) {
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: price });
    return as(role, 'POST', '/sales', {
      items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }],
      payment_method: 'Cash',
      discount_amount: discount || undefined,
      approval_id: approvalId,
    });
  }

  const approve = (role, body) => as(role, 'POST', '/approvals', body);

  it('gives the till the rules', async () => {
    const { body } = await as('cashier', 'GET', '/settings/runtime');
    assert.deepEqual(body.data.cashUp, { blindCount: true, varianceTolerance: 5 });
    assert.deepEqual(body.data.approvals, { discountPercent: 10, refundAmount: 100 });
  });

  it('counts by notes and coins, hides the expected cash from a cashier counting blind, and sends a till that is off for review', async () => {
    const till = await openTill('cashier', 100);
    assert.equal((await sell('cashier', { price: 10 })).status, 201);

    const blind = await as('cashier', 'GET', `/cash-sessions/${till.id}/expected`);
    assert.equal(blind.status, 200);
    assert.equal(blind.body.data.blind, true);
    assert.equal(blind.body.data.expectedBalance, undefined);
    assert.equal(blind.body.data.cashSales, undefined);
    const current = await as('cashier', 'GET', '/cash-sessions/calculate-expected');
    assert.equal(current.body.data.blind, true);
    assert.equal(current.body.data.expectedBalance, undefined);
    const supervisor = await as('admin', 'GET', `/cash-sessions/${till.id}/expected`);
    assert.equal(supervisor.body.data.expectedBalance, 110);
    assert.equal(supervisor.body.data.blind, false);

    // Bad counts are refused before anything closes
    assert.equal((await as('cashier', 'POST', `/cash-sessions/${till.id}/close`, { denominations: { n3: 1 } })).status, 400);
    assert.equal((await as('cashier', 'POST', `/cash-sessions/${till.id}/close`, { denominations: { n50: 1.5 } })).status, 400);
    assert.equal((await as('cashier', 'POST', `/cash-sessions/${till.id}/close`, { denominations: { n50: 2 }, closing_balance: 90 })).status, 400);

    // Counted blind: GHS 100 in two notes, 10 short. No reason needed; it goes for review
    const closed = await as('cashier', 'POST', `/cash-sessions/${till.id}/close`, { denominations: { n50: 2, p1: '' } });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.data.closing_balance, 100);
    assert.equal(closed.body.data.variance, -10);
    assert.deepEqual(closed.body.data.closing_denominations, { n50: 2 });
    assert.equal(closed.body.data.blind_count, true);
    assert.equal(closed.body.data.review_status, 'pending');

    const stats = await as('admin', 'GET', '/cash-sessions/stats');
    assert.equal(stats.body.data.pendingReviews, 1);
    const pending = await as('accountant', 'GET', '/cash-sessions?review=pending');
    assert.deepEqual(pending.body.data.map((row) => row.id), [till.id]);

    // Reviewed by someone with the permission, with what was found
    assert.equal((await as('cashier', 'POST', `/cash-sessions/${till.id}/review`, { notes: 'x' })).status, 403);
    assert.equal((await as('accountant', 'POST', `/cash-sessions/${till.id}/review`, {})).status, 400);
    const reviewed = await as('accountant', 'POST', `/cash-sessions/${till.id}/review`, { notes: 'Change given twice; cashier warned' });
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
    assert.equal(reviewed.body.data.review_status, 'reviewed');
    assert.equal(reviewed.body.data.reviewed_by, t.users.accountant.id);
    assert.equal((await as('accountant', 'POST', `/cash-sessions/${till.id}/review`, { notes: 'again' })).status, 409);
    assert.equal(await t.count('audit_logs', { entity_id: till.id, action: 'variance_reviewed' }), 1);
  });

  it('asks whoever could see the expected cash for a reason, and leaves small differences alone', async () => {
    const till = await openTill('admin', 50);
    const refused = await as('admin', 'POST', `/cash-sessions/${till.id}/close`, { closing_balance: 40 });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, 'VARIANCE_REASON_REQUIRED');
    const closed = await as('admin', 'POST', `/cash-sessions/${till.id}/close`, { closing_balance: 40, variance_reason: 'Paid the cleaner from the till' });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.data.variance_reason, 'Paid the cleaner from the till');
    assert.equal(closed.body.data.review_status, 'pending');
    assert.equal(closed.body.data.blind_count, false);

    const small = await openTill('admin', 50);
    const within = await as('admin', 'POST', `/cash-sessions/${small.id}/close`, { closing_balance: 47 });
    assert.equal(within.status, 200);
    assert.equal(within.body.data.review_status, null);

    // Blind count switched off: the cashier sees the expected cash
    await t.setSetting('blind_cash_count', 'false');
    try {
      const open = await openTill('cashier', 20);
      assert.equal((await as('cashier', 'GET', `/cash-sessions/${open.id}/expected`)).body.data.expectedBalance, 20);
      assert.equal((await as('cashier', 'POST', `/cash-sessions/${open.id}/close`, { closing_balance: 20 })).status, 200);
    } finally {
      await t.setSetting('blind_cash_count', 'true');
    }
  });

  it('needs a supervisor for a discount above the limit, once, up to the amount approved', async () => {
    assert.equal((await sell('cashier', { price: 100, discount: 10 })).status, 201, 'a 10% discount needs no approval');

    const needed = await sell('cashier', { price: 100, discount: 20 });
    assert.equal(needed.status, 403);
    assert.equal(needed.body.error.code, 'APPROVAL_REQUIRED');

    // Wrong password: refused, and it counts towards the supervisor's lockout
    const wrong = await approve('cashier', { action: 'discount', username: 'pharmacist', password: 'not it', amount: 20 });
    assert.equal(wrong.status, 401, JSON.stringify(wrong.body));
    assert.equal(wrong.body.error.code, 'APPROVER_REFUSED');
    assert.equal(Number((await t.db('users').where('id', t.users.pharmacist.id).first()).failed_sign_ins), 1);
    // Not themselves, and not someone without the permission
    assert.equal((await approve('cashier', { action: 'discount', username: 'cashier', password: TEST_PASSWORD, amount: 20 })).body.error.code, 'APPROVER_NOT_ALLOWED');
    assert.equal((await approve('cashier', { action: 'discount', username: 'accountant', password: TEST_PASSWORD, amount: 20 })).body.error.code, 'APPROVER_NOT_ALLOWED');

    const given = await approve('cashier', { action: 'discount', username: 'Pharmacist', password: TEST_PASSWORD, amount: 20 });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    assert.equal(given.body.data.approved_by_name, 'Test pharmacist');
    assert.equal(Number((await t.db('users').where('id', t.users.pharmacist.id).first()).failed_sign_ins), 0);

    // Another user can't use it, and it doesn't cover more than approved
    assert.equal((await sell('pharmacist', { price: 100, discount: 60, approvalId: given.body.data.approval_id })).status, 201, 'a pharmacist needs none');
    assert.equal((await sell('cashier', { price: 100, discount: 30, approvalId: given.body.data.approval_id })).body.error.code, 'APPROVAL_INVALID');

    const sold = await sell('cashier', { price: 100, discount: 20, approvalId: given.body.data.approval_id });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    const sale = await t.db('sales').where('id', sold.body.data.id).first();
    assert.equal(sale.discount_approved_by, t.users.pharmacist.id);
    assert.equal((await t.db('approvals').where('id', given.body.data.approval_id).first()).used_for, sale.id);
    assert.equal((await sell('cashier', { price: 100, discount: 20, approvalId: given.body.data.approval_id })).body.error.code, 'APPROVAL_INVALID', 'used once');

    // An approval runs out
    const late = await approve('cashier', { action: 'discount', username: 'pharmacist', password: TEST_PASSWORD, amount: 20 });
    await t.db('approvals').where('id', late.body.data.approval_id).update({ expires_at: '2000-01-01T00:00:00.000Z' });
    assert.equal((await sell('cashier', { price: 100, discount: 20, approvalId: late.body.data.approval_id })).body.error.code, 'APPROVAL_INVALID');
    assert.equal(await t.count('audit_logs', { action: 'approval_given' }), 2);
  });

  it('needs a supervisor for a refund above the limit', async () => {
    const big = await sell('cashier', { price: 150 });
    const item = await t.db('sale_items').where('sale_id', big.body.data.id).first();
    const body = { sale_id: big.body.data.id, refund_method: 'cash', items: [{ sale_item_id: item.id, quantity_returned: 1 }] };

    const preview = await as('cashier', 'POST', '/returns/preview', body);
    assert.equal(preview.body.data.needs_approval, true);
    assert.equal((await as('pharmacist', 'POST', '/returns/preview', body)).body.data.needs_approval, false);

    const needed = await as('cashier', 'POST', '/returns', body);
    assert.equal(needed.status, 403);
    assert.equal(needed.body.error.code, 'APPROVAL_REQUIRED');
    // A discount approval doesn't do for a refund
    const discountApproval = await approve('cashier', { action: 'discount', username: 'pharmacist', password: TEST_PASSWORD, amount: 150 });
    assert.equal((await as('cashier', 'POST', '/returns', { ...body, approval_id: discountApproval.body.data.approval_id })).body.error.code, 'APPROVAL_INVALID');

    const given = await approve('cashier', { action: 'refund', username: 'pharmacist', password: TEST_PASSWORD, amount: 150 });
    const refunded = await as('cashier', 'POST', '/returns', { ...body, approval_id: given.body.data.approval_id });
    assert.equal(refunded.status, 201, JSON.stringify(refunded.body));
    assert.equal((await t.db('returns').where('id', refunded.body.data.id).first()).approved_by, t.users.pharmacist.id);

    const small = await sell('cashier', { price: 50 });
    const smallItem = await t.db('sale_items').where('sale_id', small.body.data.id).first();
    const smallRefund = await as('cashier', 'POST', '/returns', { sale_id: small.body.data.id, refund_method: 'cash', items: [{ sale_item_id: smallItem.id, quantity_returned: 1 }] });
    assert.equal(smallRefund.status, 201, 'GHS 50 needs no approval');
  });

  it('can switch the approvals off', async () => {
    await t.setSetting('discount_approval_percent', '');
    await t.setSetting('refund_approval_amount', '');
    try {
      const { body } = await as('cashier', 'GET', '/settings/runtime');
      assert.deepEqual(body.data.approvals, { discountPercent: null, refundAmount: null });
      assert.equal((await sell('cashier', { price: 100, discount: 50 })).status, 201);
    } finally {
      await t.setSetting('discount_approval_percent', '10');
      await t.setSetting('refund_approval_amount', '100');
    }
  });
});
