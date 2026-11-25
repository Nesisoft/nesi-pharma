/**
 * The plan's limits (services/planLimits.js): active users, branches and
 * products. Adding or switching back on past a limit is refused
 * (PLAN_LIMIT_REACHED); a pharmacy already over a limit keeps what it has.
 * The limits are the signed licence's plan, or the free plan's.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

const KEY = 'LIMI-TSTE-ST00-0000-0001';
// A plan with 4 users, 2 branches and 3 products
const SMALL = { customers: true, maxUsers: 4, maxBranches: 2, maxProducts: 3 };

let t;
let planLimits;

before(async () => {
  t = await startTestServer({ plan: 'free' });
  planLimits = await import('../src/services/planLimits.js');
});

after(async () => {
  await t?.close();
});

const usage = async () => (await t.request('GET', '/licenses/limits', { as: 'cashier' })).body.data;
const refused = (answer, text) => {
  assert.equal(answer.status, 403, JSON.stringify(answer.body));
  assert.equal(answer.body.error.code, 'PLAN_LIMIT_REACHED');
  if (text) assert.match(answer.body.error.message, text);
};
const newUser = (n) => t.request('POST', '/users', { body: { username: `limit-user-${n}`, password: 'Passw0rd-1', role: 'cashier' } });

async function reset() {
  await t.db('licenses').delete();
  await t.db('users').whereLike('username', 'limit-user-%').delete();
  await t.db('users').update({ is_active: 1 });
  await t.db('branches').whereNot('id', t.branch.id).delete();
  await t.db('products').delete();
}

describe('The refusal text', () => {
  it('says what the plan allows, what is in use and what to do', () => {
    const { limitRefusal } = planLimits;
    assert.equal(limitRefusal('users', { used: 0, limit: 1 }), null);
    assert.equal(limitRefusal('users', { used: 5, limit: -1 }), null);
    assert.equal(limitRefusal('users', { used: 5, limit: null }), null);
    assert.equal(
      limitRefusal('users', { used: 1, limit: 1 }),
      'Your plan allows 1 user, and this pharmacy has 1 active. Deactivate a user, or move to a bigger plan in Settings > License.'
    );
    assert.equal(
      limitRefusal('products', { used: 1200, limit: 1250 }, 60),
      'This adds 60 products. Your plan allows 1,250 products, and this pharmacy has 1,200 active. Deactivate products you no longer sell, or move to a bigger plan in Settings > License.'
    );
    assert.equal(limitRefusal('products', { used: 1200, limit: 1250 }, 50), null);
  });
});

describe('On the free plan (no licence)', () => {
  beforeEach(reset);

  it('every role sees the free plan\'s limits and what is in use', async () => {
    const now = await usage();
    assert.equal(now.planCode, 'basic');
    // The test pharmacy has 3 users and 1 branch; the built-in free plan allows 1, 1 and 50
    assert.deepEqual(now.users, { used: 3, limit: 1 });
    assert.deepEqual(now.branches, { used: 1, limit: 1 });
    assert.deepEqual(now.products, { used: 0, limit: 50 });
  });

  it('a pharmacy over a limit keeps what it has but can\'t add more', async () => {
    refused(await newUser(1), /allows 1 user, and this pharmacy has 3 active/);
    refused(await t.request('POST', '/branches', { body: { name: 'Second' } }), /allows 1 branch/);
    // Its users keep working and can be edited
    const edited = await t.request('PUT', `/users/${t.users.cashier.id}`, { body: { full_name: 'Still here' } });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
  });

  it('a licence that isn\'t confirmed for this PC has the free plan\'s limits too', async () => {
    await t.request('POST', '/licenses/store', { body: t.storeBody({ licenseKey: KEY, features: { ...SMALL, maxUsers: 10 } }) });
    assert.equal((await usage()).users.limit, 10);
    await t.db('licenses').update({ licence_token: null });
    assert.equal((await usage()).users.limit, 1);
    refused(await newUser(1));
  });
});

describe('On a signed plan', () => {
  beforeEach(async () => {
    await reset();
    const stored = await t.request('POST', '/licenses/store', { body: t.storeBody({ licenseKey: KEY, features: SMALL }) });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
  });

  it('users: added up to the limit, then refused; switching one back on counts too', async () => {
    assert.deepEqual((await usage()).users, { used: 3, limit: 4 });
    const fourth = await newUser(4);
    assert.equal(fourth.status, 201, JSON.stringify(fourth.body));
    refused(await newUser(5), /allows 4 users, and this pharmacy has 4 active/);

    // Deactivate one: room for one, but only one
    const off = await t.request('PUT', `/users/${fourth.body.data.id}/deactivate`);
    assert.equal(off.status, 200);
    const fifth = await newUser(5);
    assert.equal(fifth.status, 201);
    refused(await t.request('PUT', `/users/${fourth.body.data.id}/activate`));
    refused(await t.request('PUT', `/users/${fourth.body.data.id}`, { body: { is_active: true } }));
    assert.equal((await t.db('users').where('id', fourth.body.data.id).first('is_active')).is_active, 0);
    // Activating an active user is not adding one
    assert.equal((await t.request('PUT', `/users/${fifth.body.data.id}/activate`)).status, 200);
  });

  it('branches: added up to the limit, then refused; switching one back on counts too', async () => {
    const second = await t.request('POST', '/branches', { body: { name: 'Second' } });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    refused(await t.request('POST', '/branches', { body: { name: 'Third' } }), /allows 2 branches/);
    assert.equal((await t.request('PUT', `/branches/${second.body.data.id}`, { body: { is_active: false } })).status, 200);
    const third = await t.request('POST', '/branches', { body: { name: 'Third' } });
    assert.equal(third.status, 201);
    refused(await t.request('PUT', `/branches/${second.body.data.id}`, { body: { is_active: true } }));
    // A rename is not adding one
    assert.equal((await t.request('PUT', `/branches/${third.body.data.id}`, { body: { name: 'Third street' } })).status, 200);
  });

  it('products: added up to the limit, then refused; switching one back on counts too', async () => {
    const ids = [];
    for (const name of ['A', 'B', 'C']) {
      const created = await t.request('POST', '/products', { body: { name } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      ids.push(created.body.data.id);
    }
    refused(await t.request('POST', '/products', { body: { name: 'D' } }), /allows 3 products/);
    assert.equal(await t.count('products', { name: 'D' }), 0);
    // Deactivate A: room for one. D takes it, so A can't come back
    assert.equal((await t.request('PUT', `/products/${ids[0]}`, { body: { is_active: false } })).status, 200);
    assert.equal((await t.request('POST', '/products', { body: { name: 'D' } })).status, 201);
    refused(await t.request('PUT', `/products/${ids[0]}`, { body: { is_active: true } }), /allows 3 products/);
    // Editing an active product is not adding one
    assert.equal((await t.request('PUT', `/products/${ids[1]}`, { body: { name: 'B2' } })).status, 200);
  });

  it('a CSV import must fit, on "Check file" too, and imports nothing otherwise', async () => {
    await t.request('POST', '/products', { body: { name: 'Existing' } });
    const rows = ['One', 'Two', 'Three'].map((name) => ({ name }));
    const check = await t.request('POST', '/products/bulk', { body: { products: rows, dryRun: true } });
    refused(check, /This adds 3 products\. Your plan allows 3 products, and this pharmacy has 1 active/);
    refused(await t.request('POST', '/products/bulk', { body: { products: rows } }));
    assert.equal(await t.count('products'), 1);
    const fits = await t.request('POST', '/products/bulk', { body: { products: rows.slice(0, 2) } });
    assert.equal(fits.status, 201, JSON.stringify(fits.body));
    assert.equal(await t.count('products'), 3);
  });

  it('no limits on a plan without them (-1)', async () => {
    await t.db('licenses').delete();
    await t.request('POST', '/licenses/store', { body: t.storeBody({ licenseKey: KEY, features: { customers: true, maxUsers: -1, maxBranches: -1, maxProducts: -1 } }) });
    assert.deepEqual((await usage()).users, { used: 3, limit: -1 });
    assert.equal((await newUser(9)).status, 201);
  });
});
