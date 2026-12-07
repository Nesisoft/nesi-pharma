/**
 * Staff accounts (routes/users.js, routes/auth.js, services/signInLockout.js):
 * - an administrator resets a forgotten password and gets a temporary one,
 *   which the user replaces when they next sign in (without typing it again);
 * - users are activated and deactivated (signed out everywhere), never the
 *   administrator themselves or the owner account;
 * - the Users page's sales figures for a user (last 30 days and today);
 * - 5 wrong passwords in a row lock a user for 5 minutes, then longer;
 * - no password hash or temporary password ever reaches the audit trail.
 */
import { startTestServer, TEST_PASSWORD } from './harness.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let t;
let lockout;
let helpers;

before(async () => {
  t = await startTestServer();
  // Many users: a paid plan without limits (the plan limits have their own tests)
  await t.useFullPlan();
  lockout = await import('../src/services/signInLockout.js');
  helpers = await import('../src/utils/helpers.js');
});

after(async () => {
  await t?.close();
});

const signIn = (username, password) => t.request('POST', '/auth/login', { body: { username, password }, token: 'none' });

// A cashier of the test pharmacy with the test password and a session
async function newCashier(fields = {}) {
  const { generateId, now } = helpers;
  const [{ password_hash: passwordHash }] = await t.db('users').where('id', t.users.cashier.id).select('password_hash');
  const user = {
    id: generateId(),
    organization_id: t.organization.id,
    branch_id: t.branch.id,
    username: `staff-${generateId().slice(0, 8)}`,
    password_hash: passwordHash,
    full_name: 'Staff Member',
    role: 'cashier',
    is_active: 1,
    created_at: now(),
    updated_at: now(),
    ...fields,
  };
  await t.db('users').insert(user);
  return { user, token: await t.tokenFor(user) };
}

async function auditText() {
  const rows = await t.db('audit_logs').select('old_values', 'new_values', 'description');
  return JSON.stringify(rows);
}

describe('Password reset by an administrator', () => {
  it('gives a temporary password, signs the user out, and the user replaces it at sign-in', async () => {
    const { user, token } = await newCashier();

    const reset = await t.request('POST', `/users/${user.id}/reset-password`, { as: 'admin' });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    const temporary = reset.body.data.temporaryPassword;
    assert.match(temporary, /^[A-HJ-NP-Za-km-z2-9]{10}$/);
    assert.match(temporary, /[A-Z]/);
    assert.match(temporary, /[a-z]/);
    assert.match(temporary, /[2-9]/);

    // Signed out everywhere; the old password no longer works
    assert.equal((await t.request('GET', '/auth/me', { token })).status, 401);
    assert.equal((await signIn(user.username, TEST_PASSWORD)).status, 401);

    // The temporary password works, and the app is told to ask for a new one
    const signedIn = await signIn(user.username, temporary);
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    assert.equal(signedIn.body.data.user.password_reset_required, true);
    assert.equal(signedIn.body.data.user.password_hash, undefined);
    assert.equal(signedIn.body.data.user.failed_sign_ins, undefined);
    const session = signedIn.body.data.token;
    const me = await t.request('GET', '/auth/me', { token: session });
    assert.equal(me.body.data.user.password_reset_required, true);

    // The same password again is refused; a new one is taken without the temporary one
    const same = await t.request('POST', '/auth/change-password', { token: session, body: { new_password: temporary } });
    assert.equal(same.status, 400);
    assert.equal(same.body.error.code, 'SAME_PASSWORD');
    const changed = await t.request('POST', '/auth/change-password', { token: session, body: { current_password: null, new_password: 'Own-password-7' } });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await t.request('GET', '/auth/me', { token: session })).body.data.user.password_reset_required, false);
    assert.equal((await signIn(user.username, 'Own-password-7')).status, 200);

    // From now on the current password is asked for again
    const unasked = await t.request('POST', '/auth/change-password', { token: session, body: { new_password: 'Another-pass-8' } });
    assert.equal(unasked.status, 400);
    const wrong = await t.request('POST', '/auth/change-password', { token: session, body: { current_password: 'nope', new_password: 'Another-pass-8' } });
    assert.equal(wrong.status, 401);

    // Recorded, but never the password
    const entry = await t.db('audit_logs').where({ entity_id: user.id, action: 'password_reset' }).first();
    assert.ok(entry);
    assert.ok(!(await auditText()).includes(temporary));
  });

  it('is for administrators, and not for their own account', async () => {
    const { user } = await newCashier();
    const byCashier = await t.request('POST', `/users/${user.id}/reset-password`, { as: 'cashier' });
    assert.equal(byCashier.status, 403);
    const own = await t.request('POST', `/users/${t.users.admin.id}/reset-password`, { as: 'admin' });
    assert.equal(own.status, 400);
    assert.match(own.body.error.message, /My Profile/);
    const unknown = await t.request('POST', '/users/no-such-user/reset-password', { as: 'admin' });
    assert.equal(unknown.status, 404);
  });

  it('a password set on the edit route never reaches the audit trail', async () => {
    const { user, token } = await newCashier();
    const updated = await t.request('PUT', `/users/${user.id}`, { as: 'admin', body: { password: 'Chosen-by-admin-1' } });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    const text = await auditText();
    assert.ok(!text.includes('password_hash'), 'no hash in the audit trail');
    assert.ok(!text.includes('Chosen-by-admin-1'));
    // Signed out, and asked to choose their own password
    assert.equal((await t.request('GET', '/auth/me', { token })).status, 401);
    assert.equal((await signIn(user.username, 'Chosen-by-admin-1')).body.data.user.password_reset_required, true);
    const short = await t.request('PUT', `/users/${user.id}`, { as: 'admin', body: { password: '123' } });
    assert.equal(short.status, 400);
  });
});

