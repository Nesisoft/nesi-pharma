/**
 * Pharmacies joining the cloud (services/cloudPharmacies.js, roadmap section
 * 8, phase 2 step 3): added from their desktop backups (a new database each,
 * the backup copied in by pms-migrate, then listed), and every pharmacy's
 * database brought up to this version (at the server's start, or at a
 * pharmacy's first request). Also the command line, scripts/cloud-pharmacy.js.
 *
 * PostgreSQL only (npm run test:postgres): the directory is this test file's
 * own database; each pharmacy's database is named after it.
 */
// The harness first: NODE_ENV=test, this file's own PostgreSQL database
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { testsRunOnPostgres, postgresOnly } from './postgresTestDatabase.js';
import { makeTempDir, removeDir, buildPharmacyDatabase, editFile } from './backupFixtures.js';
import { licenceToken, FULL_PLAN, TEST_KID, TEST_PUBLIC_KEY } from './licenceSigning.js';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The cloud's settings before the backend loads (in before(), below)
const DIR = testsRunOnPostgres() ? makeTempDir('adurofie-cloud-add-') : null;
if (DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  process.env.DATA_DIR = DIR;
}

const OWNER_PASSWORD = 'Owner-password-1';

/** A desktop backup: one pharmacy whose branch has the code `branchCode` (or none) */
async function desktopBackup(name, { branchCode = 'ACC', products = 2 } = {}) {
  const file = path.join(DIR, `${name.replace(/\W+/g, '-').toLowerCase()}.db`);
  const owner = await buildPharmacyDatabase(file, { name, products, password: OWNER_PASSWORD });
  if (branchCode) editFile(file, (c) => c.prepare('UPDATE branches SET code = ?').run(branchCode));
  return { file, owner };
}

/** Run the command line as an operator would; its exit code and output */
function cloudPharmacyCommand(args, env = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(BACKEND_DIR, 'scripts', 'cloud-pharmacy.js'), ...args], { cwd: BACKEND_DIR, env: childEnv }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

