/**
 * The cloud server (src/cloud.js, roadmap section 8: a database per pharmacy,
 * owner's decision 2026-12-07): two pharmacies, each in its own PostgreSQL
 * database, listed in the directory (src/db/directory/). Each request names
 * its pharmacy with the X-Pharmacy-Code header and runs on that pharmacy's
 * database only (middleware/pharmacyContext.js, db/requestDatabase.js).
 *
 * The server runs on PostgreSQL only (npm run test:postgres): the directory is
 * this test file's own database, and each pharmacy gets one more from
 * createPostgresTestDatabase(). The rules for codes and the settings run on
 * both.
 */
// The harness first: NODE_ENV=test, this file's own PostgreSQL database
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import { testsRunOnPostgres, postgresOnly, createPostgresTestDatabase } from './postgresTestDatabase.js';
import { normalizePharmacyCode, pharmacyCodeProblem, suggestPharmacyCode, PHARMACY_CODE_PATTERN } from '../src/constants/pharmacyCodes.js';
import { cloudConfig, DATABASE_NAME } from '../src/config/databaseConfig.js';
import { licenceToken, FULL_PLAN, TEST_KID, TEST_PUBLIC_KEY } from './licenceSigning.js';

// The cloud's settings before the backend loads (in before(), below):
// src/config/database.js decides at load whether it is the cloud server
const DATA_DIR = testsRunOnPostgres() ? fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-cloud-')) : null;
if (DATA_DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  // The session secret's folder (services/sessionSecret.js): the cloud has no
  // database file to keep it beside
  process.env.DATA_DIR = DATA_DIR;
}

const PASSWORDS = { alpha: 'Alpha-password-1', bravo: 'Bravo-password-2' };
const DAY = 24 * 60 * 60 * 1000;

describe('Pharmacy codes', () => {
  it('takes 3 to 30 lowercase letters, digits and single hyphens, starting with a letter', () => {
    for (const code of ['abc', 'agnes-pharmacy', 'a-b', 'a1-2b', 'kumasi-central-2', 'a'.repeat(30)]) {
      assert.equal(pharmacyCodeProblem(code), null, code);
      assert.match(code, PHARMACY_CODE_PATTERN);
    }
    for (const code of ['ab', 'a'.repeat(31), 'a--b', 'agnes-', '-agnes', '1abc', 'agnes pharmacy', 'agnes_pharmacy', 'Agnes']) {
      assert.notEqual(pharmacyCodeProblem(code), null, code);
    }
    assert.equal(pharmacyCodeProblem(''), 'Enter the pharmacy code');
  });

  it("suggests one from a pharmacy's name (the admin platform's invites)", () => {
    assert.equal(suggestPharmacyCode('Agnes Pharmacy'), 'agnes-pharmacy');
    assert.equal(suggestPharmacyCode('  St. Joseph\'s Chemist & Sons Ltd.  '), 'st-joseph-s-chemist-sons-ltd');
    assert.equal(suggestPharmacyCode('Pharmacie Médicale'), 'pharmacie-medicale');
    assert.equal(suggestPharmacyCode('24/7 Health Pharmacy'), 'health-pharmacy', 'starts with a letter');
    const long = suggestPharmacyCode('The Greater Accra Regional Community Pharmacy');
    assert.equal(long, 'the-greater-accra-regional');
    assert.equal(pharmacyCodeProblem(long), null);
    assert.equal(suggestPharmacyCode('Abcdefghijklmnopqrstuvwxyzabcdefgh'), 'abcdefghijklmnopqrstuvwxyzabcd');
    for (const name of ['', 'AB', '123', '!!!', null, undefined]) assert.equal(suggestPharmacyCode(name), null, String(name));
  });

  it('reads a code as typed: any case, spaces around', () => {
    assert.equal(normalizePharmacyCode('  Agnes-Pharmacy '), 'agnes-pharmacy');
    assert.equal(normalizePharmacyCode(undefined), '');
    assert.equal(normalizePharmacyCode(42), '');
  });
});

