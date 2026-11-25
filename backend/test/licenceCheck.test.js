import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, TEST_PASSWORD } from './harness.js';
import {
  classifyVerifyAnswer,
  isCheckDue,
  configureLicenceCheck,
  checkLicence,
  FEATURE_CONFIG_KEY,
  PLAN_RECORD_KEY,
  NOTICE_KEY,
} from '../src/services/licenceCheck.js';
import { mergePlanFeatures, featuresSwitchedOff, isCompletePlan, toAppFeatures, APP_FEATURE_KEYS } from '../src/constants/features.js';
import { isBackupLicensed } from '../src/services/backups.js';

const KEY = 'GOLD-AAAA-BBBB-CCCC-DDDD';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// A valid answer, with the licence signed for this PC as the licence server
// signs it (for the key asked about; only a whole plan is signed)
let askedKey = null;
const validAnswer = (license) => json(200, {
  success: true,
  message: 'License is valid',
  data: {
    valid: true,
    license,
    pharmacy: null,
    token: isCompletePlan(license.features)
      ? t.licenceToken({ licenseKey: askedKey || KEY, features: license.features, plan: license.tierCode ?? null, tier: license.tier, exp: license.expiresAt ?? null, aid: 'act-1' })
      : null,
  },
});
const rejection = (status, error) => json(status, { success: false, error });

// The plan as the admin platform has it now (Gold changed since activation:
// prescriptions added, backups removed, more users, a new expiry)
const GOLD_NOW = {
  tier: 'BASIC',
  tierCode: 'GOLD_TIER',
  status: 'ACTIVE',
  features: {
    customers: true,
    barcodeScanning: true,
    prescriptions: true,
    backupRestore: false,
    apiAccess: true,
    maxUsers: 20,
    maxBranches: 3,
    maxProducts: -1,
  },
  validFrom: '2026-01-01T00:00:00.000Z',
  expiresAt: '2027-06-30T00:00:00.000Z',
};
// The plan stored when the licence was activated
const GOLD_AT_ACTIVATION = { customers: true, barcodeScanning: true, backupRestore: true, prescriptions: false };

// A fake licence server
const server = { calls: [], answer: () => validAnswer(GOLD_NOW) };
async function fakeFetch(url, init) {
  // The free plan (GET /plans): not this server's business here
  if (!init.body) return json(404, { success: false, error: 'Not found' });
  const body = JSON.parse(init.body);
  askedKey = body?.licenseKey || null;
  server.calls.push({ url, body, hasTimeout: Boolean(init.signal) });
  return server.answer(url, init);
}

// One database for the whole file (the backend's database module is loaded once)
let t;

before(async () => {
  t = await startTestServer({ plan: 'free' });
});

after(async () => {
  configureLicenceCheck({ apiUrl: '' });
  await t?.close();
});

