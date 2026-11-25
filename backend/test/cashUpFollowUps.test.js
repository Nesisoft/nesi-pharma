/**
 * Cash-up follow-ups to 1.2.0:
 * - GET /alerts/cash-session shows the drawer figures cash-up works out now
 *   (it showed the 0s stored until closing), for till users (their own
 *   tills) and cash_sessions.view_all (the branch's), not by
 *   reports.view_financial;
 * - refunds paid out while no till was open are reported on the cash-up page
 *   (GET /cash-sessions/sales-without-session -> refunds);
 * - GET /cash-sessions/till: the till a refund will be paid from;
 * - a till opened in a branch that doesn't exist can still be closed.
 *
 * Each test works in a branch of its own (newBranch()).
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

let t;
let helpers;
let clearPermissionCache;
let branchCount = 0;

before(async () => {
  t = await startTestServer();
  helpers = await import('../src/utils/helpers.js');
  ({ clearPermissionCache } = await import('../src/middleware/permissions.js'));
});

after(async () => {
  await t?.close();
});

const HOUR = 60 * 60 * 1000;
const hoursAgo = (hours) => new Date(Date.now() - hours * HOUR).toISOString();

async function newBranch() {
  branchCount += 1;
  const { generateId, now } = helpers;
  const branch = { id: generateId(), organization_id: t.organization.id, name: `Till branch ${branchCount}`, is_main: 0, created_at: now() };
  await t.db('branches').insert(branch);

  const users = {};
  const tokens = {};
  for (const [name, role] of [
    ['admin', 'admin'],
    ['cashier', 'cashier'],
    ['cashier2', 'cashier'],
    ['pharmacist', 'pharmacist'],
    ['accountant', 'accountant'],
    ['technician', 'technician'],
  ]) {
    const user = {
      id: generateId(),
      organization_id: t.organization.id,
      branch_id: branch.id,
      username: `${name}-till-${branchCount}`,
      password_hash: 'not used',
      full_name: `${name} ${branchCount}`,
      role,
      created_at: now(),
      updated_at: now(),
    };
    await t.db('users').insert(user);
    users[name] = user;
    tokens[name] = await t.tokenFor(user);
  }

  const request = (as, method, urlPath, body) => t.request(method, urlPath, { body, token: tokens[as] });

  async function setPermission(name, permission, granted) {
    await t.db('user_permissions').where({ user_id: users[name].id, permission }).delete();
    await t.db('user_permissions').insert({ id: generateId(), user_id: users[name].id, permission, granted });
    clearPermissionCache(users[name].id);
  }

  async function open(as, openingBalance = 0) {
    const { status, body } = await request(as, 'POST', '/cash-sessions/open', { opening_balance: openingBalance });
    assert.equal(status, 201, JSON.stringify(body));
    return body.data;
  }

  async function sell(as, { qty = 1, price = 10, paymentMethod = 'Cash', payments } = {}) {
    const product = await t.createProduct();
    const batchNumber = `T-${generateId().slice(0, 8)}`;
    await t.db('inventory').insert({
      id: generateId(),
      branch_id: branch.id,
      product_id: product.id,
      batch_number: batchNumber,
      expiry_date: '2099-12-31',
      quantity_in_stock: 100,
      cost_price: t.stored(price / 2),
      selling_price: t.stored(price),
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    const { status, body } = await request(as, 'POST', '/sales', {
      items: [{ product_id: product.id, batch_number: batchNumber, quantity: qty }],
      payment_method: paymentMethod,
      payments,
    });
    assert.equal(status, 201, JSON.stringify(body));
    const item = await t.db('sale_items').where('sale_id', body.data.id).first();
    return { ...body.data, item };
  }

  async function refund(as, sale, qty, refundMethod) {
    const { status, body } = await request(as, 'POST', '/returns', {
      sale_id: sale.id,
      refund_method: refundMethod,
      ...(await t.storeCreditCustomer(refundMethod)),
      items: [{ sale_item_id: sale.item.id, quantity_returned: qty }],
    });
    assert.equal(status, 201, JSON.stringify(body));
    return body.data;
  }

  return { branch, users, tokens, request, setPermission, open, sell, refund };
}

async function alerts(b, as, query = '') {
  const { status, body } = await b.request(as, 'GET', `/alerts/cash-session${query}`);
  assert.equal(status, 200, JSON.stringify(body));
  return body.data;
}

describe('GET /alerts/cash-session', () => {
  it("shows an open till's drawer as cash-up works it out now, not the 0s stored until closing", async () => {
    const b = await newBranch();
    const session = await b.open('cashier', 100);
    const sale = await b.sell('cashier', { qty: 5, price: 10 });
    // Paid out at the cashier's till
    await b.refund('pharmacist', sale, 2, 'cash');
    await t.db('cash_sessions').where('id', session.id).update({ opened_at: hoursAgo(9) });

    const { alerts: list } = await alerts(b, 'cashier');
    assert.equal(list.length, 1);
    const [alert] = list;
    assert.equal(alert.session_number, session.session_number);
    assert.equal(alert.severity, 'warning');
    assert.equal(alert.opening_balance, 100);
    assert.equal(alert.cash_sales, 50);
    assert.equal(alert.cash_refunds, 20);
    assert.equal(alert.expected_balance, 130);
    assert.equal(alert.transaction_count, 1);
    assert.equal(alert.refund_count, 1);

    // The same figures as the cash-up preview
    const expected = (await b.request('cashier', 'GET', `/cash-sessions/${session.id}/expected`)).body.data;
    assert.equal(alert.cash_sales, expected.cashSales);
    assert.equal(alert.cash_refunds, expected.cashRefunds);
    assert.equal(alert.expected_balance, expected.expectedBalance);
  });

  it("gives till users only their own tills, and cash_sessions.view_all the branch's", async () => {
    const b = await newBranch();
    const mine = await b.open('cashier', 10);
    const theirs = await b.open('cashier2', 20);
    await t.db('cash_sessions').whereIn('id', [mine.id, theirs.id]).update({ opened_at: hoursAgo(13) });

    const own = await alerts(b, 'cashier');
    assert.deepEqual(own.alerts.map((alert) => alert.id), [mine.id]);
    assert.equal(own.summary.scope, 'own');
    assert.equal(own.summary.total_open_sessions, 1);

    const all = await alerts(b, 'accountant');
    assert.deepEqual(all.alerts.map((alert) => alert.id).sort(), [mine.id, theirs.id].sort());
    assert.equal(all.summary.scope, 'branch');
    assert.equal(all.summary.critical_count, 2);
  });

  it("doesn't show other users' or other branches' tills to reports.view_financial without view_all", async () => {
    const b = await newBranch();
    const other = await newBranch();
    const otherTill = await other.open('cashier', 55);
    const localTill = await b.open('cashier', 5);
    await t.db('cash_sessions').whereIn('id', [otherTill.id, localTill.id]).update({ opened_at: hoursAgo(10) });
    await b.setPermission('pharmacist', 'reports.view_financial', 1);

    assert.deepEqual((await alerts(b, 'pharmacist')).alerts, []);
    // Asking for another branch without view_all gives the user's own branch
    assert.deepEqual((await alerts(b, 'pharmacist', `?branch_id=${other.branch.id}`)).alerts, []);
    // view_all may look at another branch of the organization
    const asked = await alerts(b, 'accountant', `?branch_id=${other.branch.id}`);
    assert.deepEqual(asked.alerts.map((alert) => alert.id), [otherTill.id]);
  });

  it('refuses a branch that is not one of the pharmacy\'s, and users with neither till key', async () => {
    const b = await newBranch();
    const ghost = await b.request('accountant', 'GET', '/alerts/cash-session?branch_id=no-such-branch');
    assert.equal(ghost.status, 403);
    assert.equal(ghost.body.error.code, 'BRANCH_FORBIDDEN');

    const technician = await b.request('technician', 'GET', '/alerts/cash-session');
    assert.equal(technician.status, 403);
  });

  it('takes 0 hours as a threshold (every open till) and ignores thresholds out of range', async () => {
    const b = await newBranch();
    const session = await b.open('cashier', 0);

    const zero = await alerts(b, 'cashier', '?long_session_hours=0&critical_session_hours=0');
    assert.deepEqual(zero.alerts.map((alert) => alert.id), [session.id]);
    assert.deepEqual(zero.summary.thresholds, { warning_hours: 0, critical_hours: 0 });

    const bad = await alerts(b, 'cashier', '?long_session_hours=abc&critical_session_hours=-1');
    assert.deepEqual(bad.summary.thresholds, { warning_hours: 8, critical_hours: 12 });
    assert.deepEqual(bad.alerts, []);
    const tooLong = await alerts(b, 'cashier', '?long_session_hours=1000');
    assert.equal(tooLong.summary.thresholds.warning_hours, 8);
  });

  it('leaves the figures out when asked (the hourly notification check doesn\'t show them)', async () => {
    const b = await newBranch();
    await b.open('cashier', 10);
    const { alerts: list } = await alerts(b, 'cashier', '?long_session_hours=0&with_figures=false');
    assert.equal(list.length, 1);
    assert.equal(list[0].cash_sales, null);
    assert.equal(list[0].expected_balance, null);
    assert.equal(list[0].opening_balance, 10);
  });
});

describe('Refunds paid out while no till was open', () => {
  async function withoutSession(b, as) {
    const { status, body } = await b.request(as, 'GET', '/cash-sessions/sales-without-session');
    assert.equal(status, 200, JSON.stringify(body));
    return body.data;
  }

  it('are counted on the cash-up page: cash in full, store credit not at all', async () => {
    const b = await newBranch();
    const till = await b.open('cashier', 50);
    const sale = await b.sell('cashier', { qty: 3, price: 30 });
    await b.request('cashier', 'POST', `/cash-sessions/${till.id}/close`, { closing_balance: 140 });

    const cashRefund = await b.refund('pharmacist', sale, 1, 'cash');
    assert.equal(cashRefund.cash_session_id, null);
    await b.refund('pharmacist', sale, 1, 'store_credit');

    const branch = await withoutSession(b, 'accountant');
    assert.equal(branch.scope, 'branch');
    assert.equal(branch.count, 0, 'the sale was in a till');
    assert.deepEqual(branch.refunds, { count: 1, cashTotal: 30 });

    // A user without view_all sees their own refunds only
    assert.deepEqual((await withoutSession(b, 'pharmacist')).refunds, { count: 1, cashTotal: 30 });
    assert.deepEqual((await withoutSession(b, 'cashier')).refunds, { count: 0, cashTotal: 0 });
  });

  it('count the cash share of an original-method refund, and nothing for a card sale', async () => {
    const b = await newBranch();
    const card = await b.sell('cashier', { qty: 1, price: 20, paymentMethod: 'Card' });
    await b.refund('pharmacist', card, 1, 'original_method');
    // 1.00 cash of a 3.00 sale, refunded a unit at a time: 0.33 + 0.33 + 0.34
    const split = await b.sell('cashier', {
      qty: 3,
      price: 1,
      paymentMethod: 'Mixed',
      payments: [
        { method: 'Cash', amount: 1 },
        { method: 'Card', amount: 2 },
      ],
    });
    for (let i = 0; i < 3; i += 1) {
      await b.refund('pharmacist', split, 1, 'original_method');
    }

    assert.deepEqual((await withoutSession(b, 'accountant')).refunds, { count: 3, cashTotal: 1 });
  });

  it('leave out refunds in a till, refunds found by the old rule, and refunds of other days', async () => {
    const b = await newBranch();
    const sale = await b.sell('cashier', { qty: 4, price: 10 });
    const { generateId } = helpers;

    // Linked to a till
    const till = await b.open('pharmacist', 0);
    await b.refund('pharmacist', sale, 1, 'cash');
    await b.request('pharmacist', 'POST', `/cash-sessions/${till.id}/close`, { closing_balance: 0 });

    // Saved before links existed, by the refunder while their till was open
    const oldTill = {
      id: generateId(),
      session_number: `CS-OLD-${b.branch.id.slice(0, 4)}`,
      branch_id: b.branch.id,
      user_id: b.users.cashier2.id,
      opening_balance: 0,
      status: 'closed',
      opened_at: hoursAgo(3),
      closed_at: hoursAgo(1),
      created_at: hoursAgo(3),
      updated_at: hoursAgo(1),
    };
    await t.db('cash_sessions').insert(t.storedMoney('cash_sessions', oldTill));
    const oldRow = (date, processedBy) => ({
      id: generateId(),
      branch_id: b.branch.id,
      sale_id: sale.id,
      sale_number: sale.sale_number,
      return_number: `RET-OLD-${generateId().slice(0, 6)}`,
      return_date: date,
      total_refund_amount: 10,
      refund_reason: 'Customer request',
      refund_method: 'cash',
      cash_session_id: null,
      processed_by: processedBy,
      created_at: date,
    });
    await t.db('returns').insert(t.storedMoney('returns', oldRow(hoursAgo(2), b.users.cashier2.id)));
    // Yesterday, with no till: not today's
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(12, 0, 0, 0);
    await t.db('returns').insert(t.storedMoney('returns', oldRow(yesterday.toISOString(), b.users.pharmacist.id)));

    assert.deepEqual((await withoutSession(b, 'accountant')).refunds, { count: 0, cashTotal: 0 });
  });
});

describe('GET /cash-sessions/till', () => {
  it("names the user's own till first, else the branch's newest, else none", async () => {
    const b = await newBranch();
    const till = async (as, query = '') => (await b.request(as, 'GET', `/cash-sessions/till${query}`)).body.data.till;

    assert.equal(await till('pharmacist'), null);
    const cashierTill = await b.open('cashier', 0);
    const shared = await till('pharmacist');
    assert.equal(shared.id, cashierTill.id);
    assert.equal(shared.own, false);
    assert.equal(shared.userName, b.users.cashier.full_name);

    const own = await b.open('pharmacist', 0);
    assert.equal((await till('pharmacist')).id, own.id);
    assert.equal((await till('pharmacist')).own, true);
  });

  it("uses the sale's branch and tells how much cash the sale took", async () => {
    const b = await newBranch();
    const other = await newBranch();
    const sale = await other.sell('cashier', {
      qty: 2,
      price: 10,
      paymentMethod: 'Mixed',
      payments: [
        { method: 'Cash', amount: 5 },
        { method: 'Card', amount: 15 },
      ],
    });
    const otherTill = await other.open('cashier2', 0);

    // An admin refunds there, from that branch's till
    const asAdmin = await b.request('admin', 'GET', `/cash-sessions/till?sale_id=${sale.id}`);
    assert.equal(asAdmin.status, 200, JSON.stringify(asAdmin.body));
    assert.equal(asAdmin.body.data.branchId, other.branch.id);
    assert.equal(asAdmin.body.data.till.id, otherTill.id);
    assert.deepEqual(asAdmin.body.data.sale, { id: sale.id, totalAmount: 20, cashPaid: 5, refundedSoFar: 0 });

    // Anyone else refunds in their own branch only
    const asPharmacist = await b.request('pharmacist', 'GET', `/cash-sessions/till?sale_id=${sale.id}`);
    assert.equal(asPharmacist.status, 403);
    assert.equal(asPharmacist.body.error.code, 'BRANCH_FORBIDDEN');

    const unknown = await b.request('pharmacist', 'GET', '/cash-sessions/till?sale_id=no-such-sale');
    assert.equal(unknown.status, 404);
  });
});

describe('A till opened in a branch that does not exist', () => {
  it('can be found, previewed and closed by its user, who can then open a till in their branch', async () => {
    const b = await newBranch();
    const { generateId, now } = helpers;
    const ghost = {
      id: generateId(),
      session_number: 'CS-GHOST-1',
      branch_id: 'no-such-branch',
      user_id: b.users.cashier.id,
      opening_balance: 10,
      status: 'open',
      opened_at: now(),
      created_at: now(),
      updated_at: now(),
    };
    await t.db('cash_sessions').insert(t.storedMoney('cash_sessions', ghost));

    assert.equal((await b.request('cashier', 'GET', '/cash-sessions/current')).body.data.id, ghost.id);
    const refused = await b.request('cashier', 'POST', '/cash-sessions/open', { opening_balance: 0 });
    assert.equal(refused.body.error.code, 'SESSION_EXISTS');

    const preview = await b.request('cashier', 'GET', `/cash-sessions/${ghost.id}/expected`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.data.expectedBalance, 10);

    // Another user can't reach it this way
    const byOther = await b.request('accountant', 'POST', `/cash-sessions/${ghost.id}/close`, { closing_balance: 10 });
    assert.equal(byOther.status, 404);

    const closed = await b.request('cashier', 'POST', `/cash-sessions/${ghost.id}/close`, { closing_balance: 10 });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.data.status, 'closed');
    assert.equal(closed.body.data.variance, 0);

    const reopened = await b.open('cashier', 0);
    assert.equal(reopened.branch_id, b.branch.id);
  });
});