describe('Pharmacies joining the cloud', { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let cloud;
  let directory;
  let pharmacies;
  let config;
  let server;
  let baseUrl;
  const backups = {};

  async function databaseExists(name) {
    const answer = await directory.openDirectory().raw('SELECT 1 FROM pg_database WHERE datname = ?', [name]);
    return answer.rows.length > 0;
  }

  async function rowOf(code) {
    return directory.openDirectory()('pharmacies').where('code', code).first();
  }

  async function call(method, route, { code, token, body } = {}) {
    const headers = { 'content-type': 'application/json', 'x-pharmacy-code': code };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(baseUrl + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  async function signIn(code) {
    const answer = await call('POST', '/auth/login', { code, body: { username: 'owner', password: OWNER_PASSWORD } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.data.token;
  }

  async function refusal(promise) {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    return assert.fail('The pharmacy was added');
  }

  before(async () => {
    // Licences signed by this test run's key, as the licence server signs them
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    cloud = await import('../src/services/cloudPharmacies.js');
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    config = (await import('../src/config/databaseConfig.js')).cloudConfig();
    const { createCloudApp } = await import('../src/cloud.js');

    backups.alpha = await desktopBackup('Alpha Pharmacy', { products: 3 });
    // Alpha's main PC activated a licence: signed for that PC
    editFile(backups.alpha.file, (c) => {
      const stamp = new Date().toISOString();
      const key = 'ALPH-AMAI-NPCK-EY00-0001';
      c.prepare(
        `INSERT INTO licenses (id, organization_id, license_key, tier, plan_code, status, activated_at, features, limits, licence_token, created_at, updated_at)
         VALUES (?, ?, ?, 'professional', 'professional', 'active', ?, '{}', '{}', ?, ?, ?)`
      ).run('alpha-licence', backups.alpha.owner.organizationId, key, stamp, licenceToken({ licenseKey: key, deviceId: 'alpha-main-pc', plan: 'professional', features: FULL_PLAN }), stamp, stamp);
    });
    backups.bravo = await desktopBackup('Bravo Pharmacy');
    backups.noCode = await desktopBackup('No Code Pharmacy', { branchCode: null });
    backups.two = await desktopBackup('Two Pharmacies');
    editFile(backups.two.file, (c) => {
      const stamp = new Date().toISOString();
      c.prepare('INSERT INTO organizations (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('second-org', 'Second', stamp, stamp);
    });

    server = await new Promise((resolve) => {
      const listening = createCloudApp().listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pharmacies) await pharmacies.closePharmacyDatabases();
    if (directory) {
      // The pharmacies' databases (npm run test:postgres would drop them at the end too)
      const conn = directory.openDirectory();
      const names = await conn.raw("SELECT datname FROM pg_database WHERE datname LIKE ? ", [`${new URL(process.env.TEST_DATABASE_URL).pathname.slice(1)}\\_%`]);
      for (const { datname } of names.rows) await conn.raw(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      await directory.closeDirectory();
    }
    removeDir(DIR);
  });

  it('adds a pharmacy from its desktop backup, which then signs in with its code', async () => {
    const lines = [];
    const manifestPath = path.join(DIR, 'alpha-manifest.json');
    const { pharmacy, manifest, plan } = await cloud.addPharmacyFromBackup({
      code: ' Alpha-One ',
      source: backups.alpha.file,
      manifestPath,
      log: (line) => lines.push(line),
    });
    assert.equal(pharmacy.code, 'alpha-one');
    assert.equal(pharmacy.name, 'Alpha Pharmacy');
    assert.equal(pharmacy.organization_id, backups.alpha.owner.organizationId);
    assert.equal(pharmacy.database_name, config.databaseNameFor('alpha-one'));
    assert.equal(pharmacy.status, 'active');
    assert.equal(manifest.ok, true);
    assert.equal(manifest.tables.products.rows, 3);
    assert.equal(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).ok, true);
    assert.ok(lines.some((line) => line.startsWith('Listed alpha-one')));
    assert.deepEqual(await rowOf('alpha-one'), pharmacy);

    const token = await signIn('alpha-one');
    const products = await call('GET', '/products', { code: 'alpha-one', token });
    assert.equal(products.status, 200);
    assert.deepEqual(products.body.data.map((product) => product.name).sort(), [1, 2, 3].map((n) => `Alpha Pharmacy product ${n}`));

    // Its plan on the cloud: its main PC's licence, signed for that PC
    assert.equal(plan.source, 'licence');
    assert.equal(plan.planCode, 'professional');
    assert.equal(plan.trust.state, 'signed');
    assert.ok(manifest.notes.includes("The main PC's licence was copied: the cloud uses its plan until its lease ends (60 days after the main PC's last licence check)."));
    const licence = await call('GET', '/licenses/current', { code: 'alpha-one', token });
    assert.equal(licence.body.data.entitlement.source, 'licence');
    assert.equal(licence.body.data.entitlement.trust.until, plan.trust.until);

    // Another, under a name of the operator's; no licence in its backup
    const bravo = await cloud.addPharmacyFromBackup({ code: 'bravo', name: 'Bravo Kumasi', source: backups.bravo.file });
    assert.equal(bravo.pharmacy.name, 'Bravo Kumasi');
    assert.deepEqual(bravo.plan, { source: 'free', planCode: 'basic', trust: null });
    await signIn('bravo');
  });

  it('refuses a pharmacy it should not add, and leaves nothing behind', async () => {
    let error = await refusal(cloud.addPharmacyFromBackup({ code: 'ALPHA-ONE', source: backups.bravo.file }));
    assert.equal(error.status, 409);
    assert.equal(error.code, 'PHARMACY_TAKEN');
    error = await refusal(cloud.addPharmacyFromBackup({ code: 'ab', source: backups.bravo.file }));
    assert.equal(error.status, 400);
    assert.equal(error.code, 'VALIDATION_ERROR');

    // Copied, then refused: its new database is removed
    error = await refusal(cloud.addPharmacyFromBackup({ code: 'no-code', source: backups.noCode.file }));
    assert.equal(error.code, 'BRANCH_CODE_REQUIRED');
    assert.match(error.message, /Main/);
    assert.equal(await databaseExists(config.databaseNameFor('no-code')), false);
    error = await refusal(cloud.addPharmacyFromBackup({ code: 'two', source: backups.two.file }));
    assert.equal(error.code, 'NOT_ONE_PHARMACY');
    assert.equal(await databaseExists(config.databaseNameFor('two')), false);
    const junk = path.join(DIR, 'junk.db');
    fs.writeFileSync(junk, 'not a database');
    error = await refusal(cloud.addPharmacyFromBackup({ code: 'junk', source: junk }));
    assert.ok(error.code, String(error));
    assert.equal(await databaseExists(config.databaseNameFor('junk')), false);

    // A database already named so is left as it is
    const kept = config.databaseNameFor('kept');
    await directory.openDirectory().raw(`CREATE DATABASE "${kept}"`);
    const Knex = (await import('knex')).default;
    const keptDb = Knex({ client: 'pg', connection: { connectionString: config.pharmacy(kept).connection.connectionString } });
    try {
      await keptDb.raw('CREATE TABLE someone_elses (id integer)');
      await keptDb.raw('INSERT INTO someone_elses VALUES (1)');
      error = await refusal(cloud.addPharmacyFromBackup({ code: 'kept', source: backups.bravo.file }));
      assert.equal(error.code, 'DATABASE_EXISTS');
      assert.deepEqual((await keptDb.raw('SELECT id FROM someone_elses')).rows, [{ id: 1 }]);
    } finally {
      await keptDb.destroy();
    }

    assert.deepEqual((await directory.listPharmacies()).map((row) => row.code), ['alpha-one', 'bravo']);
  });

  it("brings a database behind this version up to date at its pharmacy's first request", async () => {
    const row = await rowOf('alpha-one');
    const conn = pharmacies.databaseFor(row);
    const latest = await conn('knex_migrations').orderBy('id', 'desc').first('name');
    // As if the server was updated since this pharmacy last worked
    await conn.migrate.down();
    assert.notEqual((await conn('knex_migrations').orderBy('id', 'desc').first('name')).name, latest.name);
    pharmacies.forgetPreparedDatabases();

    const token = await signIn('alpha-one');
    assert.equal((await call('GET', '/products', { code: 'alpha-one', token })).status, 200);
    assert.equal((await conn('knex_migrations').orderBy('id', 'desc').first('name')).name, latest.name);
  });

  it("refuses a pharmacy whose database can't be checked, and tries it again; the others go on", async () => {
    const conn = pharmacies.databaseFor(await rowOf('bravo'));
    const marker = await conn('database_info').where('key', 'money_unit').first();
    await conn('database_info').where('key', 'money_unit').delete();
    pharmacies.forgetPreparedDatabases();

    const refused = await call('GET', '/products', { code: 'bravo' });
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error.code, 'PHARMACY_UNAVAILABLE');
    assert.equal((await call('POST', '/auth/login', { code: 'bravo', body: { username: 'owner', password: OWNER_PASSWORD } })).status, 503);
    await signIn('alpha-one');

    // The start's pass: one after another, a failure doesn't stop the rest,
    // and it keeps open only the databases in use
    await pharmacies.closeIdleDatabases({ at: Date.now() + 60 * 60 * 1000 });
    const heard = [];
    const results = await cloud.prepareEveryPharmacy({ onPharmacy: (result) => heard.push(result.code) });
    assert.deepEqual(heard, ['alpha-one', 'bravo']);
    assert.deepEqual(results[0], { code: 'alpha-one', ok: true });
    assert.equal(results[1].ok, false);
    assert.equal(results[1].error.code, 'MONEY_UNIT_UNKNOWN');
    assert.deepEqual(pharmacies.openDatabaseNames(), []);

    await pharmacies.databaseFor(await rowOf('bravo'))('database_info').insert(marker);
    await signIn('bravo');
  });

  it('is run from the command line: add, list, suspend, activate and update', async () => {
    let run = await cloudPharmacyCommand(['add', '--code', 'charlie', '--from', backups.bravo.file, '--name', 'Charlie Tema', '--manifest', path.join(DIR, 'charlie.json')]);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^Plan on the cloud: the free plan \(no licence in the backup\)$/m);
    assert.match(run.stdout, /Done: charlie is on the cloud/);
    assert.ok(fs.existsSync(path.join(DIR, 'charlie.json')));

    run = await cloudPharmacyCommand(['list']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`^charlie\tactive\tCharlie Tema\t${config.databaseNameFor('charlie')}$`, 'm'));
    assert.match(run.stdout, /^alpha-one\tactive\t/m);

    run = await cloudPharmacyCommand(['suspend', '--code', 'charlie']);
    assert.equal(run.code, 0, run.stderr);
    directory.forgetPharmacyLookups();
    assert.equal((await call('GET', '/products', { code: 'charlie' })).body.error.code, 'PHARMACY_SUSPENDED');
    run = await cloudPharmacyCommand(['activate', '--code', 'charlie']);
    assert.equal(run.code, 0, run.stderr);
    directory.forgetPharmacyLookups();
    await signIn('charlie');

    run = await cloudPharmacyCommand(['update']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^charlie: up to date$/m);
    assert.match(run.stdout, /3 pharmacies, 0 failed/);

    // Refusals
    run = await cloudPharmacyCommand(['add', '--code', 'delta']);
    assert.equal(run.code, 2);
    assert.match(run.stderr, /Missing --from/);
    run = await cloudPharmacyCommand(['add', '--code', 'charlie', '--from', backups.bravo.file]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /PHARMACY_TAKEN/);
    run = await cloudPharmacyCommand(['remove']);
    assert.equal(run.code, 2);
    run = await cloudPharmacyCommand(['list'], { TEST_PHARMACY_DIRECTORY_URL: '' });
    assert.equal(run.code, 2);
    assert.match(run.stderr, /Missing PHARMACY_DIRECTORY_URL/);
  });
});