describe('Licence check: pure parts', () => {
  describe('classifyVerifyAnswer', () => {
    const cases = [
      ['a valid licence', { status: 200, body: { success: true, data: { valid: true, license: { tier: 'BASIC' } } } }, 'valid'],
      ['200 without valid: true', { status: 200, body: { success: true, data: {} } }, 'unreachable'],
      ['revoked', { status: 403, body: { success: false, error: 'License has been revoked' } }, 'revoked'],
      ['suspended', { status: 403, body: { success: false, error: 'License has been suspended' } }, 'suspended'],
      ['expired', { status: 403, body: { success: false, error: 'License has expired' } }, 'expired'],
      ['pharmacy not active', { status: 403, body: { success: false, error: 'Pharmacy account is not active' } }, 'pharmacy_inactive'],
      ['a machine code, if the server adds one', { status: 403, body: { success: false, code: 'LICENSE_REVOKED', error: 'Revoked' } }, 'revoked'],
      ['an unknown 403', { status: 403, body: { success: false, error: 'Forbidden by proxy' } }, 'unreachable'],
      ['an unknown key', { status: 404, body: { success: false, error: 'License key not found' } }, 'not_found'],
      ['a malformed key', { status: 400, body: { success: false, error: 'Invalid license key checksum' } }, 'not_found'],
      ['a 404 HTML page from a proxy', { status: 404, body: null }, 'unreachable'],
      ['rate limited', { status: 429, body: { success: false, error: 'Too many verification requests, please try again later.' } }, 'unreachable'],
      ['a server error', { status: 500, body: { success: false, error: 'License verification failed' } }, 'unreachable'],
      ['a 502 HTML page', { status: 502, body: null }, 'unreachable'],
      ['no network', { error: new TypeError('fetch failed') }, 'unreachable'],
      ['a timeout', { error: Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) }, 'unreachable'],
      ['an abort', { error: Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }) }, 'unreachable'],
    ];
    for (const [name, answer, kind] of cases) {
      it(`${name} -> ${kind}`, () => {
        assert.equal(classifyVerifyAnswer(answer).kind, kind);
      });
    }

    it('says why the server could not be reached', () => {
      assert.match(classifyVerifyAnswer({ error: Object.assign(new Error('x'), { name: 'TimeoutError' }) }).reason, /took too long/);
      assert.match(classifyVerifyAnswer({ status: 503, body: null }).reason, /503/);
    });
  });

  describe('isCheckDue', () => {
    const now = new Date('2026-11-11T12:00:00.000Z');
    const ago = (ms) => new Date(now.getTime() - ms).toISOString();
    const HOUR = 3600 * 1000;

    it('is due when never checked or the date is unreadable', () => {
      assert.equal(isCheckDue(null, now), true);
      assert.equal(isCheckDue('not a date', now), true);
    });

    it('waits an hour between checks by default, or the age asked for', () => {
      assert.equal(isCheckDue(ago(30 * 60 * 1000), now), false);
      assert.equal(isCheckDue(ago(HOUR), now), true);
      assert.equal(isCheckDue(ago(5 * HOUR), now, 12 * HOUR), false);
      assert.equal(isCheckDue(ago(12 * HOUR), now, 12 * HOUR), true);
    });

    it('is due when the last check is dated in the future (the PC clock went back)', () => {
      assert.equal(isCheckDue(ago(-10 * 60 * 1000), now), false);
      assert.equal(isCheckDue(ago(-2 * HOUR), now), true);
      assert.equal(isCheckDue(ago(-2 * 24 * HOUR), now, 12 * HOUR), true);
    });
  });

  describe('mergePlanFeatures', () => {
    it('switches off a feature the plan does not include, even one the pharmacy switched on', () => {
      const next = mergePlanFeatures({ customers: true, backupRestore: true }, { customers: true }, { customers: true });
      assert.equal(next.backupRestore, false);
      assert.equal(next.customers, true);
    });

    it('keeps the pharmacy\'s off-switch for a feature still in the plan', () => {
      const next = mergePlanFeatures({ customers: false }, { customers: true }, { customers: true });
      assert.equal(next.customers, false);
    });

    it('switches on a feature new in the plan, and adds features the config lacks', () => {
      const next = mergePlanFeatures({ customers: false }, { customers: false }, { customers: true, prescriptions: true });
      assert.equal(next.customers, true);
      assert.equal(next.prescriptions, true);
      assert.deepEqual(Object.keys(next).sort(), [...APP_FEATURE_KEYS].sort());
    });

    it('keeps keys that are not plan features, and does not change its input', () => {
      const stored = { customers: true, somethingElse: 'kept' };
      const next = mergePlanFeatures(stored, {}, {});
      assert.equal(next.somethingElse, 'kept');
      assert.deepEqual(stored, { customers: true, somethingElse: 'kept' });
      assert.deepEqual(featuresSwitchedOff(stored, next), ['customers']);
    });

    it('knows a whole plan only by its three limits', () => {
      assert.equal(isCompletePlan({ customers: true, maxUsers: 1, maxBranches: 1, maxProducts: -1 }), true);
      assert.equal(isCompletePlan({ customers: true, maxUsers: 1, maxBranches: 1 }), false);
      assert.equal(isCompletePlan({}), false);
      assert.equal(isCompletePlan(null), false);
    });
  });
});

