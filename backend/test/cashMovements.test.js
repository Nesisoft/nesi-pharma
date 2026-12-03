/**
 * Pay-ins and pay-outs at the till (migration 034, routes/cashSessions.js):
 * cash put into or taken out of a drawer for other reasons than a sale. They
 * count in the expected cash, are saved when the till closes, need
 * cash_sessions.pay_in_out (admins, pharmacists), and are in the audit trail.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, NOT_WHOLE_PESEWAS } from './harness.js';

let t;

before(async () => {
  t = await startTestServer();
});

after(async () => {
  await t?.close();
});

const open = async (as, opening_balance = 100) => {
  const answer = await t.request('POST', '/cash-sessions/open', { as, body: { opening_balance } });
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  return answer.body.data;
};
const move = (session, body, as = 'pharmacist') => t.request('POST', `/cash-sessions/${session.id}/movements`, { as, body });
const expected = async (session, as = 'pharmacist') => (await t.request('GET', `/cash-sessions/${session.id}/expected`, { as })).body.data;

beforeEach(async () => {
  for (const table of ['cash_movements', 'cash_sessions', 'audit_logs']) await t.db(table).delete();
});

describe('Pay-ins and pay-outs', () => {
  it('count in the expected cash: opening + cash sales - refunds + pay-ins - pay-outs', async () => {
    const till = await open('pharmacist', 100);
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 10, selling_price: 20 });
    const sold = await t.request('POST', '/sales', {
      as: 'pharmacist',
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }] },
    });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));

    const payIn = await move(till, { direction: 'in', amount: '50.00', reason: 'Change brought from the bank' });
    assert.equal(payIn.status, 201, JSON.stringify(payIn.body));
    assert.equal(payIn.body.data.amount, 50);
    assert.equal(payIn.body.data.user_name, 'Test pharmacist');
    const payOut = await move(till, { direction: 'out', amount: 30.5, reason: '  Paid the delivery driver  ' });
    assert.equal(payOut.status, 201, JSON.stringify(payOut.body));
    assert.equal(payOut.body.data.reason, 'Paid the delivery driver');

    const figures = await expected(till);
    assert.equal(figures.openingBalance, 100);
    assert.equal(figures.cashSales, 20);
    assert.equal(figures.payIns, 50);
    assert.equal(figures.payOuts, 30.5);
    assert.equal(figures.expectedBalance, 139.5);

    // Newest first, for the till's user
    const list = await t.request('GET', `/cash-sessions/${till.id}/movements`, { as: 'pharmacist' });
    assert.deepEqual(list.body.data.map((m) => [m.direction, m.amount, m.reason]), [
      ['out', 30.5, 'Paid the delivery driver'],
      ['in', 50, 'Change brought from the bank'],
    ]);

    // In the audit trail
    const audit = await t.db('audit_logs').whereIn('action', ['pay_in', 'pay_out']).orderBy('created_at').pluck('description');
    assert.equal(audit.length, 2);
    assert.match(audit[0], /^Pay-in of 50\.00 at till CS-\d{4}-\d+: Change brought from the bank$/);
    assert.match(audit[1], /^Pay-out of 30\.50 at till CS-\d{4}-\d+: Paid the delivery driver$/);
  });

  it('are saved when the till closes, so the difference counts them', async () => {
    const till = await open('pharmacist', 100);
    await move(till, { direction: 'in', amount: 20, reason: 'Float top-up' });
    await move(till, { direction: 'out', amount: 45, reason: 'Bought cleaning supplies' });

    const closed = await t.request('POST', `/cash-sessions/${till.id}/close`, { as: 'pharmacist', body: { closing_balance: 75 } });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.data.expected_balance, 75);
    assert.equal(closed.body.data.variance, 0);
    assert.equal(closed.body.data.pay_ins, 20);
    assert.equal(closed.body.data.pay_outs, 45);

    // A closed till keeps its saved figures, and takes no more
    const figures = await expected(till);
    assert.equal(figures.payIns, 20);
    assert.equal(figures.payOuts, 45);
    const late = await move(till, { direction: 'in', amount: 5, reason: 'Late' });
    assert.equal(late.status, 400);
    assert.equal(late.body.error.code, 'INVALID_STATUS');
  });

  it('a pay-out can\'t be more than the drawer should hold', async () => {
    const till = await open('pharmacist', 40);
    const tooMuch = await move(till, { direction: 'out', amount: 40.01, reason: 'Rent' });
    assert.equal(tooMuch.status, 400);
    assert.equal(tooMuch.body.error.code, 'NOT_ENOUGH_CASH');
    assert.match(tooMuch.body.error.message, /should hold only 40\.00/);
    assert.equal((await move(till, { direction: 'out', amount: 40, reason: 'All of it to the bank' })).status, 201);
  });

  it('needs a direction, an amount above 0 in whole pesewas, and a reason', async () => {
    const till = await open('pharmacist');
    const refused = async (body, text) => {
      const answer = await move(till, body);
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.match(answer.body.error.message, text);
    };
    await refused({ direction: 'sideways', amount: 5, reason: 'x' }, /pay-in or a pay-out/);
    await refused({ direction: 'in', amount: 0, reason: 'x' }, /must be more than 0/);
    await refused({ direction: 'in', amount: -5, reason: 'x' }, /can't be negative/);
    await refused({ direction: 'in', amount: '12.505', reason: 'x' }, /2 decimal places/);
    await refused({ direction: 'in', amount: 5, reason: '   ' }, /Say what the cash was for/);
    assert.equal(await t.count('cash_movements'), 0);
  });

  it('only with the permission, at the user\'s own till unless they may close others\'', async () => {
    const cashierTill = await open('cashier');
    // Cashiers don't have cash_sessions.pay_in_out by default
    assert.equal((await move(cashierTill, { direction: 'in', amount: 5, reason: 'x' }, 'cashier')).status, 403);
    // A pharmacist can't use someone else's till
    const other = await move(cashierTill, { direction: 'in', amount: 5, reason: 'x' }, 'pharmacist');
    assert.equal(other.status, 403);
    assert.match(other.body.error.message, /your own till/);
    // An administrator can
    assert.equal((await move(cashierTill, { direction: 'in', amount: 5, reason: 'Change' }, 'admin')).status, 201);
    // Given the permission, the cashier can at their own till
    await t.setPermission('cashier', 'cash_sessions.pay_in_out', true);
    try {
      assert.equal((await move(cashierTill, { direction: 'out', amount: 5, reason: 'Water for the shop' }, 'cashier')).status, 201);
    } finally {
      await t.setPermission('cashier', 'cash_sessions.pay_in_out', false);
    }
    // Another user's list is hidden without view_all
    assert.equal((await t.request('GET', `/cash-sessions/${cashierTill.id}/movements`, { as: 'pharmacist' })).status, 404);
  });

  it('are stored as whole pesewas', async () => {
    const till = await open('pharmacist');
    await assert.rejects(
      t.db('cash_movements').insert({
        id: 'm1', organization_id: t.organization.id, branch_id: t.branch.id, cash_session_id: till.id,
        user_id: t.users.pharmacist.id, direction: 'in', amount: 12.5, reason: 'cedis by mistake', created_at: new Date().toISOString(),
      }),
      NOT_WHOLE_PESEWAS
    );
    await assert.rejects(t.db('cash_sessions').where('id', till.id).update({ pay_ins: 1.5 }), NOT_WHOLE_PESEWAS);
  });
});