describe('The cloud settings', () => {
  const directoryUrl = 'postgres://pms:secret@db.example:5432/pms_directory';

  it('make the cloud server only with DB_CLIENT=postgres and a directory', () => {
    assert.equal(cloudConfig({}), null);
    assert.equal(cloudConfig({ PHARMACY_DIRECTORY_URL: directoryUrl }), null);
    assert.equal(cloudConfig({ DB_CLIENT: 'sqlite', PHARMACY_DIRECTORY_URL: directoryUrl }), null);
    assert.equal(cloudConfig({ DB_CLIENT: 'postgres', DATABASE_URL: directoryUrl }), null);
    const cloud = cloudConfig({ DB_CLIENT: 'postgres', PHARMACY_DIRECTORY_URL: directoryUrl });
    assert.equal(cloud.directory.connection.connectionString, directoryUrl);
    assert.equal(cloud.directory.migrations.tableName, 'directory_migrations');
  });

  it("open each pharmacy's database on the directory's server, by a name the directory may hold", () => {
    const cloud = cloudConfig({ DB_CLIENT: 'postgres', PHARMACY_DIRECTORY_URL: directoryUrl, PHARMACY_POOL_SIZE: '3' });
    const pharmacy = cloud.pharmacy('pharmacy_abc');
    assert.equal(pharmacy.connection.connectionString, 'postgres://pms:secret@db.example:5432/pharmacy_abc');
    assert.equal(pharmacy.pool.max, 3);
    assert.match(pharmacy.migrations.directory, /src[\\/]db[\\/]migrations$/);
    assert.equal(cloudConfig({ DB_CLIENT: 'postgres', PHARMACY_DIRECTORY_URL: directoryUrl, PHARMACY_POOL_SIZE: '500' }).pharmacy('p_1').pool.max, 5);
    // A new pharmacy's database: from its code, which has no underscores
    assert.equal(cloud.databaseNameFor('agnes-pharmacy'), 'pharmacy_agnes_pharmacy');
    assert.equal(cloud.databaseNameFor('a'.repeat(30)), `pharmacy_${'a'.repeat(30)}`);
    for (const name of ['', 'Pharmacy', '1pharmacy', 'pharmacy-abc', 'p;drop', 'a'.repeat(64)]) {
      assert.equal(DATABASE_NAME.test(name), false, name);
      assert.throws(() => cloud.pharmacy(name), /Not a pharmacy database's name/);
    }
  });

  it('open only pms_test_ databases in a test run', () => {
    assert.throws(() => cloudConfig({ NODE_ENV: 'test', DB_CLIENT: 'postgres', TEST_PHARMACY_DIRECTORY_URL: directoryUrl }), /pms_test_/);
    assert.equal(cloudConfig({ NODE_ENV: 'test', DB_CLIENT: 'postgres', PHARMACY_DIRECTORY_URL: directoryUrl }), null);
    const cloud = cloudConfig({ NODE_ENV: 'test', DB_CLIENT: 'postgres', TEST_PHARMACY_DIRECTORY_URL: 'postgres://u:p@h/pms_test_1' });
    assert.ok(cloud.pharmacy('pms_test_1_2'));
    assert.throws(() => cloud.pharmacy('pharmacy_abc'), /pms_test_/);
    // Beside the test's directory database, so the test run drops it
    assert.equal(cloud.databaseNameFor('agnes-pharmacy'), 'pms_test_1_agnes_pharmacy');
  });
});

describe('The cloud server', { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let backend;
  let directory;
  let pharmacies;
  let server;
  let baseUrl;
  const rows = {};
  const tokens = {};

  // A pharmacy's own database, migrated, with an organization, a branch, an
  // admin (username admin, its own password) and one product of its own
  async function makePharmacy(code) {
    const url = await createPostgresTestDatabase();
    const databaseName = new URL(url).pathname.slice(1);
    const { generateId, now } = backend.helpers;
    const conn = pharmacies.databaseFor({ database_name: databaseName });
    await conn.migrate.latest();
    const organizationId = generateId();
    const branchId = generateId();
    await conn('organizations').insert({ id: organizationId, name: `${code} pharmacy`, created_at: now(), updated_at: now() });
    await conn('branches').insert({ id: branchId, organization_id: organizationId, name: 'Main', is_main: 1, created_at: now() });
    await conn('users').insert({
      id: generateId(),
      organization_id: organizationId,
      branch_id: branchId,
      username: 'admin',
      password_hash: await bcrypt.hash(PASSWORDS[code], 4),
      full_name: `${code} admin`,
      role: 'admin',
      created_at: now(),
      updated_at: now(),
    });
    await conn('products').insert({
      id: generateId(),
      organization_id: organizationId,
      name: `${code[0].toUpperCase()}${code.slice(1)} only`,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    return directory.addPharmacy({ code, name: `${code} pharmacy`, organizationId, databaseName });
  }

  function databaseOf(code) {
    return pharmacies.databaseFor(rows[code]);
  }

  async function call(method, route, { code, token, body } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (code !== undefined) headers['x-pharmacy-code'] = code;
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(baseUrl + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  async function signIn(code, password = PASSWORDS[code]) {
    return call('POST', '/auth/login', { code, body: { username: 'admin', password } });
  }

  async function productNames(code, token = tokens[code]) {
    const answer = await call('GET', '/products', { code, token });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.data.map((product) => product.name).sort();
  }

  before(async () => {
    backend = {
      database: await import('../src/config/database.js'),
      helpers: await import('../src/utils/helpers.js'),
      cloud: await import('../src/cloud.js'),
      licenceCheck: await import('../src/services/licenceCheck.js'),
      capture: await import('../src/sync/changeCapture.js'),
    };
    // Licences signed by this test run's key, as the licence server signs them
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    await directory.migrateDirectory();
    rows.alpha = await makePharmacy('alpha');
    rows.bravo = await makePharmacy('bravo');

    server = await new Promise((resolve) => {
      const listening = backend.cloud.createCloudApp().listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

    for (const code of ['alpha', 'bravo']) {
      const answer = await signIn(code);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      tokens[code] = answer.body.data.token;
    }
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (backend) await backend.database.closeConnections();
    if (DATA_DIR) fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  it('is the cloud server: no one database of its own', async () => {
    assert.equal(backend.database.isCloudServer, true);
    assert.equal(backend.database.getDatabaseFile(), null);
    await assert.rejects(backend.database.initializeDatabase(), /no one database/);
    assert.throws(() => backend.database.default('products'), /No pharmacy chosen/);
    assert.throws(() => backend.database.default.transaction, /No pharmacy chosen/);
  });

  it("signs each pharmacy's users in with its own code, in its own database", async () => {
    // The same username, each pharmacy's own password
    assert.equal((await signIn('alpha', PASSWORDS.bravo)).status, 401);
    assert.equal((await signIn('bravo', PASSWORDS.alpha)).status, 401);
    const answer = await signIn('bravo');
    assert.equal(answer.status, 200);
    assert.equal(answer.body.data.organization.id, rows.bravo.organization_id);

    // The session is in the pharmacy's database only
    const { token } = answer.body.data;
    assert.ok(await databaseOf('bravo')('sessions').where('token', token).first());
    assert.equal(await databaseOf('alpha')('sessions').where('token', token).first(), undefined);
    const signIns = await databaseOf('alpha')('audit_logs').where('action', 'login').pluck('organization_id');
    assert.ok(signIns.length > 0);
    assert.deepEqual([...new Set(signIns)], [rows.alpha.organization_id]);
  });

  it("shows each pharmacy its own records and writes into its own database", async () => {
    assert.deepEqual(await productNames('alpha'), ['Alpha only']);
    assert.deepEqual(await productNames('bravo'), ['Bravo only']);

    const created = await call('POST', '/products', { code: 'alpha', token: tokens.alpha, body: { name: 'Made in alpha' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(await productNames('alpha'), ['Alpha only', 'Made in alpha']);
    assert.deepEqual(await productNames('bravo'), ['Bravo only']);
    assert.ok(await databaseOf('alpha')('products').where('name', 'Made in alpha').first());
    assert.equal(await databaseOf('bravo')('products').where('name', 'Made in alpha').first(), undefined);
  });

  it("records every change made on the cloud, in that pharmacy's database (cloud phase 3)", async () => {
    const alpha = databaseOf('alpha');
    assert.deepEqual(await backend.capture.captureState(alpha), { capture: true, applying: false });
    const made = await alpha('products').where('name', 'Made in alpha').first();
    const change = await alpha('sync_outbox').where({ table_name: 'products', row_key: JSON.stringify([made.id]) }).first();
    assert.equal(change?.op, 'upsert');
    assert.equal(change.origin, null);
    // The pharmacy's data from before its database was prepared isn't a change
    const before = await alpha('products').where('name', 'Alpha only').first();
    assert.equal(await alpha('sync_outbox').where({ table_name: 'products', row_key: JSON.stringify([before.id]) }).first(), undefined);
    assert.equal(await databaseOf('bravo')('sync_outbox').where('row_key', JSON.stringify([made.id])).first(), undefined);
  });

  it("prunes each pharmacy's record of changes in its own database, on a schedule (services/outboxPruning.js)", async () => {
    const { startOutboxPruning } = await import('../src/services/outboxPruning.js');
    const count = async (query) => Number((await query.count('* as n').first()).n);
    const alpha = databaseOf('alpha');
    const made = await alpha('products').where('name', 'Made in alpha').first();
    const ofProduct = { table_name: 'products', row_key: JSON.stringify([made.id]) };
    // Two more changes on the cloud's pages: the product keeps its latest entry only
    await alpha('products').where('id', made.id).update({ name: 'Made in alpha again' });
    await alpha('products').where('id', made.id).update({ name: 'Made in alpha' });
    assert.equal(await count(alpha('sync_outbox').where(ofProduct)), 3);
    // The sign-ins' audit entries: a branch's records, never fetched
    assert.ok((await count(alpha('sync_outbox').where('table_name', 'audit_logs'))) > 0);
    assert.ok((await count(databaseOf('bravo')('sync_outbox').where('table_name', 'audit_logs'))) > 0);

    const runs = [];
    const log = { info: (fields) => runs.push(fields), error: (fields) => runs.push({ error: fields }) };
    const stop = startOutboxPruning({ firstAfterMs: 0, everyMs: 20, log });
    try {
      // Other tests' transactions on the server can hold a change back for a moment
      const until = Date.now() + 15000;
      for (;;) {
        const left = [
          await count(alpha('sync_outbox').where(ofProduct)),
          await count(alpha('sync_outbox').where('table_name', 'audit_logs')),
          await count(databaseOf('bravo')('sync_outbox').where('table_name', 'audit_logs')),
        ];
        if (left.join() === '1,0,0') break;
        if (Date.now() > until) assert.fail(`still there: ${left.join()}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      await stop();
    }
    assert.deepEqual(runs.filter((run) => run.error), []);
    assert.equal(runs[0].pharmacies, 2);
    assert.equal(runs[0].failed, 0);
    const runsWhenStopped = runs.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(runs.length, runsWhenStopped, 'stopped');
    assert.equal((await alpha('products').where('id', made.id).first()).name, 'Made in alpha', 'only the record of changes');
  });

  it("doesn't know another pharmacy's session", async () => {
    const answer = await call('GET', '/products', { code: 'bravo', token: tokens.alpha });
    assert.equal(answer.status, 401);
    assert.equal(JSON.stringify(answer.body).includes('Alpha only'), false);
    assert.equal((await call('GET', '/auth/me', { code: 'alpha', token: tokens.bravo })).status, 401);
  });

  it('needs a code the directory lists, for an active pharmacy', async () => {
    let answer = await call('GET', '/products', { token: tokens.alpha });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.error.code, 'PHARMACY_REQUIRED');
    answer = await call('GET', '/products', { code: '   ', token: tokens.alpha });
    assert.equal(answer.body.error.code, 'PHARMACY_REQUIRED');
    for (const code of ['charlie', 'al', 'alpha;drop', 'a--b']) {
      answer = await call('GET', '/products', { code, token: tokens.alpha });
      assert.equal(answer.status, 404, code);
      assert.equal(answer.body.error.code, 'PHARMACY_NOT_FOUND');
    }
    // As typed at the sign-in
    assert.deepEqual(await productNames('  ALPHA ', tokens.alpha), ['Alpha only', 'Made in alpha']);

    await directory.setPharmacyStatus('bravo', 'suspended');
    answer = await call('GET', '/products', { code: 'bravo', token: tokens.bravo });
    assert.equal(answer.status, 403);
    assert.equal(answer.body.error.code, 'PHARMACY_SUSPENDED');
    assert.equal((await signIn('bravo')).status, 403);
    // The other pharmacy goes on
    assert.deepEqual(await productNames('alpha'), ['Alpha only', 'Made in alpha']);
    await directory.setPharmacyStatus('bravo', 'active');
    assert.deepEqual(await productNames('bravo'), ['Bravo only']);
  });

  it('answers its health without a code, and has no desktop-only routes', async () => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    // ip: the caller's address as the cloud sees it (TRUST_PROXY, middleware/requestLimits.js)
    const body = await health.json();
    assert.deepEqual(Object.keys(body).filter((key) => key !== 'timestamp'), ['success', 'cloud', 'message', 'ip']);
    assert.match(body.ip, /127\.0\.0\.1$/);
    for (const route of ['/backups', '/network/status']) {
      const answer = await call('GET', route, { code: 'alpha', token: tokens.alpha });
      assert.equal(answer.status, 404, route);
      assert.equal(answer.body.error.code, 'NOT_FOUND');
    }
  });

  it('tells the app it is on the cloud, and has no first-run wizard', async () => {
    for (const code of [undefined, 'alpha']) {
      const status = await call('GET', '/setup/status', { code });
      assert.equal(status.status, 200);
      assert.deepEqual(status.body.data, { status: 'READY', initialized: true, cloud: true });
      for (const [method, route] of [['POST', '/setup/initialize'], ['GET', '/setup/requirements'], ['POST', '/setup/restore']]) {
        const refused = await call(method, route, { code, body: method === 'POST' ? { organization: { name: 'Another' } } : undefined });
        assert.equal(refused.status, 404, route);
        assert.equal(refused.body.error.code, 'NOT_ON_CLOUD');
        assert.match(refused.body.error.message, /desktop app only/);
      }
    }
    assert.deepEqual(await databaseOf('alpha')('organizations').pluck('name'), ['alpha pharmacy']);
  });

  // Alpha's main PC's licence (its key, a plan with limits), as a backup brings it
  const ALPHA_KEY = 'ALPH-AMAI-NPCK-EY00-0001';
  const PROFESSIONAL = { ...FULL_PLAN, maxUsers: 10, maxBranches: 3, maxProducts: -1 };

  async function giveAlphaLicence(signing = {}) {
    const { generateId, now } = backend.helpers;
    const conn = databaseOf('alpha');
    await conn('licenses').delete();
    await conn('licenses').insert({
      id: generateId(),
      organization_id: rows.alpha.organization_id,
      license_key: ALPHA_KEY,
      tier: 'professional',
      plan_code: 'professional',
      status: 'active',
      activated_at: now(),
      features: JSON.stringify(PROFESSIONAL),
      limits: '{}',
      licence_token: licenceToken({ licenseKey: ALPHA_KEY, deviceId: 'alpha-main-pc', plan: 'professional', tier: 'PROFESSIONAL', features: PROFESSIONAL, ...signing }),
      created_at: now(),
      updated_at: now(),
    });
    // The plan's features, as the main PC switched them on at activation
    const switches = Object.fromEntries(Object.entries(PROFESSIONAL).filter(([key]) => !key.startsWith('max')));
    await backend.licenceCheck.writeSetting(conn, rows.alpha.organization_id, backend.licenceCheck.FEATURE_CONFIG_KEY, switches);
  }

  const licenceOf = async (code) => (await call('GET', '/licenses/current', { code, token: tokens[code] })).body.data;
  const featuresOf = async (code) => (await call('GET', '/licenses/features', { code, token: tokens[code] })).body.data.features;

  it("gives each pharmacy its main PC's plan, whichever PC the licence was signed for", async () => {
    await giveAlphaLicence();

    const { entitlement } = await licenceOf('alpha');
    assert.equal(entitlement.source, 'licence');
    assert.equal(entitlement.planCode, 'professional');
    assert.equal(entitlement.trust.state, 'signed');
    assert.ok(Date.parse(entitlement.trust.until) > Date.now() + 59 * DAY);
    assert.equal((await featuresOf('alpha')).advancedReporting, true);
    const limits = (await call('GET', '/licenses/limits', { code: 'alpha', token: tokens.alpha })).body.data;
    assert.equal(limits.users.limit, 10);
    assert.equal(limits.branches.limit, 3);
    assert.equal(limits.products.limit, -1);

    // Bravo's backup had no licence: the free plan
    assert.equal(await licenceOf('bravo'), null);
    const bravoLimits = (await call('GET', '/licenses/limits', { code: 'bravo', token: tokens.bravo })).body.data;
    assert.equal(bravoLimits.planCode, 'basic');
    assert.notEqual(bravoLimits.users.limit, 10);

    // The cloud has no PC of its own: no device id was made for it
    assert.equal(fs.existsSync(path.join(DATA_DIR, 'device-id.json')), false);
  });

  it("doesn't count a licence whose lease ended, or one signed for another key", async () => {
    await giveAlphaLicence({ iat: new Date(Date.now() - 61 * DAY) });
    let { entitlement } = await licenceOf('alpha');
    assert.equal(entitlement.source, 'unconfirmed');
    assert.equal(entitlement.trust.state, 'lease_ended');
    assert.equal((await featuresOf('alpha')).advancedReporting, false);

    await giveAlphaLicence({ licenseKey: 'OTHE-RPHA-RMAC-YKEY-0002' });
    ({ entitlement } = await licenceOf('alpha'));
    assert.equal(entitlement.source, 'unconfirmed');
    assert.equal(entitlement.trust.state, 'invalid');
    assert.equal((await featuresOf('alpha')).advancedReporting, false);
  });

  it('leaves activating, deactivating and checking the licence to the main PC', async () => {
    await giveAlphaLicence();
    for (const [method, route, body] of [
      ['POST', '/licenses/store', { license_key: ALPHA_KEY, licence_token: 'v1.x.y' }],
      ['POST', '/licenses/clear', {}],
      ['GET', '/licenses/device'],
    ]) {
      const refused = await call(method, route, { code: 'alpha', token: tokens.alpha, body });
      assert.equal(refused.status, 403, route);
      assert.equal(refused.body.error.code, 'MAIN_PC_ONLY');
      assert.match(refused.body.error.message, /main PC \(the desktop app\), not on the cloud/);
    }

    // A check is answered at once: done, by the main PC
    const checked = await call('POST', '/licenses/check', { code: 'alpha', token: tokens.alpha, body: { force: true } });
    assert.equal(checked.status, 200);
    assert.equal(checked.body.data.checking, false);
    assert.equal(checked.body.data.result.outcome, 'cloud');
    assert.equal(checked.body.data.result.changed, false);
    assert.equal(checked.body.data.licence.planCode, 'professional');
    const state = await call('GET', '/licenses/check', { code: 'bravo', token: tokens.bravo });
    assert.equal(state.body.data.result.outcome, 'cloud');
    assert.equal(state.body.data.licence, null);

    const row = await databaseOf('alpha')('licenses').first();
    assert.equal(row.status, 'active');
    assert.equal(row.last_checked_at, null);
    assert.equal((await licenceOf('alpha')).entitlement.source, 'licence');
  });

  it('serves the web build at /, beside the API', async () => {
    async function listen(app) {
      const listening = await new Promise((resolve) => {
        const started = app.listen(0, '127.0.0.1', () => resolve(started));
      });
      return { url: `http://127.0.0.1:${listening.address().port}`, close: () => new Promise((resolve) => listening.close(resolve)) };
    }
    const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-web-'));
    fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>Adurofie cloud test page</title>');
    fs.mkdirSync(path.join(webDir, 'assets'));
    fs.writeFileSync(path.join(webDir, 'assets', 'index-abc123.js'), 'console.log("app")');

    const web = await listen(backend.cloud.createCloudApp({ webDir }));
    const bare = await listen(backend.cloud.createCloudApp({ webDir: path.join(webDir, 'not-built') }));
    try {
      const page = await fetch(`${web.url}/`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
      assert.equal(page.headers.get('cache-control'), 'no-cache');
      assert.match(await page.text(), /Adurofie cloud test page/);
      const script = await fetch(`${web.url}/assets/index-abc123.js`);
      assert.equal(script.status, 200);
      assert.equal(await script.text(), 'console.log("app")');
      // The API as before
      assert.equal((await (await fetch(`${web.url}/api/v1/health`)).json()).cloud, true);
      const noCode = await fetch(`${web.url}/api/v1/products`);
      assert.equal(noCode.status, 400);
      assert.equal((await noCode.json()).error.code, 'PHARMACY_REQUIRED');

      // Without a web build: the API only
      const nothing = await fetch(`${bare.url}/`);
      assert.equal(nothing.status, 404);
      assert.equal((await nothing.json()).error.code, 'NOT_FOUND');
    } finally {
      await web.close();
      await bare.close();
      fs.rmSync(webDir, { recursive: true, force: true });
    }
    assert.equal(backend.cloud.webAppFolder({ CLOUD_WEB_DIR: webDir }), path.resolve(webDir));
    assert.equal(backend.cloud.webAppFolder({}), path.resolve(import.meta.dirname, '..', '..', 'dist-cloud'));
  });

  it("keeps requests side by side in their own pharmacy's database", async () => {
    const answers = await Promise.all(
      Array.from({ length: 30 }, (_, i) => (i % 2 ? 'bravo' : 'alpha')).map(async (code) => ({ code, names: await productNames(code) }))
    );
    for (const { code, names } of answers) {
      assert.deepEqual(names, code === 'alpha' ? ['Alpha only', 'Made in alpha'] : ['Bravo only']);
    }
  });

  it('closes the databases nothing used for a while, and opens them again when asked', async () => {
    const later = Date.now() + 11 * 60 * 1000;
    // In use: kept open however long
    const borrowed = pharmacies.borrowDatabase(rows.alpha);
    assert.equal(await pharmacies.closeIdleDatabases({ at: later }), 1);
    assert.deepEqual(pharmacies.openDatabaseNames(), [rows.alpha.database_name]);
    borrowed.release();
    borrowed.release();
    assert.equal(await pharmacies.closeIdleDatabases({ at: later + 1 }), 1);
    assert.deepEqual(pharmacies.openDatabaseNames(), []);

    assert.deepEqual(await productNames('bravo'), ['Bravo only']);
    assert.deepEqual(pharmacies.openDatabaseNames(), [rows.bravo.database_name]);
    // A request lets its database go when it ends (its response's close event)
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await pharmacies.closeIdleDatabases({ at: Date.now() + 11 * 60 * 1000 }), 1);
  });

  it('lists a code and a database once', async () => {
    const { generateId } = backend.helpers;
    await assert.rejects(
      directory.addPharmacy({ code: 'Alpha', organizationId: generateId(), databaseName: 'pms_test_other' }),
      (error) => error.status === 409 && error.code === 'PHARMACY_TAKEN'
    );
    await assert.rejects(
      directory.addPharmacy({ code: 'charlie', organizationId: generateId(), databaseName: rows.bravo.database_name }),
      (error) => error.status === 409 && error.code === 'PHARMACY_TAKEN'
    );
    await assert.rejects(
      directory.addPharmacy({ code: 'c', organizationId: generateId(), databaseName: 'pms_test_other' }),
      (error) => error.status === 400 && error.code === 'VALIDATION_ERROR'
    );
    await assert.rejects(
      directory.addPharmacy({ code: 'charlie', organizationId: generateId(), databaseName: 'Bad-Name' }),
      (error) => error.status === 400
    );
    await assert.rejects(directory.setPharmacyStatus('charlie', 'active'), (error) => error.status === 404);
    await assert.rejects(directory.setPharmacyStatus('alpha', 'closed'), (error) => error.status === 400);
    assert.deepEqual((await directory.listPharmacies()).map((row) => row.code), ['alpha', 'bravo']);
  });
});