describe('Activating and deactivating users', () => {
  it('a deactivated user is signed out and can\'t sign in until activated again', async () => {
    const { user, token } = await newCashier();

    const off = await t.request('PUT', `/users/${user.id}/deactivate`, { as: 'admin' });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal(off.body.data.is_active, 0);
    assert.equal(off.body.data.password_hash, undefined);
    assert.equal((await t.request('GET', '/auth/me', { token })).status, 401);
    assert.equal((await signIn(user.username, TEST_PASSWORD)).status, 401);

    const on = await t.request('PUT', `/users/${user.id}/activate`, { as: 'admin' });
    assert.equal(on.status, 200);
    assert.equal(on.body.data.is_active, 1);
    assert.equal((await signIn(user.username, TEST_PASSWORD)).status, 200);

    // Once each, recorded; doing it twice changes nothing
    await t.request('PUT', `/users/${user.id}/activate`, { as: 'admin' });
    const actions = await t.db('audit_logs').where('entity_id', user.id).whereIn('action', ['activate', 'deactivate']).pluck('action');
    assert.deepEqual(actions.sort(), ['activate', 'deactivate']);
  });

  it('nobody deactivates themselves or the owner account, and only administrators may', async () => {
    const self = await t.request('PUT', `/users/${t.users.admin.id}/deactivate`, { as: 'admin' });
    assert.equal(self.status, 400);
    const selfEdit = await t.request('PUT', `/users/${t.users.admin.id}`, { as: 'admin', body: { is_active: false } });
    assert.equal(selfEdit.status, 400);

    const { user: owner } = await newCashier({ role: 'admin', is_deletable: 0 });
    const ownerOff = await t.request('PUT', `/users/${owner.id}/deactivate`, { as: 'admin' });
    assert.equal(ownerOff.status, 403);

    const { user } = await newCashier();
    assert.equal((await t.request('PUT', `/users/${user.id}/deactivate`, { as: 'cashier' })).status, 403);
    assert.equal((await t.request('PUT', `/users/${user.id}/activate`, { as: 'pharmacist' })).status, 403);
    assert.equal((await t.db('users').where('id', user.id).first('is_active')).is_active, 1);
  });
});

describe("A user's own permissions", () => {
  it('go back to the role\'s with the app\'s reset (DELETE), as with POST .../reset', async () => {
    const { user } = await newCashier();
    const own = () => t.db('user_permissions').where('user_id', user.id).count('* as count').first().then((row) => Number(row.count));
    for (const reset of [
      () => t.request('DELETE', `/users/${user.id}/permissions`),
      () => t.request('POST', `/users/${user.id}/permissions/reset`),
    ]) {
      const set = await t.request('PUT', `/users/${user.id}/permissions`, { body: { permissions: ['pos.access', 'inventory.view'] } });
      assert.equal(set.status, 200, JSON.stringify(set.body));
      assert.ok((await own()) > 0, 'the user has permissions of their own');
      const answer = await reset();
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.equal(await own(), 0, "back to the role's permissions");
    }
  });
});

