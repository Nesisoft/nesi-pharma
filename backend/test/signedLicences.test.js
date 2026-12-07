/**
 * Signed licences (1.4.0: services/licenceToken.js, services/entitlement.js).
 * Anyone at the PC can edit pharmacy.db, so what a licence lets the pharmacy
 * use comes only from the licence the licence server signed for this PC:
 * - an unsigned, edited, other-PC or expired-lease licence is the free plan
 *   (plus backups when its plan had them), whatever feature_config says;
 * - a valid licence check brings a new signed licence and a new lease;
 * - the free plan is the server's signed copy, or the built-in one.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';
import { freePlanToken, signTestToken, keyHash, FULL_PLAN } from './licenceSigning.js';

const KEY = 'SIGN-EDLI-CENC-E000-0001';
const DAY = 24 * 60 * 60 * 1000;
const GOLD = { customers: true, advancedReporting: true, cashReconciliation: true, backupRestore: true, maxUsers: 10, maxBranches: 3, maxProducts: -1 };

let t;
let token;
let entitlementModule;
let checkModule;
let isBackupLicensed;

before(async () => {
  t = await startTestServer({ plan: 'free' });
  token = await import('../src/services/licenceToken.js');
  entitlementModule = await import('../src/services/entitlement.js');
  checkModule = await import('../src/services/licenceCheck.js');
  ({ isBackupLicensed } = await import('../src/services/backups.js'));
});

after(async () => {
  checkModule?.configureLicenceCheck({ apiUrl: '' });
  await t?.close();
});

const features = async (as = 'admin') => (await t.request('GET', '/licenses/features', { as })).body.data.features;
const current = async () => (await t.request('GET', '/licenses/current')).body.data;
const activeRow = () => t.db('licenses').where({ status: 'active' }).first();

async function storeSigned(options = {}) {
  const stored = await t.request('POST', '/licenses/store', { body: t.storeBody({ licenseKey: KEY, plan: 'gold', features: GOLD, ...options }) });
  assert.equal(stored.status, 201, JSON.stringify(stored.body));
}

// What someone at the PC could do with the database: every feature on
async function editEverythingOn() {
  await t.db('system_settings').where('setting_key', 'feature_config')
    .update({ setting_value: JSON.stringify(Object.fromEntries(Object.keys(FULL_PLAN).filter((k) => !k.startsWith('max')).map((k) => [k, true]))) });
  await t.db('licenses').where({ status: 'active' }).update({ features: JSON.stringify(FULL_PLAN) });
}

describe('Reading a signed licence', () => {
  const claims = (extra = {}) => ({
    typ: 'licence', khash: keyHash(KEY), dev: 'pc-1', features: GOLD,
    iat: '2026-12-01T00:00:00.000Z', until: '2027-01-30T00:00:00.000Z', ...extra,
  });
  const at = (iso) => Date.parse(iso);

  it('is good for its key, its PC and until its lease ends', () => {
    const signed = signTestToken(claims());
    const good = token.checkLicenceToken(signed, { licenseKey: ` ${KEY.toLowerCase()} `, deviceId: 'pc-1', now: at('2027-01-01T00:00:00Z') });
    assert.equal(good.valid, true);
    assert.equal(good.until, '2027-01-30T00:00:00.000Z');
    const reason = (options) => token.checkLicenceToken(signed, { licenseKey: KEY, deviceId: 'pc-1', now: at('2027-01-01T00:00:00Z'), ...options }).reason;
    assert.equal(reason({ deviceId: 'pc-2' }), 'other_device');
    assert.equal(reason({ deviceId: null }), 'other_device');
    assert.equal(reason({ licenseKey: 'OTHE-RKEY-0000-0000-0000' }), 'other_licence');
    assert.equal(reason({ now: at('2027-01-30T00:00:00Z') }), 'lease_ended');
    // A PC clock set back before the licence was issued doesn't help: it counts from then
    assert.equal(token.checkLicenceToken(signed, { licenseKey: KEY, deviceId: 'pc-1', now: at('2020-01-01T00:00:00Z') }).valid, true);
  });

  it("is good for whichever PC it names on the cloud server (the main PC's licence), still only for its key and lease", () => {
    const signed = signTestToken(claims());
    const check = (options) => token.checkLicenceToken(signed, { licenseKey: KEY, anyDevice: true, now: at('2027-01-01T00:00:00Z'), ...options });
    assert.equal(check({}).valid, true);
    assert.equal(check({ deviceId: 'the-cloud' }).valid, true);
    assert.equal(check({ licenseKey: 'OTHE-RKEY-0000-0000-0000' }).reason, 'other_licence');
    assert.equal(check({ now: at('2027-01-30T00:00:00Z') }).reason, 'lease_ended');
    assert.equal(token.checkLicenceToken(null, { licenseKey: KEY, anyDevice: true }).reason, 'missing');

    // As the entitlement reads a licence row: off the cloud server, this PC's device id
    const row = { license_key: KEY, licence_token: signed };
    const trust = (options) => entitlementModule.licenceTrust(row, { now: at('2027-01-01T00:00:00Z'), ...options });
    assert.equal(trust({}).state, 'other_device');
    assert.equal(trust({ anyDevice: true }).state, 'signed');
    assert.equal(trust({ anyDevice: true }).until, '2027-01-30T00:00:00.000Z');
    assert.equal(trust({ anyDevice: true, now: at('2027-02-01T00:00:00Z') }).state, 'lease_ended');
  });

  it('is refused when missing, malformed, signed by an unknown key or changed', () => {
    const check = (value) => token.checkLicenceToken(value, { licenseKey: KEY, deviceId: 'pc-1', now: at('2027-01-01T00:00:00Z') }).reason;
    assert.equal(check(null), 'missing');
    assert.equal(check('not-a-token'), 'malformed');
    assert.equal(check('v1.!!!.???'), 'malformed');
    assert.equal(check(signTestToken(claims(), { kid: 'some-other-key00' })), 'unknown_key');
    const [prefix, payload, signature] = signTestToken(claims()).split('.');
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), features: FULL_PLAN })).toString('base64url');
    assert.equal(check(`${prefix}.${edited}.${signature}`), 'bad_signature');
    assert.equal(check(signTestToken(claims({ typ: 'free_plan' }))), 'malformed');
  });

  it('reads a signed free plan only', () => {
    const plan = { code: 'BASIC', limits: { maxUsers: 1, maxBranches: 1, maxProducts: 50 }, features: { customers: true } };
    assert.deepEqual(token.readFreePlanToken(freePlanToken(plan)), plan);
    assert.equal(token.readFreePlanToken(signTestToken(claims())), null);
    assert.equal(token.readFreePlanToken('v1.x.y'), null);
  });

  it('trusts the keys built into the app outside tests', async () => {
    const { LICENCE_PUBLIC_KEYS } = await import('../src/constants/licencePublicKeys.js');
    assert.deepEqual(Object.keys(LICENCE_PUBLIC_KEYS), ['6d83f787bbc4362c']);
  });
});

describe('What a licence lets the pharmacy use', () => {
  beforeEach(async () => {
    await t.db('licenses').delete();
    await t.db('system_settings').whereIn('setting_key', ['feature_config', 'free_plan']).delete();
  });

  it('a signed licence: its plan', async () => {
    await storeSigned();
    const now = await current();
    assert.equal(now.entitlement.source, 'licence');
    assert.equal(now.entitlement.trust.state, 'signed');
    assert.ok(Date.parse(now.entitlement.trust.until) > Date.now() + 59 * DAY);
    assert.equal((await features('cashier')).advancedReporting, true);
    assert.equal(await isBackupLicensed(), true);
  });

  it('editing the database switches nothing on beyond the signed plan', async () => {
    await storeSigned({ features: { ...GOLD, advancedReporting: false, backupRestore: false } });
    await editEverythingOn();
    const on = await features('cashier');
    assert.equal(on.advancedReporting, false);
    assert.equal(on.backupRestore, false);
    assert.equal(on.customers, true);
    assert.equal(await isBackupLicensed(), false);
    // Settings > Features can't switch it on either
    const saved = await t.request('POST', '/system-settings', { body: { setting_key: 'feature_config', setting_value: JSON.stringify({ ...on, advancedReporting: true }), setting_type: 'json' } });
    assert.ok(saved.status === 200 || saved.status === 201, JSON.stringify(saved.body));
    assert.equal((await features()).advancedReporting, false);
  });

  it('a licence without a signed copy (stored by 1.3.0, or written into the database) is the free plan, keeping backups its plan had', async () => {
    await storeSigned();
    await t.db('licenses').where({ status: 'active' }).update({ licence_token: null });
    await editEverythingOn();
    const now = await current();
    assert.equal(now.entitlement.source, 'unconfirmed');
    assert.equal(now.entitlement.trust.state, 'unsigned');
    const on = await features();
    assert.equal(on.advancedReporting, false);
    assert.equal(on.cashReconciliation, false);
    assert.equal(on.backupRestore, true, 'backups keep running');
    assert.equal(await isBackupLicensed(), true);
  });

  it('a backup restored on another PC: the licence is for the other PC', async () => {
    await storeSigned();
    await t.db('licenses').where({ status: 'active' }).update({ licence_token: t.licenceToken({ licenseKey: KEY, deviceId: 'the-other-pc', features: GOLD }) });
    const now = await current();
    assert.equal(now.entitlement.source, 'unconfirmed');
    assert.equal(now.entitlement.trust.state, 'other_device');
    assert.equal((await features()).advancedReporting, false);
  });

  it('a lease that ended (no valid check for 60 days) is the free plan, until a valid check', async () => {
    await storeSigned();
    const ended = t.licenceToken({ licenseKey: KEY, features: GOLD, iat: new Date(Date.now() - 61 * DAY) });
    await t.db('licenses').where({ status: 'active' }).update({ licence_token: ended });
    const now = await current();
    assert.equal(now.entitlement.trust.state, 'lease_ended');
    assert.ok(Date.parse(now.entitlement.trust.until) < Date.now());
    assert.equal((await features()).advancedReporting, false);

    checkModule.configureLicenceCheck({
      apiUrl: 'https://licence.test',
      isBusy: () => false,
      fetchImpl: async (url, init) => {
        if (!init?.body) return new Response('{}', { status: 404 });
        return new Response(JSON.stringify({
          success: true,
          data: { valid: true, license: { tier: 'STANDARD', tierCode: 'GOLD', features: GOLD }, token: t.licenceToken({ licenseKey: KEY, plan: 'GOLD', features: GOLD }) },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const result = await checkModule.checkLicence({ force: true });
    assert.equal(result.outcome, 'valid');
    assert.equal((await current()).entitlement.trust.state, 'signed');
    assert.equal((await features()).advancedReporting, true);
  });

  it('no licence: the free plan, whatever feature_config says', async () => {
    await t.db('system_settings').insert({ id: 'fc-1', organization_id: t.organization.id, setting_key: 'feature_config', setting_value: JSON.stringify({ advancedReporting: true, backupRestore: true }), setting_type: 'json', created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    const on = await features();
    assert.equal(on.advancedReporting, false);
    assert.equal(on.backupRestore, false);
    assert.equal(await isBackupLicensed(), false);
    const { entitlement } = entitlementModule;
    assert.equal((await entitlement(t.db, t.organization.id)).trust, null);
  });
});

describe('The licence check and signed licences', () => {
  const calls = [];
  let answer;
  const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  before(() => {
    checkModule.configureLicenceCheck({
      apiUrl: 'https://licence.test',
      isBusy: () => false,
      fetchImpl: async (url, init) => {
        calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
        return answer(url);
      },
    });
  });

  beforeEach(async () => {
    calls.length = 0;
    await t.db('licenses').delete();
    await t.db('system_settings').whereIn('setting_key', ['feature_config', 'free_plan']).delete();
    await storeSigned({ iat: new Date(Date.now() - 10 * DAY) });
  });

  const validWith = (signed) => (url) => (url.endsWith('/plans')
    ? respond(404, {})
    : respond(200, { success: true, data: { valid: true, license: { tier: 'STANDARD', tierCode: 'GOLD', features: GOLD }, token: signed } }));

  it('asks for a signed licence for this PC and keeps the new one (a new lease)', async () => {
    const before = (await activeRow()).licence_token;
    const fresh = t.licenceToken({ licenseKey: KEY, plan: 'GOLD', features: GOLD });
    answer = validWith(fresh);
    await checkModule.checkLicence({ force: true });
    const verify = calls.find((call) => call.url.endsWith('/verify'));
    assert.equal(verify.body.tokenVersion, 1);
    assert.equal(verify.body.deviceId, t.deviceId);
    assert.equal(verify.body.activationId, 'activation-test');
    const row = await activeRow();
    assert.notEqual(row.licence_token, before);
    assert.equal(row.licence_token, fresh);
  });

  it('keeps its licence when the answer\'s one is not for this PC, or is missing', async () => {
    const before = (await activeRow()).licence_token;
    for (const signed of [t.licenceToken({ licenseKey: KEY, deviceId: 'the-other-pc' }), null, 'v1.broken.token']) {
      answer = validWith(signed);
      const result = await checkModule.checkLicence({ force: true });
      assert.equal(result.outcome, 'valid');
      assert.equal((await activeRow()).licence_token, before);
    }
  });

  it('"activated on another PC" is recorded, not a strike', async () => {
    answer = (url) => (url.endsWith('/plans')
      ? respond(404, {})
      : respond(403, { success: false, code: 'ACTIVATION_OTHER_DEVICE', error: 'This licence is activated on another PC' }));
    const result = await checkModule.checkLicence({ force: true });
    assert.equal(result.outcome, 'activation_other_device');
    const row = await activeRow();
    assert.equal(row.check_status, 'activation_other_device');
    assert.equal(row.rejection_count, 0);
  });
});

describe('The free plan', () => {
  const plan = { code: 'BASIC', limits: { maxUsers: 2, maxBranches: 1, maxProducts: 75 }, features: { customers: true, stockAdjustments: true } };
  let freePlan;

  before(async () => {
    freePlan = await import('../src/services/freePlan.js');
  });

  beforeEach(async () => {
    await t.db('system_settings').where('setting_key', 'free_plan').delete();
  });

  const cache = (value) => t.db('system_settings').insert({
    id: `fp-${Math.random()}`, organization_id: t.organization.id, setting_key: 'free_plan', setting_value: JSON.stringify(value),
    setting_type: 'json', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });

  it('is the server\'s signed copy', async () => {
    const signed = freePlan.signedFreePlanFrom({ plans: [], freePlanToken: freePlanToken(plan) }, { fetchedAt: new Date().toISOString() });
    await freePlan.saveFreePlan(t.db, t.organization.id, signed, new Date().toISOString());
    const read = await freePlan.readFreePlan(t.db, t.organization.id);
    assert.equal(read.source, 'server');
    assert.deepEqual(read.limits, { users: 2, branches: 1, products: 75 });
    assert.equal(read.features.stockAdjustments, true);
    assert.equal(await freePlan.isFreePlanStale(t.db, t.organization.id), false);
  });

  it('ignores a cached copy that is unsigned or edited, and uses the built-in one', async () => {
    const builtin = freePlan.builtinFreePlan();
    await cache({ code: 'BASIC', features: { advancedReporting: true, backupRestore: true }, limits: { users: -1, branches: -1, products: -1 }, fetchedAt: new Date().toISOString() });
    assert.deepEqual(await freePlan.readFreePlan(t.db, t.organization.id), builtin);
    assert.equal(await freePlan.isFreePlanStale(t.db, t.organization.id), true);

    await t.db('system_settings').where('setting_key', 'free_plan').delete();
    const [prefix, payload, signature] = freePlanToken(plan).split('.');
    const edited = JSON.parse(Buffer.from(payload, 'base64url').toString());
    edited.plan.features.backupRestore = true;
    await cache({ token: `${prefix}.${Buffer.from(JSON.stringify(edited)).toString('base64url')}.${signature}`, fetchedAt: new Date().toISOString() });
    assert.deepEqual(await freePlan.readFreePlan(t.db, t.organization.id), builtin);
  });

  it('a /plans answer without a signed free plan (an older server) changes nothing', () => {
    assert.equal(freePlan.signedFreePlanFrom({ plans: [{ ...plan, limits: plan.limits }] }), null);
  });
});
