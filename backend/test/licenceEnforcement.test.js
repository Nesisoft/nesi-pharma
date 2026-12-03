/**
 * Licence enforcement (1.3.0): refusals by the licence server count as
 * strikes, dated by the server's clock; after two of them a day apart and
 * 14 days of grace the PC goes over to the free plan, in the evening or at
 * the next start, keeping backups; a valid answer puts everything back.
 * Offline expiry, the Settings > Features clamp and re-storing the same key.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';
import { freePlanToken } from './licenceSigning.js';

const KEY = 'GOLD-ENFO-RCE1-2345-6789';
const DAY = 24 * 60 * 60 * 1000;
const PLAN = { customers: true, barcodeScanning: true, cashReconciliation: true, backupRestore: true, auditLog: true, stockAdjustments: true };
const LIMITS = { maxUsers: 10, maxBranches: 3, maxProducts: -1 };
// The free plan as the licence server sends it (GET /plans)
const FREE = { code: 'BASIC', name: 'Basic', features: { stockAdjustments: true, expiryAlerts: true }, limits: { maxUsers: 1, maxBranches: 1, maxProducts: 50 } };

let t;
let service;
let isBackupLicensed;
// The fake licence server: what /verify answers, and the server's clock
const server = { verify: null, serverDate: null, calls: [] };
let localNow = new Date('2026-12-01T10:00:00Z');

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...(server.serverDate ? { date: server.serverDate.toUTCString() } : {}) },
  });
// A valid answer with the licence signed for this PC (issued at the test's clock)
const valid = (features = { ...PLAN, ...LIMITS }) => json(200, {
  success: true,
  data: {
    valid: true,
    license: { tier: 'PROFESSIONAL', tierCode: 'GOLD', features, expiresAt: '2027-12-31T00:00:00.000Z' },
    token: t.licenceToken({ licenseKey: KEY, tier: 'PROFESSIONAL', plan: 'GOLD', features, exp: '2027-12-31T00:00:00.000Z', aid: 'act-1', iat: localNow }),
  },
});
const refused = (code, error = 'License has been revoked') => json(403, { success: false, code, error });

async function fakeFetch(url, init = {}) {
  server.calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
  if (url.endsWith('/plans')) {
    return json(200, { success: true, data: { plans: [FREE], freePlanToken: freePlanToken({ code: FREE.code, limits: FREE.limits, features: FREE.features }) } });
  }
  return server.verify();
}

async function activeRow() {
  return t.db('licenses').where('status', 'active').first();
}
async function featureConfig() {
  const row = await t.db('system_settings').where({ setting_key: 'feature_config' }).first();
  return row ? JSON.parse(row.setting_value) : null;
}
async function setting(key) {
  const row = await t.db('system_settings').where({ setting_key: key }).first();
  return row ? JSON.parse(row.setting_value) : null;
}

// A check answered by the server at serverDate (the PC clock at localAt)
async function checkAt(serverDate, answer, localAt = serverDate) {
  server.serverDate = serverDate;
  server.verify = answer;
  localNow = localAt;
  return service.checkLicence({ force: true });
}

async function storeLicence(key = KEY) {
  const { status, body } = await t.request('POST', '/licenses/store', {
    body: t.storeBody({ licenseKey: key, tier: 'professional', plan: 'gold', features: { ...PLAN, ...LIMITS }, aid: 'act-1', exp: '2027-12-31T00:00:00.000Z', iat: localNow }),
  });
  assert.equal(status, 201, JSON.stringify(body));
}

before(async () => {
  t = await startTestServer({ plan: 'free' });
  service = await import('../src/services/licenceCheck.js');
  ({ isBackupLicensed } = await import('../src/services/backups.js'));
  service.configureLicenceCheck({ apiUrl: 'https://licence.test', fetchImpl: fakeFetch, isBusy: () => false, clock: () => localNow, routeWaitMs: 5000 });
});

after(async () => {
  service?.configureLicenceCheck({ apiUrl: '', clock: () => new Date() });
  await t?.close();
});

beforeEach(async () => {
  await t.db('licenses').delete();
  await t.db('system_settings').whereIn('setting_key', ['feature_config', 'plan_features_applied', 'licence_notice', 'free_plan']).delete();
  await t.db('database_info').whereIn('key', ['licence_server_time']).delete();
  server.calls = [];
  server.serverDate = null;
  await storeLicence();
  // The pharmacy switched customers off itself
  await t.request('POST', '/system-settings', { body: { setting_key: 'feature_config', setting_value: { ...PLAN, customers: false }, setting_type: 'json' } });
});

describe('Licence enforcement', () => {
  it('counts a refusal as a strike and warns, with the date the downgrade would come', async () => {
    const first = new Date('2026-12-01T09:00:00Z');
    const result = await checkAt(first, () => refused('LICENSE_REVOKED'));

    assert.equal(result.outcome, 'revoked');
    const row = await activeRow();
    assert.equal(row.rejection_count, 1);
    assert.equal(row.rejected_since, first.toISOString());
    assert.equal(row.enforced_at, null);
    // Nothing switched off yet
    assert.deepEqual(await featureConfig(), { ...PLAN, customers: false });

    const { body } = await t.request('GET', '/licenses/current');
    assert.deepEqual(body.data.enforcement, {
      state: 'warning',
      kind: 'revoked',
      since: first.toISOString(),
      downgradeOn: new Date(first.getTime() + 14 * DAY).toISOString(),
    });
    // The check sends this PC's device id and its activation
    const verify = server.calls.find((call) => call.url.endsWith('/verify'));
    assert.match(verify.body.deviceId, /^[0-9a-f-]{36}$/);
    assert.equal(verify.body.activationId, 'act-1');
  });

  it('downgrades after two strikes a day apart and 14 days of grace, in the evening, keeping backups and the open till usable', async () => {
    const first = new Date('2026-12-01T09:00:00Z');
    await checkAt(first, () => refused('LICENSE_SUSPENDED', 'License has been suspended'));
    await checkAt(new Date(first.getTime() + 2 * DAY), () => refused('LICENSE_SUSPENDED', 'License has been suspended'));
    // 14 days on (server time): due, but not in the middle of the day
    const due = new Date(first.getTime() + 15 * DAY);
    await checkAt(due, () => refused('LICENSE_SUSPENDED', 'License has been suspended'), new Date(2026, 11, 16, 11, 0));
    assert.equal((await service.enforceIfDue()).outcome, 'waiting');
    assert.equal((await activeRow()).enforced_at, null);

    // After 22:00 the hourly look applies it
    localNow = new Date(2026, 11, 16, 22, 15);
    const result = await service.enforceIfDue();

    assert.equal(result.outcome, 'downgraded');
    const row = await activeRow();
    assert.equal(row.status, 'active', 'checks go on');
    assert.ok(row.enforced_at);
    assert.equal(row.enforcement_reason, 'suspended');
    const features = await featureConfig();
    // The free plan (from the licence server) plus backups
    assert.equal(features.stockAdjustments, true);
    assert.equal(features.expiryAlerts, true);
    assert.equal(features.backupRestore, true);
    for (const key of ['customers', 'barcodeScanning', 'cashReconciliation', 'auditLog']) assert.equal(features[key], false, key);
    assert.equal(await isBackupLicensed(), true);
    const notice = await setting('licence_notice');
    assert.equal(notice.source, 'enforced');
    assert.equal(notice.reason, 'suspended');
    assert.deepEqual(notice.features.sort(), ['auditLog', 'barcodeScanning', 'cashReconciliation']);

    // Settings > Features can't switch them back on
    await t.request('POST', '/system-settings', { body: { setting_key: 'feature_config', setting_value: { ...features, auditLog: true, backupRestore: true }, setting_type: 'json' } });
    assert.equal((await featureConfig()).auditLog, false);
    assert.equal((await featureConfig()).backupRestore, true);
    const { body } = await t.request('GET', '/licenses/current');
    assert.equal(body.data.enforcement.state, 'downgraded');
    assert.equal(body.data.entitlement.source, 'enforced');
  });

  it('downgrades at the first look after a start, whatever the hour', async () => {
    const first = new Date('2026-12-01T09:00:00Z');
    await checkAt(first, () => refused('LICENSE_EXPIRED', 'License has expired'));
    await checkAt(new Date(first.getTime() + 15 * DAY), () => refused('LICENSE_EXPIRED', 'License has expired'), new Date(2026, 11, 16, 9, 0));

    assert.equal((await service.enforceIfDue({ atStart: true })).outcome, 'downgraded');
    assert.equal((await activeRow()).enforcement_reason, 'expired');
  });

  it('puts everything back on the first valid answer, with features new in the plan', async () => {
    const first = new Date('2026-12-01T09:00:00Z');
    await checkAt(first, () => refused('LICENSE_REVOKED'));
    await checkAt(new Date(first.getTime() + 15 * DAY), () => refused('LICENSE_REVOKED'), new Date(2026, 11, 16, 23, 0));
    await service.enforceIfDue();
    assert.ok((await activeRow()).enforced_at);

    // Renewed, and the plan now has prescriptions too
    const result = await checkAt(new Date(first.getTime() + 16 * DAY), () => valid({ ...PLAN, prescriptions: true, ...LIMITS }));

    assert.equal(result.outcome, 'valid');
    assert.equal(result.changed, true);
    const row = await activeRow();
    assert.equal(row.enforced_at, null);
    assert.equal(row.rejection_count, 0);
    const features = await featureConfig();
    // The pharmacy's own off-switch is kept; the new feature is on
    assert.deepEqual(
      Object.fromEntries(['customers', 'barcodeScanning', 'cashReconciliation', 'auditLog', 'backupRestore', 'prescriptions'].map((key) => [key, features[key]])),
      { customers: false, barcodeScanning: true, cashReconciliation: true, auditLog: true, backupRestore: true, prescriptions: true }
    );
    const notice = await setting('licence_notice');
    assert.equal(notice.source, 'restored');
    // Admins are told what is on again (the plan's new feature too)
    assert.deepEqual(notice.features.sort(), ['auditLog', 'barcodeScanning', 'cashReconciliation', 'prescriptions']);
  });

  it('dates strikes by the server: a PC clock moved forward does not bring the downgrade closer', async () => {
    const first = new Date('2026-12-01T09:00:00Z');
    // Two refusals an hour apart by the server, the PC clock a month ahead
    await checkAt(first, () => refused('LICENSE_REVOKED'), new Date('2027-01-05T23:00:00Z'));
    await checkAt(new Date(first.getTime() + 60 * 60 * 1000), () => refused('LICENSE_REVOKED'), new Date('2027-01-05T23:30:00Z'));

    assert.equal((await service.enforceIfDue({ atStart: true })).outcome, 'none');
    assert.equal((await activeRow()).enforced_at, null);
  });

  it('only warns for an unknown key, a pending pharmacy or a freed activation', async () => {
    const at = new Date('2026-12-01T09:00:00Z');
    for (const answer of [
      () => json(404, { success: false, code: 'LICENSE_NOT_FOUND', error: 'License key not found' }),
      () => refused('PHARMACY_PENDING', 'Pharmacy account is not active'),
      () => refused('ACTIVATION_INACTIVE', "This PC's activation is no longer active"),
      () => json(403, { success: false, error: 'Pharmacy account is not active' }),
    ]) {
      await checkAt(at, answer);
    }
    const row = await activeRow();
    assert.equal(row.rejection_count, 0);
    assert.equal(row.check_status, 'pharmacy_inactive');
    assert.equal((await service.enforceIfDue({ atStart: true })).outcome, 'none');
  });

  it('expires a licence offline only 30 days after its expiry and the update, after a week of no answers', async () => {
    await t.db('licenses').update({ expires_at: '2026-10-01T00:00:00.000Z', last_verified_at: '2026-09-15T00:00:00.000Z' });
    await t.db('database_info').where('key', 'licence_enforcement_since').update({ value: '2026-11-25T00:00:00.000Z' });
    const noAnswer = () => Promise.reject(new TypeError('fetch failed'));

    // Unreachable three times over eight days
    await checkAt(null, noAnswer, new Date('2026-12-10T10:00:00Z'));
    await checkAt(null, noAnswer, new Date('2026-12-14T10:00:00Z'));
    await checkAt(null, noAnswer, new Date('2026-12-18T10:00:00Z'));
    let { body } = await t.request('GET', '/licenses/current');
    assert.equal(body.data.enforcement.kind, 'expired_offline');
    // 30 days from the update (later than the expiry)
    assert.equal(body.data.enforcement.downgradeOn, '2026-12-25T00:00:00.000Z');
    localNow = new Date('2026-12-20T23:00:00Z');
    assert.equal((await service.enforceIfDue({ atStart: true })).outcome, 'none');

    localNow = new Date('2026-12-26T23:00:00Z');
    assert.equal((await service.enforceIfDue({ atStart: true })).outcome, 'downgraded');
    ({ body } = await t.request('GET', '/licenses/current'));
    assert.equal(body.data.enforcement.state, 'downgraded');
    assert.equal(body.data.enforcement.kind, 'expired_offline');
  });

  it('never expires a licence offline while the server answers', async () => {
    await t.db('licenses').update({ expires_at: '2026-10-01T00:00:00.000Z' });
    await t.db('database_info').where('key', 'licence_enforcement_since').update({ value: '2026-01-01T00:00:00.000Z' });
    // The server answers (an error page counts as no answer, a 404 as one)
    await checkAt(new Date('2026-12-10T10:00:00Z'), () => json(404, { success: false, code: 'LICENSE_NOT_FOUND', error: 'License key not found' }));

    localNow = new Date('2027-03-01T23:00:00Z');
    assert.equal((await service.enforceIfDue({ atStart: true })).outcome, 'none');
  });

  it('keeps the strikes and a downgrade when the same key is stored again, then checks', async () => {
    const first = new Date('2026-12-01T09:00:00Z');
    await checkAt(first, () => refused('LICENSE_REVOKED'));
    await checkAt(new Date(first.getTime() + 15 * DAY), () => refused('LICENSE_REVOKED'), new Date(2026, 11, 16, 23, 0));
    await service.enforceIfDue();
    const downgraded = await featureConfig();
    server.calls = [];
    server.verify = () => refused('LICENSE_REVOKED');

    await storeLicence();

    const row = await activeRow();
    assert.ok(row.enforced_at, 'still downgraded');
    assert.ok(row.rejection_count >= 2, 'the strikes are kept');
    assert.deepEqual(await featureConfig(), downgraded, 'the plan sent with the key is not applied');
    // A check started at once, which adds a third strike (it runs beside the
    // request: wait for it to be saved)
    for (let i = 0; i < 100 && (await activeRow()).rejection_count !== 3; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(server.calls.some((call) => call.url.endsWith('/verify')));
    assert.equal((await activeRow()).rejection_count, 3);

    // Another key starts afresh
    await storeLicence('GOLD-OTHE-RKEY-0000-1111');
    assert.equal((await activeRow()).enforced_at, null);
  });

  it('keeps the licence\'s own settings out of Settings', async () => {
    for (const key of ['plan_features_applied', 'licence_notice', 'free_plan']) {
      const saved = await t.request('POST', '/system-settings', { body: { setting_key: key, setting_value: {}, setting_type: 'json' } });
      assert.equal(saved.status, 403, key);
      assert.equal((await t.request('DELETE', `/system-settings/${key}`)).status, 403, key);
    }
    // A feature outside the licence's plan stays off
    await t.request('POST', '/system-settings', { body: { setting_key: 'feature_config', setting_value: { ...PLAN, prescriptions: true }, setting_type: 'json' } });
    assert.equal((await featureConfig()).prescriptions, false);
    assert.equal((await featureConfig()).customers, true);
  });

  it('refreshes the free plan from the licence server at most once a day', async () => {
    await checkAt(new Date('2026-12-01T09:00:00Z'), () => valid());
    const free = await setting('free_plan');
    assert.equal(free.code, 'BASIC');
    assert.deepEqual(free.limits, { users: 1, branches: 1, products: 50 });
    server.calls = [];
    await checkAt(new Date('2026-12-01T15:00:00Z'), () => valid(), new Date(localNow.getTime() + 60 * 60 * 1000));
    assert.equal(server.calls.filter((call) => call.url.endsWith('/plans')).length, 0);
  });
});
