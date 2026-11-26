/**
 * The password rule (constants/passwordRules.js) and where it applies: a new
 * user, a password an admin types in, a user's own new password, setup.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, TEST_PASSWORD } from './harness.js';
import { passwordProblem, MIN_PASSWORD_LENGTH } from '../src/constants/passwordRules.js';

describe('passwordProblem', () => {
  it('wants at least 8 characters', () => {
    assert.equal(MIN_PASSWORD_LENGTH, 8);
    assert.match(passwordProblem('Ab1-xyz'), /at least 8 characters/);
    assert.equal(passwordProblem('Ab1-xyzw'), null);
    assert.match(passwordProblem(undefined), /at least 8/);
    assert.match(passwordProblem('a'.repeat(129) + 'B'), /at most 128/);
  });

  it('refuses the passwords everyone tries first, whatever the case', () => {
    for (const weak of ['password', 'Password123', '12345678', 'QWERTY123', 'pharmacy1', 'Adurofie']) {
      assert.match(passwordProblem(weak), /first anyone would try/, weak);
    }
  });

  it('refuses one character repeated, and the username inside the password', () => {
    assert.match(passwordProblem('zzzzzzzzzz'), /one character repeated/);
    assert.match(passwordProblem('ama.mensah2026', { username: 'Ama.Mensah' }), /username/);
    assert.equal(passwordProblem('Kwesi-runs-2026', { username: 'ab' }), null, 'a very short username is not looked for');
  });
});

describe('The password rule in the routes', () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  it('refuses a weak password for a new user, and takes a good one', async () => {
    const user = (password) =>
      t.request('POST', '/users', { body: { username: 'yaw.boateng', password, full_name: 'Yaw Boateng', role: 'cashier' } });
    for (const weak of ['short1', 'password123', 'yaw.boateng-1']) {
      const answer = await user(weak);
      assert.equal(answer.status, 400, weak);
      assert.equal(answer.body.error.code, 'WEAK_PASSWORD', weak);
    }
    assert.equal((await user('Counter-Till-7')).status, 201);
  });

  it('refuses a weak password an admin types in for someone', async () => {
    const answer = await t.request('PUT', `/users/${t.users.cashier.id}`, { body: { password: 'cashier99' } });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.code, 'WEAK_PASSWORD');
  });

  it('refuses a weak password a user chooses for themselves', async () => {
    const answer = await t.request('POST', '/auth/change-password', {
      as: 'pharmacist',
      body: { current_password: TEST_PASSWORD, new_password: '12345678' },
    });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.code, 'WEAK_PASSWORD');
    const good = await t.request('POST', '/auth/change-password', {
      as: 'pharmacist',
      body: { current_password: TEST_PASSWORD, new_password: 'Dispensary-Shift-4' },
    });
    assert.equal(good.status, 200, JSON.stringify(good.body));
  });
});
