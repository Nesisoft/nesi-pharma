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
import { normalizePharmacyCode, pharmacyCodeProblem, PHARMACY_CODE_PATTERN } from '../src/constants/pharmacyCodes.js';
import { cloudConfig, DATABASE_NAME } from '../src/config/databaseConfig.js';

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
    };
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
    assert.equal((await health.json()).success, true);
    for (const route of ['/backups', '/network/status']) {
      const answer = await call('GET', route, { code: 'alpha', token: tokens.alpha });
      assert.equal(answer.status, 404, route);
      assert.equal(answer.body.error.code, 'NOT_FOUND');
    }
    // The first-run wizard isn't on the cloud
    assert.equal((await call('GET', '/setup/status', { code: 'alpha' })).status, 404);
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
