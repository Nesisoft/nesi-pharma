// The cards of the Customers, Suppliers and Users pages: counted on the
// server over every row (not only the page on screen).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

let t;
let helpers;

before(async () => {
  t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist'] });
  helpers = await import('../src/utils/helpers.js');
});

after(async () => {
  await t?.close();
});

async function get(path, { as = 'admin', status = 200 } = {}) {
  const response = await t.request('GET', path, { as });
  assert.equal(response.status, status, `${as} GET ${path}: ${JSON.stringify(response.body).slice(0, 400)}`);
  return response.body;
}

const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

describe('Customer totals', () => {
  before(async () => {
    const customer = (name, fields) => ({
      id: helpers.generateId(),
      organization_id: t.organization.id,
      full_name: name,
      is_active: 1,
      loyalty_points: 0,
      created_at: daysAgo(100),
      updated_at: daysAgo(100),
      ...fields,
    });
    // 120 active customers, more than one page: 2 of them new this week
    const rows = [];
    for (let n = 0; n < 120; n += 1) rows.push(customer(`Customer ${n}`, { loyalty_points: n === 0 ? 120 : 0 }));
    rows[1].created_at = daysAgo(2);
    rows[2].created_at = daysAgo(6);
    rows.push(customer('Gone', { is_active: 0, created_at: daysAgo(1), loyalty_points: 1000 }));
    for (let n = 0; n < rows.length; n += 40) await t.db('customers').insert(rows.slice(n, n + 40));
  });

  it('counts every active customer, the new ones and the average points', async () => {
    const { data } = await get('/customers/summary');
    assert.deepEqual(data, { total: 120, newThisWeek: 2, averageLoyaltyPoints: 1 });
    // The list pages them: 50 at a time
    const list = await get('/customers?status=active');
    assert.equal(list.total, 120);
    assert.equal(list.data.length, 50);
  });

  it('is for users who may see customers', async () => {
    await t.setPermission('cashier', 'customers.view', 0);
    await get('/customers/summary', { as: 'cashier', status: 403 });
  });
});

describe('Supplier totals', () => {
  before(async () => {
    const supplier = async (name, fields) => {
      const { id } = await t.createSupplier({ name });
      await t.db('suppliers').where({ id }).update({ is_active: 1, ...fields });
    };
    await supplier('With phone', { phone: '0244000000', created_at: daysAgo(3) });
    await supplier('With email', { email: 'orders@example.com', created_at: daysAgo(90) });
    await supplier('No contact', { phone: '  ', email: null, created_at: daysAgo(90) });
    await supplier('Inactive', { phone: '0244000001', is_active: 0, created_at: daysAgo(90) });
  });

  it('counts all, active, active with a phone or email, and added in 30 days', async () => {
    const { data } = await get('/suppliers/summary');
    assert.deepEqual(data, { total: 4, active: 3, withContact: 2, addedThisMonth: 1 });
  });
});

describe('User totals', () => {
  before(async () => {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    await t.db('users').update({ last_login_at: null });
    await t.db('users').where('id', t.users.cashier.id).update({ last_login_at: new Date(midnight.getTime() + 60 * 1000).toISOString() });
    await t.db('users').where('id', t.users.pharmacist.id).update({ last_login_at: new Date(midnight.getTime() - 60 * 1000).toISOString(), is_active: 0 });
  });

  it('counts all, active, active admins and signed in since midnight', async () => {
    const { data } = await get('/users/summary');
    assert.deepEqual(data, { total: 3, active: 2, admins: 1, signedInToday: 1 });
  });

  it('is for users with users.view', async () => {
    await get('/users/summary', { as: 'cashier', status: 403 });
  });
});
