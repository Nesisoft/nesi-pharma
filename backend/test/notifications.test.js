/**
 * Notifications (migration 036, routes/notifications.js) and the hourly
 * alert check (services/alertCheck.js): one notification per kind of NEW
 * problem, nothing twice while it lasts, again once it comes back.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';
import { alertOptions, listNames } from '../src/services/alertCheck.js';
import { generateId } from '../src/utils/helpers.js';

describe('alertOptions', () => {
  it('uses the defaults for a missing or odd body', () => {
    for (const body of [undefined, null, 'x', [], {}]) {
      assert.deepEqual(alertOptions(body), {
        stock: { enabled: true, notifyAt: 'critical' },
        expiry: { enabled: true, warningDays: 30, criticalDays: 7 },
        cashSessions: { enabled: true, longHours: 8, criticalHours: 12 },
      });
    }
  });

  it('keeps usable levels and clamps the rest', () => {
    const options = alertOptions({
      stock: { enabled: false, notifyAt: 'low' },
      expiry: { warningDays: 10, criticalDays: 20 },
      cashSessions: { longHours: 6, criticalHours: 4 },
    });
    assert.deepEqual(options.stock, { enabled: false, notifyAt: 'low' });
    assert.deepEqual(options.expiry, { enabled: true, warningDays: 10, criticalDays: 10 }, 'critical never past warning');
    assert.deepEqual(options.cashSessions, { enabled: true, longHours: 6, criticalHours: 6 }, 'critical at least long');
    assert.equal(alertOptions({ stock: { notifyAt: 'everything' }, expiry: { warningDays: 0 } }).stock.notifyAt, 'critical');
    assert.equal(alertOptions({ expiry: { warningDays: 400 } }).expiry.warningDays, 30);
  });
});

describe('listNames', () => {
  it('names up to three and counts the rest', () => {
    assert.equal(listNames(['A']), 'A');
    assert.equal(listNames(['A', 'B']), 'A and B');
    assert.equal(listNames(['A', 'B', 'C']), 'A, B and C');
    assert.equal(listNames(['A', 'B', 'C', 'D', 'E']), 'A, B, C and 2 more');
  });
});

describe('The alert check', () => {
  let t;
  const QUIET = { expiry: { enabled: false }, cashSessions: { enabled: false } };

  async function check(body = QUIET, as = 'admin') {
    const { status, body: answer } = await t.request('POST', '/notifications/check', { body, as });
    assert.equal(status, 200, JSON.stringify(answer));
    return answer.data.created;
  }

  async function stocked(name, quantity, fields = {}) {
    const product = await t.createProduct({ name });
    await t.db('products').where('id', product.id).update({ reorder_level: 20, ...fields });
    const batch = await t.createBatch(product, { quantity });
    return { product, batch };
  }

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist'] });
  });

  after(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await t.db('notifications').delete();
    await t.db('alert_states').delete();
    await t.db('inventory').delete();
    await t.db('cash_sessions').delete();
  });

  it('tells about a product once while it is out of stock, and again when it runs out again', async () => {
    const { batch } = await stocked('Amoxicillin', 0);
    await stocked('Plenty', 500);

    let created = await check();
    assert.equal(created.length, 1);
    assert.equal(created[0].type, 'stock_out');
    assert.equal(created[0].title, '1 product is out of stock');
    assert.equal(created[0].message, 'Amoxicillin');
    assert.equal(created[0].link, '/low-stock-alerts');
    assert.equal(created[0].read, false);

    assert.deepEqual(await check(), [], 'nothing new on the next check');

    await t.db('inventory').where('id', batch.id).update({ quantity_in_stock: 100 });
    assert.deepEqual(await check(), [], 'restocked: nothing to tell');
    await t.db('inventory').where('id', batch.id).update({ quantity_in_stock: 0 });
    created = await check();
    assert.deepEqual(created.map((row) => row.title), ['1 product is out of stock'], 'out again: new');
  });

  it('puts every new product of a kind into one notification, as far as the user chose', async () => {
    await stocked('Out A', 0);
    await stocked('Out B', 0);
    await stocked('Critical C', 3);
    await stocked('Low D', 15);

    let created = await check();
    assert.deepEqual(
      created.map((row) => [row.type, row.title, row.message]),
      [
        ['stock_out', '2 products are out of stock', 'Out A and Out B'],
        ['stock_critical', '1 product is critically low', 'Critical C'],
      ],
      'notify at critical (the default) leaves low products out'
    );

    created = await check({ ...QUIET, stock: { notifyAt: 'low' } });
    assert.deepEqual(created.map((row) => [row.type, row.message]), [['stock_low', 'Low D']]);

    assert.deepEqual(await check({ ...QUIET, stock: { enabled: false } }), []);
    created = await check({ ...QUIET, stock: { notifyAt: 'out_of_stock' } });
    assert.deepEqual(
      created.map((row) => row.message),
      ['Out A and Out B'],
      'switched off and on again: the problems still there are told again'
    );
  });

  it('tells about batches that expired or are about to, by band', async () => {
    const product = await t.createProduct({ name: 'Syrup' });
    await t.createBatch(product, { batch_number: 'OLD', quantity: 5, expiry_date: daysFromToday(-1) });
    await t.createBatch(product, { batch_number: 'SOON', quantity: 5, expiry_date: daysFromToday(3) });
    await t.createBatch(product, { batch_number: 'LATER', quantity: 5, expiry_date: daysFromToday(20) });
    await t.createBatch(product, { batch_number: 'FAR', quantity: 5, expiry_date: daysFromToday(60) });
    await t.createBatch(product, { batch_number: 'EMPTY', quantity: 0, expiry_date: daysFromToday(2) });
    const quietStock = { stock: { enabled: false }, cashSessions: { enabled: false } };

    let created = await check(quietStock);
    assert.deepEqual(
      created.map((row) => [row.type, row.title, row.message]),
      [
        ['expiry_critical', '1 batch has expired', 'Syrup (batch OLD)'],
        ['expiry_critical', '1 batch expires within 7 days', 'Syrup (batch SOON)'],
        ['expiry_soon', '1 batch expires within 30 days', 'Syrup (batch LATER)'],
      ]
    );
    assert.ok(created.every((row) => row.link === '/expiry-alerts'));

    created = await check({ ...quietStock, expiry: { warningDays: 90, criticalDays: 25 } });
    assert.deepEqual(
      created.map((row) => [row.title, row.message]),
      [
        ['1 batch expires within 25 days', 'Syrup (batch LATER)'],
        ['1 batch expires within 90 days', 'Syrup (batch FAR)'],
      ],
      'a batch moving into a nearer band is new there'
    );
  });

  it('tells about tills left open: the branch\'s for a manager, only their own for a cashier', async () => {
    const { users, branch } = t;
    const openTill = async (user, hoursAgo, number) => {
      const at = new Date(Date.now() - hoursAgo * 3600000).toISOString();
      await t.db('cash_sessions').insert(
        t.storedMoney('cash_sessions', {
          id: generateId(),
          session_number: number,
          branch_id: branch.id,
          user_id: user.id,
          opening_balance: 10,
          status: 'open',
          opened_at: at,
          created_at: at,
          updated_at: at,
        })
      );
    };
    await openTill(users.cashier, 13, 'CS-1');
    await openTill(users.pharmacist, 9, 'CS-2');
    await openTill(users.admin, 1, 'CS-3');
    const tillsOnly = { stock: { enabled: false }, expiry: { enabled: false } };

    const admin = await check(tillsOnly);
    assert.deepEqual(
      admin.map((row) => [row.type, row.title, row.message, row.link]),
      [
        ['cash_session_critical', '1 till has been open for 12 hours or more', `CS-1 (${users.cashier.full_name})`, '/cash-reconciliation'],
        ['cash_session_long', '1 till has been open for 8 hours or more', `CS-2 (${users.pharmacist.full_name})`, '/cash-reconciliation'],
      ]
    );
    const cashier = await check(tillsOnly, 'cashier');
    assert.deepEqual(cashier.map((row) => row.message), ['CS-1'], 'a cashier hears only about their own till');
  });

  it('gives stock and expiry alerts only to users who can see stock', async () => {
    await stocked('Out', 0);
    await t.setPermission('cashier', 'inventory.view', false);
    try {
      assert.deepEqual(await check({ cashSessions: { enabled: false } }, 'cashier'), []);
    } finally {
      await t.setPermission('cashier', 'inventory.view', true);
    }
    assert.equal((await check({ cashSessions: { enabled: false } }, 'cashier')).length, 1);
  });

  it('lists, counts and marks only the user\'s own notifications', async () => {
    await stocked('Out', 0);
    const [mine] = await check();
    await check(QUIET, 'pharmacist');

    let { body } = await t.request('GET', '/notifications');
    assert.deepEqual(body.data.map((row) => row.id), [mine.id]);
    ({ body } = await t.request('GET', '/notifications/unread-count'));
    assert.equal(body.data.count, 1);

    const other = await t.request('PUT', `/notifications/${mine.id}`, { body: { read: true }, as: 'pharmacist' });
    assert.equal(other.status, 404, 'another user can\'t mark it');

    ({ body } = await t.request('PUT', `/notifications/${mine.id}`, { body: { read: true } }));
    assert.equal(body.data.read, true);
    ({ body } = await t.request('GET', '/notifications/unread-count'));
    assert.equal(body.data.count, 0);
    ({ body } = await t.request('GET', '/notifications?unread_only=true'));
    assert.deepEqual(body.data, []);

    ({ body } = await t.request('GET', '/notifications/unread-count', { as: 'pharmacist' }));
    assert.equal(body.data.count, 1);
    ({ body } = await t.request('POST', '/notifications/mark-all-read', { as: 'pharmacist' }));
    assert.equal(body.data.count, 1);
    ({ body } = await t.request('GET', '/notifications/unread-count', { as: 'pharmacist' }));
    assert.equal(body.data.count, 0);

    const bad = await t.request('GET', '/notifications?type=nonsense');
    assert.equal(bad.status, 400);
  });

  it('deletes old notifications on cleanup, the user\'s only', async () => {
    const old = new Date(Date.now() - 40 * 86400000).toISOString();
    const row = (userId, createdAt) => ({
      id: generateId(),
      organization_id: t.organization.id,
      user_id: userId,
      type: 'stock_out',
      title: 'x',
      message: 'y',
      link: '/low-stock-alerts',
      created_at: createdAt,
    });
    await t.db('notifications').insert([
      row(t.users.admin.id, old),
      row(t.users.admin.id, new Date().toISOString()),
      row(t.users.pharmacist.id, old),
    ]);
    const { body } = await t.request('POST', '/notifications/cleanup', { body: { days_old: 30 } });
    assert.equal(body.data.deleted, 1);
    assert.equal(await t.count('notifications', { user_id: t.users.admin.id }), 1);
    assert.equal(await t.count('notifications', { user_id: t.users.pharmacist.id }), 1);
  });
});
