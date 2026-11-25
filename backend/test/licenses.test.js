/**
 * POST /licenses/store (after an activation): from 1.4.0 only a licence the
 * licence server signed for this PC (services/licenceToken.js) is stored, and
 * its plan, tier, expiry and activation come from the signed licence, never
 * from the rest of the body.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';
import { signTestToken, keyHash } from './licenceSigning.js';
import { generateKeyPairSync, sign } from 'crypto';

const KEY = 'ABCD-EFGH-IJKL-MNOP-QRST';
const GOLD = { customers: true, advancedReporting: true, cashReconciliation: true, maxUsers: 10, maxBranches: 3, maxProducts: -1 };

describe('Stored licence', () => {
  let t;

  before(async () => {
    t = await startTestServer({ plan: 'free' });
  });

  after(async () => {
    await t?.close();
  });

  const store = (body) => t.request('POST', '/licenses/store', { body });

  it('keeps the real plan of a custom-plan licence, whose legacy tier is basic', async () => {
    const stored = await store(t.storeBody({ licenseKey: KEY, tier: 'BASIC', plan: 'GOLD_TIER', features: GOLD }));
    const current = await t.request('GET', '/licenses/current');

    assert.equal(stored.status, 201, JSON.stringify(stored.body));
    assert.equal(current.body.data.tier, 'basic');
    assert.equal(current.body.data.plan_code, 'gold_tier');
    assert.equal(current.body.data.entitlement.source, 'licence');
    assert.equal(current.body.data.entitlement.trust.state, 'signed');
    // The signed copy stays in the backend
    assert.equal(current.body.data.licence_token, undefined);
    assert.equal(stored.body.data.licence_token, undefined);
  });

  it('takes the plan, expiry and activation from the signed licence, never from the rest of the body', async () => {
    const body = {
      ...t.storeBody({ licenseKey: KEY, tier: 'STANDARD', plan: 'standard', features: GOLD, exp: '2027-06-30T00:00:00.000Z', aid: 'act-signed' }),
      tier: 'enterprise',
      plan_code: 'enterprise',
      activation_id: 'act-other',
      expires_at: '2099-01-01T00:00:00.000Z',
      features: JSON.stringify({ customers: true, backupRestore: true, maxUsers: -1, maxBranches: -1, maxProducts: -1 }),
    };
    const stored = await store(body);
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
    const row = await t.db('licenses').where({ status: 'active' }).first();
    assert.equal(row.tier, 'standard');
    assert.equal(row.plan_code, 'standard');
    assert.equal(row.activation_id, 'act-signed');
    assert.equal(row.expires_at, '2027-06-30T00:00:00.000Z');
    assert.equal(JSON.parse(row.features).backupRestore, false);
    assert.deepEqual(JSON.parse(row.limits), { users: 10, branches: 3, products: -1 });
    const features = (await t.request('GET', '/licenses/features')).body.data.features;
    assert.equal(features.advancedReporting, true);
    assert.equal(features.backupRestore, false);
  });

  it('refuses a licence without a signed copy, or one that is not for this licence and PC', async () => {
    const refused = async (body, text) => {
      const answer = await store(body);
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body.error.code, 'LICENCE_NOT_SIGNED');
      assert.match(answer.body.error.message, text);
    };
    await refused({ license_key: KEY, tier: 'enterprise', features: JSON.stringify(GOLD) }, /did not send a signed licence/);
    await refused({ license_key: KEY, licence_token: t.licenceToken({ licenseKey: KEY, deviceId: 'another-pc' }) }, /for another PC/);
    await refused({ license_key: KEY, licence_token: t.licenceToken({ licenseKey: 'OTHE-RKEY-0000-0000-0000' }) }, /could not be checked/);
    const ended = new Date(Date.now() - 1000);
    await refused({ license_key: KEY, licence_token: t.licenceToken({ licenseKey: KEY, iat: new Date(Date.now() - 61 * 86400000), until: ended }) }, /has run out/);

    // Signed by a key this app doesn't know (someone's own key)
    const { privateKey } = generateKeyPairSync('ed25519');
    const claims = { kid: 'made-up-key-0000', typ: 'licence', khash: keyHash(KEY), dev: t.deviceId, features: GOLD, iat: new Date().toISOString(), until: new Date(Date.now() + 86400000).toISOString() };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const forged = `v1.${payload}.${sign(null, Buffer.from(`v1.${payload}`), privateKey).toString('base64url')}`;
    await refused({ license_key: KEY, licence_token: forged }, /could not be checked/);

    // A signed licence with a changed payload
    const good = t.licenceToken({ licenseKey: KEY, features: { customers: true, maxUsers: 1, maxBranches: 1, maxProducts: 50 } });
    const [prefix, body, signature] = good.split('.');
    const changed = JSON.parse(Buffer.from(body, 'base64url').toString());
    changed.features = GOLD;
    await refused({ license_key: KEY, licence_token: `${prefix}.${Buffer.from(JSON.stringify(changed)).toString('base64url')}.${signature}` }, /could not be checked/);

    // Nothing was stored by any of them
    assert.equal(await t.count('licenses', { license_key: 'OTHE-RKEY-0000-0000-0000' }), 0);
  });

  it('only for administrators', async () => {
    const answer = await t.request('POST', '/licenses/store', { as: 'pharmacist', body: t.storeBody({ licenseKey: KEY }) });
    assert.equal(answer.status, 403);
    assert.ok(signTestToken);
  });
});