describe('A user\'s sales figures', () => {
  it('counts the sales they made in the last 30 days and today, not older ones or other sellers\'', async () => {
    const { user, token } = await newCashier();
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 100, selling_price: 12.5 });
    const sell = async (quantity, as = { token }) => {
      const sale = await t.request('POST', '/sales', {
        ...as,
        body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity }] },
      });
      assert.equal(sale.status, 201, JSON.stringify(sale.body));
      return sale.body.data;
    };
    await sell(2); // 25.00 today
    const older = await sell(1); // 12.50, moved to 10 days ago
    const tooOld = await sell(4); // moved to 40 days ago
    const voided = await sell(3); // cancelled: not a counted status
    await sell(5, { as: 'cashier' }); // someone else's
    const at = (days) => new Date(Date.now() - days * 86400000).toISOString();
    await t.db('sales').where('id', older.id).update({ sale_date: at(10) });
    await t.db('sales').where('id', tooOld.id).update({ sale_date: at(40) });
    await t.db('sales').where('id', voided.id).update({ status: 'cancelled' });

    const stats = await t.request('GET', `/users/${user.id}/stats`, { as: 'admin' });
    assert.equal(stats.status, 200, JSON.stringify(stats.body));
    assert.deepEqual(stats.body.data, {
      days: 30,
      salesCount: 2,
      salesTotal: 37.5,
      averageSale: 18.75,
      todayCount: 1,
      todayTotal: 25,
    });

    // A user sees their own figures; others' need users.view
    assert.equal((await t.request('GET', `/users/${user.id}/stats`, { token })).status, 200);
    assert.equal((await t.request('GET', `/users/${t.users.pharmacist.id}/stats`, { token })).status, 403);
  });

  it('is zero for a user who sold nothing', async () => {
    const { user } = await newCashier();
    const stats = await t.request('GET', `/users/${user.id}/stats`, { as: 'admin' });
    assert.deepEqual(stats.body.data, { days: 30, salesCount: 0, salesTotal: 0, averageSale: 0, todayCount: 0, todayTotal: 0 });
  });
});

describe('Sign-in lockout', () => {
  let user;

  beforeEach(async () => {
    ({ user } = await newCashier());
  });

  it('locks a user for 5 minutes after 5 wrong passwords, even for the right one', async () => {
    for (let i = 1; i <= 4; i += 1) {
      const wrong = await signIn(user.username, `wrong-${i}`);
      assert.equal(wrong.status, 401);
    }
    const fifth = await signIn(user.username, 'wrong-5');
    assert.equal(fifth.status, 429);
    assert.equal(fifth.body.error.code, 'ACCOUNT_LOCKED');
    assert.match(fifth.body.error.message, /Try again in 5 minutes/);

    const right = await signIn(user.username, TEST_PASSWORD);
    assert.equal(right.status, 429);
    assert.ok(await t.db('audit_logs').where({ entity_id: user.id, action: 'sign_in_locked' }).first());

    // When the lock ends the right password works and the count starts again
    await t.db('users').where('id', user.id).update({ locked_until: new Date(Date.now() - 1000).toISOString() });
    assert.equal((await signIn(user.username, TEST_PASSWORD)).status, 200);
    const row = await t.db('users').where('id', user.id).first('failed_sign_ins', 'locked_until');
    assert.deepEqual(row, { failed_sign_ins: 0, locked_until: null });
  });

  it('locks longer each time, and a password reset lifts the lock', async () => {
    await t.db('users').where('id', user.id).update({ failed_sign_ins: 9 });
    const tenth = await signIn(user.username, 'wrong');
    assert.equal(tenth.status, 429);
    assert.match(tenth.body.error.message, /10 minutes/);

    const reset = await t.request('POST', `/users/${user.id}/reset-password`, { as: 'admin' });
    const signedIn = await signIn(user.username, reset.body.data.temporaryPassword);
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  });

  it('a good sign-in clears earlier wrong passwords', async () => {
    for (let i = 0; i < 4; i += 1) await signIn(user.username, 'wrong');
    assert.equal((await signIn(user.username, TEST_PASSWORD)).status, 200);
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await signIn(user.username, 'wrong')).status, 401);
    }
  });

  it('works out how long a lock lasts', () => {
    const { lockMinutesAfter, minutesLocked } = lockout;
    assert.deepEqual([0, 1, 4, 5, 6, 9, 10, 15, 20, 25, 30, 100].map(lockMinutesAfter), [0, 0, 0, 5, 0, 0, 10, 20, 40, 60, 60, 60]);

    const at = Date.parse('2026-11-24T10:00:00.000Z');
    assert.equal(minutesLocked({ locked_until: null }, at), 0);
    assert.equal(minutesLocked({ locked_until: '2026-11-24T09:59:00.000Z' }, at), 0);
    assert.equal(minutesLocked({ locked_until: '2026-11-24T10:04:01.000Z' }, at), 5);
    assert.equal(minutesLocked({ locked_until: '2026-11-24T11:00:00.000Z' }, at), 60);
    // Further ahead than any lock: a PC clock that was put back, ignored
    assert.equal(minutesLocked({ locked_until: '2026-11-25T10:00:00.000Z' }, at), 0);
    assert.equal(lockout.lockedMessage(1), 'Too many wrong passwords for this user. Try again in 1 minute, or ask an administrator to reset the password.');
  });
});
