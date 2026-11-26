/**
 * This PC's own secret for sign-in tokens (services/sessionSecret.js), and
 * refused requests: no leaked permission lists.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import jwt from 'jsonwebtoken';
import { startTestServer } from './harness.js';
import { getSessionSecret, resetSessionSecretCache } from '../src/services/sessionSecret.js';

describe('The session secret', () => {
  let folder;
  const before = process.env.DATA_DIR;

  after(() => {
    if (before === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = before;
    resetSessionSecretCache();
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  });

  it('is made once per PC, kept in the data folder, and read back', () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-secret-'));
    process.env.DATA_DIR = folder;
    resetSessionSecretCache();

    const secret = getSessionSecret();
    assert.ok(secret.length >= 64);
    const saved = JSON.parse(fs.readFileSync(path.join(folder, 'session-secret.json'), 'utf8'));
    assert.equal(saved.secret, secret);

    resetSessionSecretCache();
    assert.equal(getSessionSecret(), secret, 'the next start reads the same one');

    fs.writeFileSync(path.join(folder, 'session-secret.json'), '{"secret":"short"}');
    resetSessionSecretCache();
    const replaced = getSessionSecret();
    assert.notEqual(replaced, secret, 'an unusable file gets a new secret');
    assert.ok(replaced.length >= 64);
  });
});

describe('Tokens and refusals', () => {
  let t;

  before(async () => {
    resetSessionSecretCache();
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  it('refuses a token signed with the old built-in secret, even for a real session', async () => {
    const forged = jwt.sign({ userId: t.users.admin.id }, 'adurofie-pms-secret-key-change-in-production', { expiresIn: '1h' });
    await t.db('sessions').insert({
      id: 'forged-session',
      user_id: t.users.admin.id,
      token: forged,
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      created_at: new Date().toISOString(),
    });
    const answer = await t.request('GET', '/auth/me', { token: forged });
    assert.equal(answer.status, 401);
  });

  it('says what permission was missing without listing the user\'s permissions', async () => {
    const answer = await t.request('GET', '/audit-logs', { as: 'cashier' });
    assert.equal(answer.status, 403);
    assert.equal(answer.body.error.userPermissions, undefined);
    assert.ok(Array.isArray(answer.body.error.required));
  });
});