describe('Licence check against the licence server', () => {
  before(() => {
    configureLicenceCheck({ apiUrl: 'https://licence.test/', fetchImpl: fakeFetch, routeWaitMs: 3000 });
  });

  beforeEach(() => {
    server.calls.length = 0;
    server.answer = () => validAnswer(GOLD_NOW);
    configureLicenceCheck({ apiUrl: 'https://licence.test/', isBusy: () => false });
  });

  // Activation as the app does it (a licence stored before plan codes:
  // tier basic, no plan_code)
  async function activate({ key = KEY, features = GOLD_AT_ACTIVATION } = {}) {
    const stored = await t.request('POST', '/licenses/store', {
      body: t.storeBody({
        licenseKey: key,
        tier: 'basic',
        plan: null,
        aid: 'act-1',
        exp: '2027-01-01T00:00:00.000Z',
        features: { ...features, maxUsers: 10, maxBranches: 3, maxProducts: -1 },
      }),
    });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
    return stored.body.data;
  }

  async function setting(key) {
    const row = await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: key }).first();
    return row ? JSON.parse(row.setting_value) : null;
  }

  async function setSavedFeatures(features) {
    await t.db('system_settings')
      .where({ organization_id: t.organization.id, setting_key: FEATURE_CONFIG_KEY })
      .update({ setting_value: JSON.stringify(features) });
  }

  const activeRow = () => t.db('licenses').where({ organization_id: t.organization.id, status: 'active' }).first();
  const check = (as = 'cashier', body = {}) => t.request('POST', '/licenses/check', { as, body });

  it('applies a changed plan to the same licence row, and keeps its history', async () => {
    const stored = await activate();
    const historyBefore = await t.count('licenses');

    const { status, body } = await check('cashier');

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.checking, false);
    assert.equal(body.data.result.outcome, 'valid');
    assert.equal(body.data.result.changed, true);
    const row = await activeRow();
    assert.equal(row.id, stored.id);
    assert.equal(row.activated_at, stored.activated_at);
    assert.equal(await t.count('licenses'), historyBefore);
    assert.equal(row.plan_code, 'gold_tier');
    assert.equal(row.tier, 'basic');
    assert.equal(row.expires_at, '2027-06-30T00:00:00.000Z');
    assert.deepEqual(JSON.parse(row.limits), { users: 20, branches: 3, products: -1 });
    assert.equal(JSON.parse(row.features).prescriptions, true);
    assert.equal(JSON.parse(row.features).apiAccess, undefined);
    assert.equal(row.check_status, 'valid');
    assert.ok(row.last_verified_at);
    assert.equal(row.last_checked_at, row.last_verified_at);
    assert.equal(row.check_error, null);
    // Asked about this licence, with a timeout
    assert.equal(server.calls.length, 1);
    assert.equal(server.calls[0].url, 'https://licence.test/api/public/license/verify');
    assert.equal(server.calls[0].body.licenseKey, KEY);
    assert.equal(server.calls[0].hasTimeout, true);
    // GET /licenses/current shows what the check found
    const current = await t.request('GET', '/licenses/current', { as: 'cashier' });
    assert.equal(current.body.data.check_status, 'valid');
    assert.equal(current.body.data.plan_code, 'gold_tier');
  });

  it('switches off features outside the plan, keeps the pharmacy\'s own switches and tells admins once', async () => {
    await activate();
    // The pharmacy switched barcode scanning off and the (old) plan's backups stay on
    await setSavedFeatures({ ...(await setting(FEATURE_CONFIG_KEY)), barcodeScanning: false });
    assert.equal(await isBackupLicensed(), true);

    const { body } = await check('cashier');

    const features = await setting(FEATURE_CONFIG_KEY);
    assert.equal(features.prescriptions, true, 'new in the plan: switched on');
    assert.equal(features.backupRestore, false, 'no longer in the plan: switched off');
    assert.equal(features.barcodeScanning, false, 'the pharmacy\'s own switch stays');
    assert.equal(features.customers, true);
    assert.equal(features.auditLog, false);
    assert.deepEqual(body.data.result.switchedOff, ['backupRestore']);
    assert.equal(await isBackupLicensed(), false);
    const record = await setting(PLAN_RECORD_KEY);
    assert.equal(record.source, 'licence');
    assert.equal(record.planCode, 'gold_tier');
    assert.equal(record.features.prescriptions, true);

    // Admins see the notice; other staff don't
    assert.equal((await t.request('GET', '/licenses/notice', { as: 'cashier' })).status, 403);
    const notice = await t.request('GET', '/licenses/notice');
    assert.deepEqual(notice.body.data.features, ['backupRestore']);
    assert.equal(notice.body.data.planCode, 'gold_tier');

    // The same plan again changes nothing and adds nothing to the notice
    const again = await check('admin', { force: true });
    assert.equal(again.body.data.result.changed, false);
    assert.deepEqual(again.body.data.result.switchedOff, []);

    // Once dismissed it is gone
    await t.request('POST', '/licenses/notice/dismiss', { body: { id: notice.body.data.id } });
    assert.equal((await t.request('GET', '/licenses/notice')).body.data, null);

    // The pharmacy switches prescriptions off; the next check keeps that
    await setSavedFeatures({ ...(await setting(FEATURE_CONFIG_KEY)), prescriptions: false });
    await check('admin', { force: true });
    assert.equal((await setting(FEATURE_CONFIG_KEY)).prescriptions, false);
  });

  it('checks at most once an hour; only an admin can force a check', async () => {
    await activate();
    await check('cashier');
    assert.equal(server.calls.length, 1);

    const second = await check('cashier');
    assert.equal(second.body.data.result.outcome, 'throttled');
    const cashierForce = await check('cashier', { force: true });
    assert.equal(cashierForce.body.data.result.outcome, 'throttled');
    const pharmacistForce = await check('pharmacist', { force: true });
    assert.equal(pharmacistForce.body.data.result.outcome, 'throttled');
    assert.equal(server.calls.length, 1);

    const adminForce = await check('admin', { force: true });
    assert.equal(adminForce.body.data.result.outcome, 'valid');
    assert.equal(server.calls.length, 2);
  });

  it('ignores licence data sent with a check', async () => {
    await activate();
    const { status } = await check('cashier', {
      license_key: 'EVIL-AAAA-BBBB-CCCC-DDDD',
      features: { auditLog: true },
      plan_code: 'enterprise',
      expires_at: '2099-01-01',
    });

    assert.equal(status, 200);
    const row = await activeRow();
    assert.equal(row.license_key, KEY);
    assert.equal(row.plan_code, 'gold_tier');
    assert.equal(server.calls[0].body.licenseKey, KEY);
    assert.equal((await setting(FEATURE_CONFIG_KEY)).auditLog, false);
  });

  it('changes only the plan code and expiry when the answer lacks the whole plan', async () => {
    await activate();
    const before = await setting(FEATURE_CONFIG_KEY);
    for (const features of [{}, { customers: true, maxUsers: 5, maxBranches: 1 }]) {
      server.answer = () => validAnswer({ ...GOLD_NOW, features });
      const { body } = await check('admin', { force: true });

      assert.equal(body.data.result.outcome, 'valid');
      assert.equal(body.data.result.planKnown, false);
      assert.equal(body.data.result.changed, false);
      const row = await activeRow();
      assert.equal(row.plan_code, 'gold_tier');
      assert.equal(row.expires_at, '2027-06-30T00:00:00.000Z');
      // The plan stored at activation (every app feature, as signed)
      assert.deepEqual(JSON.parse(row.features), toAppFeatures(GOLD_AT_ACTIVATION));
      assert.deepEqual(JSON.parse(row.limits), { users: 10, branches: 3, products: -1 });
      assert.deepEqual(await setting(FEATURE_CONFIG_KEY), before);
    }
  });

  it('uses the tier as the plan when the server sends no plan code', async () => {
    await activate();
    server.answer = () => validAnswer({ ...GOLD_NOW, tier: 'PROFESSIONAL', tierCode: null });
    await check('admin', { force: true });

    const row = await activeRow();
    assert.equal(row.plan_code, 'professional');
    assert.equal(row.tier, 'professional');
  });

  for (const [text, status] of [
    ['License has been revoked', 'revoked'],
    ['License has been suspended', 'suspended'],
    ['License has expired', 'expired'],
    ['Pharmacy account is not active', 'pharmacy_inactive'],
  ]) {
    it(`only records "${text}" (warn only: the licence and its features stay)`, async () => {
      await activate();
      await check('admin', { force: true });
      const before = await activeRow();
      const featuresBefore = await setting(FEATURE_CONFIG_KEY);
      server.answer = () => rejection(403, text);

      const { body } = await check('admin', { force: true });

      assert.equal(body.data.result.outcome, status);
      assert.equal(body.data.result.changed, false);
      const row = await activeRow();
      assert.equal(row.id, before.id);
      assert.equal(row.status, 'active');
      assert.equal(row.check_status, status);
      assert.equal(row.last_verified_at, before.last_verified_at);
      assert.ok(row.last_checked_at >= before.last_checked_at);
      assert.equal(row.features, before.features);
      assert.equal(row.expires_at, before.expires_at);
      assert.deepEqual(await setting(FEATURE_CONFIG_KEY), featuresBefore);
      assert.equal(body.data.licence.checkStatus, status);
    });
  }

  it('only records a key the server does not know', async () => {
    await activate();
    const featuresBefore = await setting(FEATURE_CONFIG_KEY);
    server.answer = () => rejection(404, 'License key not found');

    const { body } = await check('admin', { force: true });

    assert.equal(body.data.result.outcome, 'not_found');
    const row = await activeRow();
    assert.equal(row.status, 'active');
    assert.equal(row.check_status, 'not_found');
    assert.deepEqual(await setting(FEATURE_CONFIG_KEY), featuresBefore);
  });

  for (const [name, answer] of [
    ['no network', () => Promise.reject(new TypeError('fetch failed'))],
    ['a timeout', () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))],
    ['rate limiting', () => rejection(429, 'Too many verification requests, please try again later.')],
    ['a server error', () => rejection(500, 'License verification failed')],
    ['an HTML error page', () => new Response('<html>Bad gateway</html>', { status: 502 })],
  ]) {
    it(`changes nothing but the time of the attempt after ${name}`, async () => {
      await activate();
      await check('admin', { force: true });
      const before = await activeRow();
      const featuresBefore = await setting(FEATURE_CONFIG_KEY);
      server.answer = answer;

      const { body } = await check('admin', { force: true });

      assert.equal(body.data.result.outcome, 'unreachable');
      const row = await activeRow();
      assert.equal(row.status, 'active');
      assert.equal(row.check_status, 'valid', 'the server\'s last answer stays');
      assert.equal(row.last_verified_at, before.last_verified_at);
      assert.ok(row.check_error);
      assert.ok(row.last_checked_at >= before.last_checked_at);
      assert.equal(row.features, before.features);
      assert.deepEqual(await setting(FEATURE_CONFIG_KEY), featuresBefore);
    });
  }

  it('asks the server once when two checks start together', async () => {
    await activate();
    let release;
    server.answer = () => new Promise((resolve) => (release = () => resolve(validAnswer(GOLD_NOW))));

    const first = checkLicence({ force: true });
    const second = checkLicence({ force: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    const [a, b] = await Promise.all([first, second]);

    assert.equal(server.calls.length, 1);
    assert.equal(a.id, b.id);
  });

  it('answers "still checking" when the server is slow, and the result follows', async () => {
    await activate();
    configureLicenceCheck({ routeWaitMs: 50 });
    let release;
    server.answer = () => new Promise((resolve) => (release = () => resolve(validAnswer(GOLD_NOW))));
    try {
      const started = await check('cashier');
      assert.equal(started.body.data.checking, true);
      while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal((await t.request('GET', '/licenses/check', { as: 'cashier' })).body.data.checking, true);

      release();
      let state;
      for (let i = 0; i < 50; i += 1) {
        state = (await t.request('GET', '/licenses/check', { as: 'cashier' })).body.data;
        if (!state.checking) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(state.checking, false);
      assert.equal(state.result.id, started.body.data.runId);
      assert.equal(state.result.outcome, 'valid');
      assert.equal(state.licence.checkStatus, 'valid');
    } finally {
      configureLicenceCheck({ routeWaitMs: 3000 });
    }
  });

  it('writes nothing when a new licence is activated while the server is asked', async () => {
    await activate();
    server.answer = async () => {
      await activate({ key: 'NEWK-AAAA-BBBB-CCCC-DDDD', features: { customers: true } });
      return validAnswer(GOLD_NOW);
    };

    const result = await checkLicence({ force: true });

    assert.equal(result.outcome, 'superseded');
    const row = await activeRow();
    assert.equal(row.license_key, 'NEWK-AAAA-BBBB-CCCC-DDDD');
    assert.equal(row.last_checked_at, null);
    assert.equal(row.check_status, null);
    assert.equal((await setting(FEATURE_CONFIG_KEY)).prescriptions, false);
  });

  it('writes nothing when a restore starts while the server is asked', async () => {
    await activate();
    let busy = false;
    configureLicenceCheck({ isBusy: () => busy });
    server.answer = () => {
      busy = true;
      return validAnswer(GOLD_NOW);
    };

    const result = await checkLicence({ force: true });

    assert.equal(result.outcome, 'busy');
    assert.equal((await activeRow()).last_checked_at, null);
  });

  it('checks when the last check is dated in the future (the PC clock went back)', async () => {
    await activate();
    await t.db('licenses').where({ status: 'active' }).update({ last_checked_at: new Date(Date.now() + 2 * 86400000).toISOString() });

    const { body } = await check('cashier');

    assert.equal(body.data.result.outcome, 'valid');
    assert.equal(server.calls.length, 1);
  });

  it('does nothing without a licence server address, or without a licence', async () => {
    await activate();
    configureLicenceCheck({ apiUrl: '' });
    assert.equal((await check('admin', { force: true })).body.data.result.outcome, 'disabled');

    configureLicenceCheck({ apiUrl: 'https://licence.test/' });
    await t.request('POST', '/licenses/clear', { body: {} });
    assert.equal((await check('admin', { force: true })).body.data.result.outcome, 'unlicensed');
    assert.equal(server.calls.length, 0);
  });
});

describe('Licence routes', () => {

  // Activation's store, signed for this PC (features: the server's, limits included)
  const store = ({ key = KEY, tier = 'basic', features = { ...GOLD_AT_ACTIVATION, maxUsers: 10, maxBranches: 3, maxProducts: -1 } } = {}, as = 'admin') =>
    t.request('POST', '/licenses/store', {
      as,
      body: t.storeBody({ licenseKey: key, tier, plan: 'GOLD_TIER', aid: 'act-9', features }),
    });

  async function setting(key) {
    const row = await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: key }).first();
    return row ? JSON.parse(row.setting_value) : null;
  }

  it('lets only admins activate, deactivate or apply the free plan', async () => {
    for (const as of ['cashier', 'pharmacist']) {
      assert.equal((await store({}, as)).status, 403, `${as} store`);
      assert.equal((await t.request('POST', '/licenses/clear', { as, body: {} })).status, 403, `${as} clear`);
      const freePlan = await t.request('POST', '/licenses/free-plan', {
        as,
        body: { features: { stockAdjustments: true }, limits: { users: 1, branches: 1, products: 500 } },
      });
      assert.equal(freePlan.status, 403, `${as} free plan`);
      assert.equal((await t.request('POST', '/licenses/notice/dismiss', { as, body: {} })).status, 403, `${as} dismiss`);
    }
  });

  it('shows the full licence key only to admins', async () => {
    await store();

    const admin = await t.request('GET', '/licenses/current');
    assert.equal(admin.body.data.license_key, KEY);
    assert.equal(admin.body.data.activation_id, 'act-9');
    for (const as of ['cashier', 'pharmacist']) {
      const current = await t.request('GET', '/licenses/current', { as });
      assert.equal(current.status, 200);
      assert.equal(current.body.data.license_key, 'GOLD-****-****-****-DDDD');
      assert.equal(current.body.data.activation_id, null);
      assert.equal(current.body.data.plan_code, 'gold_tier');
      const history = await t.request('GET', '/licenses/history', { as });
      assert.ok(history.body.data.every((row) => !row.license_key.includes('AAAA')));
    }
  });

  it('gives every signed-in role the feature switches', async () => {
    await store();

    // A cashier may not read settings...
    assert.equal((await t.request('GET', '/system-settings/feature_config', { as: 'cashier' })).status, 403);
    // ...but gets the features the till needs
    const { status, body } = await t.request('GET', '/licenses/features', { as: 'cashier' });
    assert.equal(status, 200);
    assert.equal(body.data.features.customers, true);
    assert.equal(body.data.features.backupRestore, true);
    assert.ok(body.data.updatedAt);
  });

  it('activation stores the licence and its plan\'s features in one go', async () => {
    const { body } = await store();

    const features = await setting(FEATURE_CONFIG_KEY);
    assert.equal(features.customers, true);
    assert.equal(features.prescriptions, false);
    assert.deepEqual(Object.keys(features).sort(), [...APP_FEATURE_KEYS].sort());
    const record = await setting(PLAN_RECORD_KEY);
    assert.equal(record.licenceId, body.data.id);
    assert.equal(record.source, 'licence');
  });

  it('keeps the previous licence when storing a new one fails', async () => {
    const first = await store();
    const featuresBefore = await setting(FEATURE_CONFIG_KEY);
    await t.db.raw("CREATE TRIGGER fail_licence_insert BEFORE INSERT ON licenses BEGIN SELECT RAISE(ABORT, 'disk full'); END;");
    try {
      const failed = await store({
        key: 'NEWK-AAAA-BBBB-CCCC-DDDD',
        tier: 'professional',
        features: { auditLog: true, maxUsers: 1, maxBranches: 1, maxProducts: 1 },
      });
      assert.equal(failed.status, 500);
    } finally {
      await t.db.raw('DROP TRIGGER fail_licence_insert');
    }

    const current = await t.request('GET', '/licenses/current');
    assert.equal(current.body.data.id, first.body.data.id);
    assert.equal(current.body.data.status, 'active');
    assert.deepEqual(await setting(FEATURE_CONFIG_KEY), featuresBefore);
    const org = await t.db('organizations').where('id', t.organization.id).first();
    assert.equal(org.subscription_tier, 'basic');
  });

  it('stores a licence without its plan when the plan is not whole, and leaves the features alone', async () => {
    await store();
    // The pharmacy switched barcode scanning on (Gold had it at activation)
    const mine = { ...(await setting(FEATURE_CONFIG_KEY)), barcodeScanning: false };
    await t.db('system_settings')
      .where({ organization_id: t.organization.id, setting_key: FEATURE_CONFIG_KEY })
      .update({ setting_value: JSON.stringify(mine) });
    const recordBefore = await setting(PLAN_RECORD_KEY);

    // A signed plan without features, or without all three limits
    const incomplete = [
      {},
      { ...GOLD_AT_ACTIVATION },
      { ...GOLD_AT_ACTIVATION, maxUsers: 10, maxBranches: 3 },
    ];
    for (const [index, features] of incomplete.entries()) {
      const key = `NEW${index}-AAAA-BBBB-CCCC-DDDD`;
      const stored = await store({ key, features });
      assert.equal(stored.status, 201, JSON.stringify(stored.body));

      const row = await t.db('licenses').where({ license_key: key }).first();
      assert.equal(row.status, 'active');
      assert.deepEqual(JSON.parse(row.features), {}, `case ${index}: no plan features stored`);
      assert.deepEqual(JSON.parse(row.limits), {}, `case ${index}: no limits stored`);
      assert.deepEqual(await setting(FEATURE_CONFIG_KEY), mine, `case ${index}: features unchanged`);
      assert.deepEqual(await setting(PLAN_RECORD_KEY), recordBefore, `case ${index}: plan record unchanged`);
    }

    // The first licence check brings the plan; a new licence starts from it
    configureLicenceCheck({ apiUrl: 'https://licence.test/', fetchImpl: fakeFetch, isBusy: () => false });
    server.answer = () => validAnswer(GOLD_NOW);
    const result = await checkLicence({ force: true });
    assert.equal(result.outcome, 'valid');
    const row = await t.db('licenses').where({ license_key: 'NEW2-AAAA-BBBB-CCCC-DDDD' }).first();
    assert.deepEqual(JSON.parse(row.limits), { users: 20, branches: 3, products: -1 });
    const features = await setting(FEATURE_CONFIG_KEY);
    assert.equal(features.prescriptions, true);
    assert.equal(features.barcodeScanning, true);
    assert.equal(features.backupRestore, false);
    assert.equal((await setting(PLAN_RECORD_KEY)).licenceId, row.id);
  });

  it('never gives other staff the full licence key: not at sign-in, nor with the organization', async () => {
    await store();
    // Activation no longer copies the key to the organization...
    const org = await t.db('organizations').where('id', t.organization.id).first();
    assert.equal(org.license_key, null);
    // ...but databases from earlier versions still have it there
    await t.db('organizations').where('id', t.organization.id).update({ license_key: KEY });
    const masked = 'GOLD-****-****-****-DDDD';

    const login = await t.request('POST', '/auth/login', { as: 'nobody', body: { username: 'cashier', password: TEST_PASSWORD } });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(login.body.data.organization.license_key, masked);
    assert.equal(login.body.data.organization.id, t.organization.id);

    for (const as of ['cashier', 'pharmacist']) {
      const me = await t.request('GET', '/auth/me', { as });
      assert.equal(me.body.data.organization.license_key, masked, `${as} /auth/me`);
    }
    for (const path of ['/organizations/current', `/organizations/${t.organization.id}`, '/settings/organization']) {
      const { status, body } = await t.request('GET', path, { as: 'pharmacist' });
      assert.equal(status, 200, `${path}: ${JSON.stringify(body)}`);
      assert.equal(body.data.license_key, masked, path);
      assert.equal(body.data.name, 'Test Pharmacy');
    }

    // An admin still gets it
    const adminMe = await t.request('GET', '/auth/me');
    assert.equal(adminMe.body.data.organization.license_key, KEY);
    await t.db('organizations').where('id', t.organization.id).update({ license_key: null });
  });

  it('deactivation retires the licence and puts the pharmacy on the free plan', async () => {
    await store();
    await t.db('licenses').where({ status: 'active' }).update({ status: 'suspended' });
    await store({ key: 'NEWK-AAAA-BBBB-CCCC-DDDD' });
    assert.equal(await t.count('licenses', { status: 'suspended' }), 0, 'a new activation retires a suspended licence too');

    const { body } = await t.request('POST', '/licenses/clear', {
      body: { free_features: { stockAdjustments: true, lowStockAlerts: true }, free_plan_code: 'BASIC' },
    });

    assert.equal(body.data.message, 'License deactivated successfully');
    assert.equal(await t.count('licenses', { status: 'active' }), 0);
    const features = await setting(FEATURE_CONFIG_KEY);
    assert.equal(features.lowStockAlerts, true);
    assert.equal(features.customers, false);
    assert.equal((await setting(PLAN_RECORD_KEY)).source, 'free');
    assert.equal((await t.request('GET', '/licenses/current')).body.data, null);
  });

  it('the free plan switches off features outside it and keeps the pharmacy\'s own switches', async () => {
    // No licence; the free plan applied before had stock adjustments only
    await t.db('licenses').update({ status: 'deactivated' });
    await t.db('system_settings').where({ setting_key: NOTICE_KEY }).delete();
    await t.db('system_settings').where({ setting_key: PLAN_RECORD_KEY }).delete();
    await t.db('system_settings')
      .where({ organization_id: t.organization.id, setting_key: FEATURE_CONFIG_KEY })
      .update({ setting_value: JSON.stringify({ stockAdjustments: false, customers: true, backupRestore: true }) });
    const freePlan = (features) =>
      t.request('POST', '/licenses/free-plan', {
        body: {
          features,
          limits: { users: 1, branches: 1, products: 500 },
          plan_code: 'BASIC',
          previous: { stockAdjustments: true },
        },
      });

    const { status, body } = await freePlan({ stockAdjustments: true, lowStockAlerts: true });

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.applied, true);
    assert.equal(body.data.changed, true);
    assert.deepEqual(body.data.switchedOff.sort(), ['backupRestore', 'customers']);
    const features = await setting(FEATURE_CONFIG_KEY);
    assert.equal(features.stockAdjustments, false, 'the pharmacy\'s own switch stays');
    assert.equal(features.lowStockAlerts, true, 'new in the free plan');
    assert.equal(features.customers, false);
    assert.equal(features.backupRestore, false);
    assert.deepEqual((await t.request('GET', '/licenses/notice')).body.data.features.sort(), ['backupRestore', 'customers']);

    // The next time it compares with what it applied (the record), not the body
    const again = await freePlan({ stockAdjustments: true, lowStockAlerts: true });
    assert.equal(again.body.data.changed, false);
  });

  it('the free plan never touches a licensed PC, and needs the whole plan', async () => {
    await store();
    const before = await setting(FEATURE_CONFIG_KEY);
    const licensed = await t.request('POST', '/licenses/free-plan', {
      body: { features: { stockAdjustments: true }, limits: { users: 1, branches: 1, products: 500 } },
    });
    assert.equal(licensed.body.data.applied, false);
    assert.deepEqual(await setting(FEATURE_CONFIG_KEY), before);

    const partial = await t.request('POST', '/licenses/free-plan', {
      body: { features: { stockAdjustments: true }, limits: { users: 1 } },
    });
    assert.equal(partial.status, 400);
  });

  it('no longer has the mock activation route', async () => {
    const { status } = await t.request('POST', '/licenses/activate', { body: { license_key: 'NOT-A-REAL-KEY' } });
    assert.equal(status, 404);
  });
});
