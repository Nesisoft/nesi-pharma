/**
 * Cash-up: which sales and refunds go through a till, the expected cash in
 * the drawer (preview and close), closing, the totals and who sees what.
 *
 * Each test works in a branch of its own (newBranch()), so open sessions of
 * one test never take the sales of another.
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import knex from 'knex';
import { makeTempDir, removeDir, buildPharmacyDatabase, migrationsFrom, queryFile, MIGRATIONS_DIR } from './backupFixtures.js';
import { documentRow, insertIntoFile, ownerOf } from './documentFixtures.js';
import { isSqlite } from '../src/db/dialect.js';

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

// The figures the preview shows and the close saves
const FIGURES = ['openingBalance', 'cashSales', 'cashRefunds', 'expectedBalance', 'transactionCount', 'refundCount'];
const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));

/**
 * A branch of the test organization with one user per role (and a second
 * cashier), its own stock and helpers that act as those users
 */
async function newBranch() {
  branchCount += 1;
  const { generateId, now } = helpers;
  const branch = {
    id: generateId(),
    organization_id: t.organization.id,
    name: `Branch ${branchCount}`,
    is_main: 0,
    created_at: now(),
  };
  await t.db('branches').insert(branch);

  const users = {};
  const tokens = {};
  for (const [name, role] of [
    ['admin', 'admin'],
    ['cashier', 'cashier'],
    ['cashier2', 'cashier'],
    ['pharmacist', 'pharmacist'],
    ['accountant', 'accountant'],
  ]) {
    const user = {
      id: generateId(),
      organization_id: t.organization.id,
      branch_id: branch.id,
      username: `${name}-${branchCount}`,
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

  async function request(as, method, urlPath, body) {
    return t.request(method, urlPath, { body, token: tokens[as] });
  }

  async function setPermission(name, permission, granted) {
    await t.db('user_permissions').where({ user_id: users[name].id, permission }).delete();
    await t.db('user_permissions').insert({ id: generateId(), user_id: users[name].id, permission, granted });
    clearPermissionCache(users[name].id);
  }

  async function open(as, openingBalance) {
    const { status, body } = await request(as, 'POST', '/cash-sessions/open', { opening_balance: openingBalance });
    assert.equal(status, 201, JSON.stringify(body));
    return body.data;
  }

  // A sale of qty units at price each from a new batch of this branch
  async function sell(as, { qty = 1, price = 10, paymentMethod = 'Cash', payments } = {}) {
    const product = await t.createProduct();
    const batchNumber = `B-${generateId().slice(0, 8)}`;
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

  async function expected(as, session) {
    const { status, body } = await request(as, 'GET', `/cash-sessions/${session.id}/expected`);
    assert.equal(status, 200, JSON.stringify(body));
    return body.data;
  }

  async function close(as, session, closingBalance) {
    return request(as, 'POST', `/cash-sessions/${session.id}/close`, { closing_balance: closingBalance });
  }

  // A row as an older version saved it: no cash session link
  async function insertOldSale(fields) {
    const sale = {
      id: generateId(),
      branch_id: branch.id,
      sale_number: `OLD-${generateId()}`,
      sale_date: now(),
      subtotal: fields.total_amount,
      payment_method: 'Cash',
      status: 'completed',
      created_by: users.cashier.id,
      created_at: now(),
      updated_at: now(),
      ...fields,
    };
    await t.db('sales').insert(t.storedMoney('sales', sale));
    return sale;
  }

  async function insertOldRefund(fields) {
    const refundRow = {
      id: generateId(),
      branch_id: branch.id,
      sale_id: generateId(),
      return_number: `OLD-${generateId()}`,
      return_date: now(),
      refund_reason: 'Test',
      refund_method: 'cash',
      processed_by: users.cashier.id,
      created_at: now(),
      ...fields,
    };
    await t.db('returns').insert(t.storedMoney('returns', refundRow));
    return refundRow;
  }

  async function insertClosedSession(as, fields) {
    const session = {
      id: generateId(),
      session_number: `OLD-${generateId()}`,
      branch_id: branch.id,
      user_id: users[as].id,
      opening_balance: 100,
      status: 'closed',
      opened_at: now(),
      closed_at: now(),
      created_at: now(),
      updated_at: now(),
      ...fields,
    };
    await t.db('cash_sessions').insert(t.storedMoney('cash_sessions', session));
    return session;
  }

  return {
    branch,
    users,
    request,
    setPermission,
    open,
    sell,
    refund,
    expected,
    close,
    insertOldSale,
    insertOldRefund,
    insertClosedSession,
  };
}

describe('Cash-up', () => {
  describe('a refund paid out at a cashier\'s till', () => {
    it('comes out of the cashier\'s drawer, and the preview is what the close saves', async () => {
      const b = await newBranch();
      const session = await b.open('cashier', 100);
      const sale = await b.sell('cashier', { qty: 2, price: 10 });
      assert.equal(sale.cash_session_id, session.id);

      // Cashiers can't refund: the pharmacist does it at the cashier's till
      const refund = await b.refund('pharmacist', sale, 1, 'cash');
      assert.equal(refund.cash_session_id, session.id);

      const preview = await b.expected('cashier', session);
      assert.deepEqual(pick(preview, [...FIGURES, 'salesCount', 'status']), {
        openingBalance: 100,
        cashSales: 20,
        cashRefunds: 10,
        expectedBalance: 110,
        transactionCount: 1,
        refundCount: 1,
        salesCount: 1,
        status: 'open',
      });

      // The older preview route gives the same figures for the caller's session
      const old = await b.request('cashier', 'GET', '/cash-sessions/calculate-expected?opened_at=2000-01-01');
      assert.equal(old.status, 200);
      assert.deepEqual(pick(old.body.data, FIGURES), pick(preview, FIGURES));
      assert.deepEqual(pick(old.body.data, ['totalCashSales', 'totalCashRefunds', 'netCash']), {
        totalCashSales: 20,
        totalCashRefunds: 10,
        netCash: 10,
      });

      const closed = await b.close('cashier', session, 110);
      assert.equal(closed.status, 200, JSON.stringify(closed.body));
      assert.deepEqual(
        pick(closed.body.data, ['status', 'closing_balance', 'expected_balance', 'variance', 'cash_sales', 'cash_refunds', 'transaction_count', 'refund_count']),
        {
          status: 'closed',
          closing_balance: 110,
          expected_balance: 110,
          variance: 0,
          cash_sales: 20,
          cash_refunds: 10,
          transaction_count: 1,
          refund_count: 1,
        }
      );

      // After the close the session shows what was saved: the preview's figures
      const saved = await b.expected('cashier', session);
      assert.equal(saved.status, 'closed');
      assert.deepEqual(pick(saved, FIGURES), pick(preview, FIGURES));
    });

    it('comes out of the pharmacist\'s own drawer when the pharmacist has a till open', async () => {
      const b = await newBranch();
      const cashierTill = await b.open('cashier', 100);
      const pharmacistTill = await b.open('pharmacist', 50);
      const sale = await b.sell('cashier', { qty: 2, price: 10 });

      const refund = await b.refund('pharmacist', sale, 1, 'cash');
      assert.equal(refund.cash_session_id, pharmacistTill.id);

      assert.equal((await b.expected('cashier', cashierTill)).expectedBalance, 120);
      assert.equal((await b.expected('pharmacist', pharmacistTill)).expectedBalance, 40);
    });
  });

  describe('a sale by someone with no till of their own', () => {
    it('goes into the branch\'s most recently opened till', async () => {
      const b = await newBranch();
      const first = await b.open('cashier', 100);
      // Opened a minute earlier, so the order doesn't depend on the clock's resolution
      await t.db('cash_sessions').where('id', first.id).update({ opened_at: new Date(Date.now() - 60000).toISOString() });
      const second = await b.open('cashier2', 100);

      const byPharmacist = await b.sell('pharmacist', { price: 7 });
      const byAdmin = await b.sell('admin', { price: 3 });
      const byCashier = await b.sell('cashier', { price: 5 });
      assert.equal(byPharmacist.cash_session_id, second.id);
      assert.equal(byAdmin.cash_session_id, second.id);
      assert.equal(byCashier.cash_session_id, first.id);

      assert.equal((await b.expected('cashier', first)).expectedBalance, 105);
      assert.equal((await b.expected('cashier2', second)).expectedBalance, 110);
    });
  });

  describe('split payments', () => {
    it('count only their cash part', async () => {
      const b = await newBranch();
      const session = await b.open('pharmacist', 100);
      await b.sell('pharmacist', {
        qty: 2,
        payments: [{ method: 'Cash', amount: 5 }, { method: 'Card', amount: 15 }],
      });
      await b.sell('pharmacist', { paymentMethod: 'Card' });
      await b.sell('pharmacist', { paymentMethod: 'Mobile Money' });

      const preview = await b.expected('pharmacist', session);
      assert.deepEqual(pick(preview, ['cashSales', 'expectedBalance', 'transactionCount', 'salesCount']), {
        cashSales: 5,
        expectedBalance: 105,
        transactionCount: 1,
        salesCount: 3,
      });

      const closed = await b.close('pharmacist', session, 105);
      assert.equal(closed.status, 200);
      assert.equal(closed.body.data.variance, 0);
      assert.equal(closed.body.data.expected_balance, 105);
    });
  });

  describe('refund methods', () => {
    it('take out the cash share of an original-method refund, all of a cash refund and nothing for store credit', async () => {
      const b = await newBranch();
      const session = await b.open('pharmacist', 100);

      // 20 paid 5 cash + 15 card; half of it back the original way: 2.50 cash
      const split = await b.sell('pharmacist', {
        qty: 2,
        payments: [{ method: 'Cash', amount: 5 }, { method: 'Card', amount: 15 }],
      });
      await b.refund('pharmacist', split, 1, 'original_method');
      // A cash sale back the original way: 10 cash
      const cash = await b.sell('pharmacist');
      await b.refund('pharmacist', cash, 1, 'original_method');
      // A card sale back the original way: no cash
      const card = await b.sell('pharmacist', { paymentMethod: 'Card' });
      await b.refund('pharmacist', card, 1, 'original_method');
      // A card sale refunded in cash: 10 cash
      const cardToCash = await b.sell('pharmacist', { paymentMethod: 'Card' });
      await b.refund('pharmacist', cardToCash, 1, 'cash');
      // Store credit: no cash
      const credit = await b.sell('pharmacist');
      await b.refund('pharmacist', credit, 1, 'store_credit');

      const preview = await b.expected('pharmacist', session);
      assert.deepEqual(pick(preview, FIGURES), {
        openingBalance: 100,
        cashSales: 25,
        cashRefunds: 22.5,
        expectedBalance: 102.5,
        transactionCount: 3,
        refundCount: 3,
      });

      const closed = await b.close('pharmacist', session, 100);
      assert.equal(closed.status, 200);
      assert.equal(closed.body.data.expected_balance, 102.5);
      assert.equal(closed.body.data.variance, -2.5);
      assert.equal(closed.body.data.cash_refunds, 22.5);
    });

    it('give back exactly the cash a split sale took when it is refunded the original way in parts', async () => {
      const b = await newBranch();
      const session = await b.open('pharmacist', 100);

      // 3 x 1.00 paid 1.00 cash + 2.00 card, then each unit back the original
      // way: a third of 1.00 each time, 0.33 + 0.33 + 0.34
      const sale = await b.sell('pharmacist', {
        qty: 3,
        price: 1,
        payments: [{ method: 'Cash', amount: 1 }, { method: 'Card', amount: 2 }],
      });
      await b.refund('pharmacist', sale, 1, 'original_method');
      assert.equal((await b.expected('pharmacist', session)).cashRefunds, 0.33);
      await b.refund('pharmacist', sale, 1, 'original_method');
      await b.refund('pharmacist', sale, 1, 'original_method');
      assert.equal((await t.db('sales').where('id', sale.id).first()).status, 'refunded');

      const preview = await b.expected('pharmacist', session);
      assert.deepEqual(pick(preview, FIGURES), {
        openingBalance: 100,
        cashSales: 1,
        cashRefunds: 1,
        expectedBalance: 100,
        transactionCount: 1,
        refundCount: 3,
      });
      const closed = await b.close('pharmacist', session, 100);
      assert.equal(closed.status, 200);
      assert.equal(closed.body.data.variance, 0);
    });

    it('count the cash share of every part, also when parts were refunded in another way or at another till', async () => {
      const b = await newBranch();
      // 4 x 2.50 paid 6.00 cash + 4.00 card, sold before any till was open
      const sale = await b.sell('pharmacist', {
        qty: 4,
        price: 2.5,
        payments: [{ method: 'Cash', amount: 6 }, { method: 'Card', amount: 4 }],
      });
      // One unit as store credit before the till opened (no cash, no till)
      await b.refund('pharmacist', sale, 1, 'store_credit');

      const session = await b.open('cashier', 50);
      // Three more back the original way: 60% of 2.50 each, 1.50 + 1.50 + 1.50
      await b.refund('pharmacist', sale, 1, 'original_method');
      await b.refund('pharmacist', sale, 2, 'original_method');

      const preview = await b.expected('cashier', session);
      assert.deepEqual(pick(preview, ['cashSales', 'cashRefunds', 'expectedBalance', 'refundCount']), {
        cashSales: 0,
        cashRefunds: 4.5,
        expectedBalance: 45.5,
        refundCount: 2,
      });
    });

    it('must be cash, original_method or store_credit', async () => {
      const b = await newBranch();
      const sale = await b.sell('pharmacist', { qty: 3 });

      const refused = await b.request('pharmacist', 'POST', '/returns', {
        sale_id: sale.id,
        refund_method: 'bogus',
        items: [{ sale_item_id: sale.item.id, quantity_returned: 1 }],
      });
      assert.equal(refused.status, 400);
      assert.equal(refused.body.error.code, 'VALIDATION_ERROR');
      assert.equal(await t.count('returns', { sale_id: sale.id }), 0);

      assert.equal((await b.refund('pharmacist', sale, 1, ' Cash ')).refund_method, 'cash');
      assert.equal((await b.refund('pharmacist', sale, 1, undefined)).refund_method, 'cash');
      assert.equal((await b.refund('pharmacist', sale, 1, 'STORE_CREDIT')).refund_method, 'store_credit');
    });
  });

  describe('sales and refunds saved before the update (no till link)', () => {
    it('are still counted for the user who made them while their till was open', async () => {
      const b = await newBranch();
      const session = await b.open('cashier', 100);

      await b.insertOldSale({ total_amount: 30, payment_method: 'Cash' });
      // The old till saved the cash part of a split payment as amount_tendered
      await b.insertOldSale({ total_amount: 20, payment_method: 'Mixed (Cash, Card)', is_mixed_payment: 1, amount_tendered: 8 });
      await b.insertOldSale({ total_amount: 15, payment_method: 'Card' });
      await b.insertOldSale({ total_amount: 12, payment_method: 'cash', status: 'refunded' });
      // Not this till: another user, before it opened, or not a sale that took money
      await b.insertOldSale({ total_amount: 40, created_by: b.users.pharmacist.id });
      await b.insertOldSale({ total_amount: 50, sale_date: '2000-01-01T09:00:00.000Z' });
      await b.insertOldSale({ total_amount: 9, status: 'void' });
      // A sale with its payment rows, saved before links existed
      const recorded = await b.sell('cashier');
      await t.db('sales').where('id', recorded.id).update({ cash_session_id: null });

      await b.insertOldRefund({ total_refund_amount: 5 });
      await b.insertOldRefund({ total_refund_amount: 7, processed_by: b.users.pharmacist.id });
      await b.insertOldRefund({ total_refund_amount: 3, refund_method: 'store_credit' });

      const preview = await b.expected('cashier', session);
      assert.deepEqual(pick(preview, FIGURES), {
        openingBalance: 100,
        cashSales: 60,
        cashRefunds: 5,
        expectedBalance: 155,
        transactionCount: 4,
        refundCount: 1,
      });
      const closed = await b.close('cashier', session, 155);
      assert.equal(closed.body.data.variance, 0);
    });

    it('closed sessions keep the figures they were closed with', async () => {
      const b = await newBranch();
      const old = await b.insertClosedSession('cashier', {
        opened_at: '2000-01-01T08:00:00.000Z',
        closed_at: '2099-01-01T08:00:00.000Z',
        closing_balance: 110,
        expected_balance: 90,
        variance: 20,
        cash_sales: 0,
        cash_refunds: 10,
        transaction_count: 3,
        refund_count: 1,
      });
      await b.insertOldSale({ total_amount: 30 });

      const figures = await b.expected('cashier', old);
      assert.deepEqual(pick(figures, [...FIGURES, 'status']), {
        openingBalance: 100,
        cashSales: 0,
        cashRefunds: 10,
        expectedBalance: 90,
        transactionCount: 3,
        refundCount: 1,
        status: 'closed',
      });
      const row = await t.db('cash_sessions').where('id', old.id).first();
      assert.equal(t.cedis(row.expected_balance), 90);
      assert.equal(t.cedis(row.variance), 20);
    });
  });

  describe('sales made while no till was open', () => {
    it('are never refused, stay out of every till and are counted for today', async () => {
      const b = await newBranch();
      const before = await b.sell('cashier', { price: 10 });
      assert.equal(before.cash_session_id, null);
      await b.sell('cashier', { price: 20, paymentMethod: 'Card' });
      await b.sell('pharmacist', { price: 5 });

      const own = await b.request('cashier', 'GET', '/cash-sessions/sales-without-session');
      assert.equal(own.status, 200);
      assert.deepEqual(pick(own.body.data, ['scope', 'count', 'cashTotal', 'date']), {
        scope: 'own',
        count: 1,
        cashTotal: 10,
        date: helpers.today(),
      });
      const branch = await b.request('accountant', 'GET', '/cash-sessions/sales-without-session');
      assert.equal(branch.status, 200);
      assert.deepEqual(pick(branch.body.data, ['scope', 'count', 'cashTotal']), { scope: 'branch', count: 2, cashTotal: 15 });

      const session = await b.open('cashier', 50);
      const after = await b.sell('cashier', { price: 7 });
      assert.equal(after.cash_session_id, session.id);
      // A sale from before the update that cash-up finds by the old rule is in a session
      await b.insertOldSale({ total_amount: 4 });

      const again = await b.request('accountant', 'GET', '/cash-sessions/sales-without-session');
      assert.deepEqual(pick(again.body.data, ['count', 'cashTotal']), { count: 2, cashTotal: 15 });
      assert.equal((await b.expected('cashier', session)).expectedBalance, 61);
    });
  });

  describe('closing', () => {
    it('closes once when two closes arrive together', async () => {
      const b = await newBranch();
      const session = await b.open('cashier', 100);
      await b.sell('cashier');

      const closeTwice = () => Promise.all([b.close('cashier', session, 110), b.close('cashier', session, 95)]);
      let results;
      if (isSqlite(t.db)) {
        // Sent one after the other, two requests just run in turn. Holding the
        // pool's only connection until both are waiting for the database makes
        // their queries take turns, as when they queue behind a backup: a close
        // that reads the session and then updates it without a condition
        // closes it twice
        const connection = await t.db.client.acquireConnection();
        let pending;
        try {
          pending = closeTwice();
          const waitUntil = Date.now() + 5000;
          while (t.db.client.pool.numPendingAcquires() < 2) {
            assert.ok(Date.now() < waitUntil, 'both closes should be waiting for the database');
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        } finally {
          await t.db.client.releaseConnection(connection);
        }
        results = await pending;
      } else {
        // PostgreSQL's pool has 10 connections: both closes run at once and
        // the session's row lock decides. (Holding one connection there only
        // made them wait while new connections opened, which the loop above
        // caught or missed at random.)
        results = await closeTwice();
      }
      assert.deepEqual(results.map(({ status }) => status).sort(), [200, 400]);
      const winner = results.find(({ status }) => status === 200);
      const loser = results.find(({ status }) => status === 400);
      assert.equal(loser.body.error.code, 'INVALID_STATUS');

      const row = await t.db('cash_sessions').where('id', session.id).first();
      assert.equal(t.cedis(row.closing_balance), winner.body.data.closing_balance);
      assert.equal(t.cedis(row.variance), winner.body.data.variance);
      assert.equal(await t.count('audit_logs', { entity_id: session.id, action: 'close' }), 1);
    });

    it('needs amounts of 0 or more', async () => {
      const b = await newBranch();
      for (const openingBalance of ['abc', -1, '', null, '10x']) {
        const { status, body } = await b.request('cashier', 'POST', '/cash-sessions/open', { opening_balance: openingBalance });
        assert.equal(status, 400, `opening ${JSON.stringify(openingBalance)}`);
        assert.equal(body.error.code, 'VALIDATION_ERROR');
      }
      assert.equal(await t.count('cash_sessions', { user_id: b.users.cashier.id }), 0);

      const session = await b.open('cashier', '25.5');
      assert.equal(session.opening_balance, 25.5);

      for (const closingBalance of ['-5x', -1, undefined, 'abc']) {
        const { status } = await b.close('cashier', session, closingBalance);
        assert.equal(status, 400, `closing ${JSON.stringify(closingBalance)}`);
      }
      const row = await t.db('cash_sessions').where('id', session.id).first();
      assert.equal(row.status, 'open');
      assert.equal(row.closing_balance, null);

      const closed = await b.close('cashier', session, '30');
      assert.equal(closed.status, 200);
      assert.deepEqual(pick(closed.body.data, ['closing_balance', 'expected_balance', 'variance']), {
        closing_balance: 30,
        expected_balance: 25.5,
        variance: 4.5,
      });
    });
  });

  describe('who can do what', () => {
    it('lets the accountant see, preview and close any till of the branch, without a till of their own', async () => {
      const b = await newBranch();
      const session = await b.open('cashier', 100);
      await b.sell('cashier');

      // No pos.access: the page doesn't ask for the accountant's own till
      assert.equal((await b.request('accountant', 'GET', '/cash-sessions/current')).status, 403);
      assert.equal((await b.request('accountant', 'POST', '/cash-sessions/open', { opening_balance: 10 })).status, 403);

      const list = await b.request('accountant', 'GET', '/cash-sessions?status=open');
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.data.map(({ id }) => id), [session.id]);
      assert.equal(list.body.data[0].user_name, b.users.cashier.full_name);
      assert.equal((await b.request('accountant', 'GET', `/cash-sessions/${session.id}`)).status, 200);
      assert.equal((await b.expected('accountant', session)).expectedBalance, 110);
      assert.equal((await b.request('accountant', 'GET', '/cash-sessions/stats')).body.data.scope, 'all');

      const closed = await b.close('accountant', session, 110);
      assert.equal(closed.status, 200, JSON.stringify(closed.body));
      assert.equal(closed.body.data.variance, 0);
      const audit = await t.db('audit_logs').where({ entity_id: session.id, action: 'close' }).first();
      assert.equal(audit.user_id, b.users.accountant.id);
      assert.match(audit.description, new RegExp(b.users.cashier.full_name));
      assert.equal(JSON.parse(audit.new_values).closed_by, b.users.accountant.id);
    });

    it('lets till users close only their own till, unless allowed to close others', async () => {
      const b = await newBranch();
      const cashierTill = await b.open('cashier', 100);
      const pharmacistTill = await b.open('pharmacist', 100);

      for (const [as, session] of [['pharmacist', cashierTill], ['cashier', pharmacistTill]]) {
        const { status, body } = await b.close(as, session, 100);
        assert.equal(status, 403);
        assert.equal(body.error.message, 'You can only close your own cash session');
      }

      // An accountant whose close_others was taken away
      await b.setPermission('accountant', 'cash_sessions.close_others', false);
      assert.equal((await b.close('accountant', cashierTill, 100)).status, 403);

      await b.setPermission('cashier', 'cash_sessions.close_others', true);
      assert.equal((await b.close('cashier', pharmacistTill, 100)).status, 200);
      assert.equal((await b.close('admin', cashierTill, 100)).status, 200);
    });

    it('shows a till user only their own sessions', async () => {
      const b = await newBranch();
      const adminTill = await b.open('admin', 10);
      const cashierTill = await b.open('cashier', 20);

      for (const urlPath of [`/cash-sessions/${adminTill.id}`, `/cash-sessions/${adminTill.id}/expected`]) {
        const { status, body } = await b.request('cashier', 'GET', urlPath);
        assert.equal(status, 404, urlPath);
        assert.equal(body.error.code, 'NOT_FOUND');
      }
      const list = await b.request('cashier', 'GET', '/cash-sessions');
      assert.deepEqual(list.body.data.map(({ id }) => id), [cashierTill.id]);
      // The branch filter can't widen it either
      const asked = await b.request('cashier', 'GET', `/cash-sessions?branch_id=${t.branch.id}&user_id=${b.users.admin.id}`);
      assert.deepEqual(asked.body.data.map(({ id }) => id), [cashierTill.id]);

      assert.equal((await b.request('pharmacist', 'GET', `/cash-sessions/${cashierTill.id}`)).status, 404);
      assert.equal((await b.request('admin', 'GET', `/cash-sessions/${cashierTill.id}`)).status, 200);
    });
  });

  describe('totals', () => {
    it('net the differences and count shortages and overs separately', async () => {
      const b = await newBranch();
      await b.insertClosedSession('cashier', { variance: -5, cash_sales: 100.1 });
      await b.insertClosedSession('cashier', { variance: 5, cash_sales: 200.2 });
      await b.insertClosedSession('pharmacist', { variance: 0, cash_sales: 0 });
      // Closed by an old version that saved no difference
      await b.insertClosedSession('pharmacist', { variance: null, cash_sales: null });
      // Last month, and still open: not in this month's totals
      await b.insertClosedSession('cashier', { variance: -50, closed_at: '2000-01-31T10:00:00.000Z' });
      await b.open('cashier2', 10);

      const { status, body } = await b.request('accountant', 'GET', '/cash-sessions/stats?period=month');
      assert.equal(status, 200);
      assert.deepEqual(body.data, {
        totalSessions: 4,
        totalCashHandled: 300.3,
        netVariance: 0,
        totalShort: 5,
        totalOver: 5,
        sessionsShort: 1,
        sessionsOver: 1,
        sessionsWithVariance: 2,
        averageVariance: 3.33,
        accuracyRate: 33.3,
        pendingReviews: 0,
        scope: 'all',
      });

      // A till user sees the totals of their own sessions
      const own = await b.request('cashier', 'GET', '/cash-sessions/stats?period=month');
      assert.equal(own.status, 200);
      assert.deepEqual(pick(own.body.data, ['totalSessions', 'netVariance', 'accuracyRate', 'scope']), {
        totalSessions: 2,
        netVariance: 0,
        accuracyRate: 0,
        scope: 'own',
      });
    });

    it('give an accuracy of 0 when every session was off, and none without sessions', async () => {
      const b = await newBranch();
      const empty = await b.request('accountant', 'GET', '/cash-sessions/stats');
      assert.equal(empty.body.data.accuracyRate, null);
      assert.equal(empty.body.data.totalSessions, 0);

      await b.insertClosedSession('cashier', { variance: -0.3 });
      await b.insertClosedSession('cashier', { variance: -0.1 });
      const { body } = await b.request('accountant', 'GET', '/cash-sessions/stats');
      assert.equal(body.data.accuracyRate, 0);
      assert.equal(body.data.netVariance, -0.4);
      assert.equal(body.data.totalShort, 0.4);
    });
  });
});

describe('Migration 025 (cash session links)', () => {
  const MIGRATION = '025_add_cash_session_links.js';
  let root;

  before(() => {
    root = makeTempDir('adurofie-cash-links-');
  });

  after(() => {
    removeDir(root);
  });

  function openKnex(file) {
    return knex({
      client: 'better-sqlite3',
      connection: { filename: file },
      useNullAsDefault: true,
      migrations: { directory: MIGRATIONS_DIR },
    });
  }

  const columnsOf = (file, table) => queryFile(file, `PRAGMA table_info(${table})`).map(({ name }) => name);
  const indexesOf = (file, table) => queryFile(file, `PRAGMA index_list(${table})`).map(({ name }) => name);

  it('adds empty links to existing sales and refunds, with indexes', async () => {
    const file = path.join(root, 'before.db');
    await buildPharmacyDatabase(file, { skipLastMigrations: migrationsFrom(MIGRATION) });
    const owner = ownerOf(file);
    insertIntoFile(file, 'sales', [documentRow('sale', owner, 'SL-OLD-1'), documentRow('sale', owner, 'SL-OLD-2')]);
    insertIntoFile(file, 'returns', [documentRow('return', owner, 'RET-OLD-1')]);
    insertIntoFile(file, 'cash_sessions', [documentRow('cash_session', owner, 'CS-OLD-1', { status: 'open' })]);

    const other = openKnex(file);
    try {
      await other.migrate.latest();
    } finally {
      await other.destroy();
    }

    for (const table of ['sales', 'returns']) {
      assert.ok(columnsOf(file, table).includes('cash_session_id'), table);
      assert.ok(indexesOf(file, table).includes(`${table}_cash_session_id_index`), table);
      assert.deepEqual(
        queryFile(file, `SELECT count(*) AS n FROM ${table} WHERE cash_session_id IS NOT NULL`)[0].n,
        0,
        `${table} rows are not filled in`
      );
    }
    assert.equal(queryFile(file, 'SELECT count(*) AS n FROM sales')[0].n, 2);
  });

  it('copes with a database that already has the columns, with or without the indexes', async () => {
    const file = path.join(root, 'already.db');
    await buildPharmacyDatabase(file);
    const other = openKnex(file);
    try {
      await other('knex_migrations').where('name', MIGRATION).delete();
      await other.raw('DROP INDEX returns_cash_session_id_index');
      await other.migrate.latest();
      assert.ok((await other('knex_migrations').pluck('name')).includes(MIGRATION));
      assert.ok(indexesOf(file, 'sales').includes('sales_cash_session_id_index'));
      assert.ok(indexesOf(file, 'returns').includes('returns_cash_session_id_index'));
      // And it can be undone and done again (named: later migrations exist)
      await other.migrate.down({ name: MIGRATION });
      assert.ok(!columnsOf(file, 'sales').includes('cash_session_id'));
      await other.migrate.latest();
    } finally {
      await other.destroy();
    }
    assert.ok(columnsOf(file, 'returns').includes('cash_session_id'));
  });
});
