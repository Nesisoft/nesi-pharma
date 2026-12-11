/**
 * Joining the cloud with an invite code, on the cloud server (roadmap section
 * 8, phase 3 step 2; services/cloudJoin.js, routes/cloudJoin.js): invites
 * Adurofie makes, the main PC's data added as a new pharmacy only with Cloud
 * Sync in its licence, the PC's device token, asking for it again when the
 * answer was lost, and the sync routes the token opens. Then the whole join
 * from a real main PC (src/index.js in a child process, its own SQLite data)
 * through Settings > Cloud.
 *
 * The server parts run on PostgreSQL only (npm run test:postgres); invite
 * codes on both.
 */
// The harness first: NODE_ENV=test, this file's own PostgreSQL database
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import express from 'express';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { testsRunOnPostgres, postgresOnly } from './postgresTestDatabase.js';
import { makeTempDir, removeDir, buildPharmacyDatabase, editFile, queryFile } from './backupFixtures.js';
import { buildLicensedPharmacy, spawnBackend } from './backendProcess.js';
import { licenceToken, FULL_PLAN, TEST_KID, TEST_PUBLIC_KEY } from './licenceSigning.js';
import { normalizeInviteCode, formatInviteCode, INVITE_CODE_ALPHABET } from '../src/constants/inviteCodes.js';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 24 * 60 * 60 * 1000;

// The cloud's settings before the backend loads (in before(), below)
const DIR = testsRunOnPostgres() ? makeTempDir('adurofie-cloud-join-') : null;
if (DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  process.env.DATA_DIR = DIR;
}

describe('Invite codes', () => {
  it('are read as typed: any case, with or without dashes, O for 0 and I or L for 1', () => {
    assert.equal(normalizeInviteCode('abcd-efgh-jkmn-pqrs'), 'ABCDEFGHJKMNPQRS');
    assert.equal(normalizeInviteCode(' ABCD EFGH JKMN PQRS '), 'ABCDEFGHJKMNPQRS');
    assert.equal(normalizeInviteCode('O1IL-0000-0000-0000'), '0111000000000000');
    assert.equal(formatInviteCode('ABCDEFGHJKMNPQRS'), 'ABCD-EFGH-JKMN-PQRS');
    for (const wrong of ['', 'ABCD-EFGH-JKMN-PQR', 'ABCD-EFGH-JKMN-PQRST', 'ABCD-EFGH-JKMN-PQRU', null, 42]) {
      assert.equal(normalizeInviteCode(wrong), null, String(wrong));
    }
    assert.equal(INVITE_CODE_ALPHABET.length, 32);
  });
});

describe('Joining the cloud with an invite', { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let invites;
  let directory;
  let pharmacies;
  let joinRoutes;
  let cloudSettings;
  let server;
  let root;
  let baseUrl;
  let fileNumber = 0;

  /** A main PC's database: one pharmacy, its branch coded, a licence (id lid) whose plan is `features` */
  async function mainPcData(name, { branchCode = 'ACC', features = FULL_PLAN, lid = undefined } = {}) {
    fileNumber += 1;
    const file = path.join(DIR, `main-pc-${fileNumber}.db`);
    const owner = await buildPharmacyDatabase(file, { name });
    editFile(file, (c) => {
      if (branchCode) c.prepare('UPDATE branches SET code = ?').run(branchCode);
      const stamp = new Date().toISOString();
      const key = `MAIN-PC00-KEY0-${String(fileNumber).padStart(4, '0')}`;
      c.prepare(
        `INSERT INTO licenses (id, organization_id, license_key, tier, plan_code, status, activated_at, features, limits, licence_token, created_at, updated_at)
         VALUES (?, ?, ?, 'enterprise', 'enterprise', 'active', ?, '{}', '{}', ?, ?, ?)`
      ).run(`licence-${fileNumber}`, owner.organizationId, key, stamp, licenceToken({ licenseKey: key, deviceId: `main-pc-${fileNumber}`, plan: 'enterprise', features, lid }), stamp, stamp);
    });
    return { file, owner };
  }

  async function post(route, body) {
    const response = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  async function upload(file, { invite, deviceId, name = 'Front desk PC', url = baseUrl } = {}) {
    const response = await fetch(`${url}/join`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', 'x-invite-code': invite, 'x-device-id': deviceId, 'x-device-name': name },
      body: file === null ? Buffer.alloc(0) : Buffer.isBuffer(file) ? file : await fs.openAsBlob(file),
    });
    return { status: response.status, body: await response.json() };
  }

  async function hello(token) {
    const response = await fetch(`${baseUrl}/sync/hello`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: response.status, body: await response.json() };
  }

  const rowOf = (code) => directory.openDirectory()('pharmacies').where('code', code).first();
  const inviteRow = (code) => invites.findInvite(code);
  async function databaseExists(name) {
    const answer = await directory.openDirectory().raw('SELECT 1 FROM pg_database WHERE datname = ?', [name]);
    return answer.rows.length > 0;
  }

  before(async () => {
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    invites = await import('../src/db/directory/invites.js');
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    joinRoutes = await import('../src/routes/cloudJoin.js');
    cloudSettings = (await import('../src/config/databaseConfig.js')).cloudConfig();
    const { createCloudApp } = await import('../src/cloud.js');
    await directory.migrateDirectory();
    server = await new Promise((resolve) => {
      const listening = createCloudApp({ webDir: null }).listen(0, '127.0.0.1', () => resolve(listening));
    });
    root = `http://127.0.0.1:${server.address().port}`;
    baseUrl = `${root}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pharmacies) await pharmacies.closePharmacyDatabases();
    if (directory) {
      const conn = directory.openDirectory();
      const names = await conn.raw('SELECT datname FROM pg_database WHERE datname LIKE ? ', [`${new URL(process.env.TEST_DATABASE_URL).pathname.slice(1)}\\_%`]);
      for (const { datname } of names.rows) await conn.raw(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      await directory.closeDirectory();
    }
    removeDir(DIR);
  });

  it('makes an invite for one pharmacy code, keeping only its hash; a new one replaces it', async () => {
    const first = await invites.createInvite({ pharmacyCode: ' Alpha-Pharmacy ', name: 'Alpha Pharmacy' });
    assert.match(first.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    assert.equal(first.pharmacyCode, 'alpha-pharmacy');
    assert.ok(new Date(first.expiresAt).getTime() - Date.now() > 6.9 * DAY);
    const rows = await directory.openDirectory()('invites').where('pharmacy_code', 'alpha-pharmacy');
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(first.code.replace(/-/g, '')), 'the code itself is never kept');

    const second = await invites.createInvite({ pharmacyCode: 'alpha-pharmacy', name: 'Alpha Pharmacy', days: 3 });
    assert.equal((await post('/join/invite', { invite: first.code, deviceId: 'pc-alpha-0001' })).body.error.code, 'INVITE_EXPIRED');
    const check = await post('/join/invite', { invite: second.code.toLowerCase(), deviceId: 'pc-alpha-0001' });
    assert.equal(check.status, 200);
    assert.deepEqual({ ...check.body.data, expiresAt: undefined }, { pharmacyCode: 'alpha-pharmacy', name: 'Alpha Pharmacy', expiresAt: undefined, joined: false });

    await assert.rejects(invites.createInvite({ pharmacyCode: 'Alpha Pharmacy' }), { status: 400 });
    await assert.rejects(invites.createInvite({ pharmacyCode: 'beta', days: 31 }), { status: 400 });
    assert.equal((await post('/join/invite', { invite: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ', deviceId: 'pc-alpha-0001' })).status, 404);
    assert.equal((await post('/join/invite', { invite: second.code, deviceId: 'no' })).status, 400);
  });

  it("joins: the main PC's data becomes the pharmacy, and the PC gets its device token", async () => {
    const made = await invites.createInvite({ pharmacyCode: 'kumasi-health', name: 'Kumasi Health' });
    const { file, owner } = await mainPcData('Kumasi Health Pharmacy');
    const joined = await upload(file, { invite: made.code, deviceId: 'pc-kumasi-0001' });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    const { pharmacy, device, token, plan } = joined.body.data;
    assert.deepEqual(pharmacy, { code: 'kumasi-health', name: 'Kumasi Health' });
    assert.equal(plan.planCode, 'enterprise');
    const [branchId] = queryFile(file, 'SELECT id FROM branches').map((row) => row.id);
    assert.deepEqual(device.branchIds, [branchId]);
    assert.equal(device.name, 'Front desk PC');
    assert.ok(token.length >= 40);

    // Listed with its device; the invite says which pharmacy it made
    const row = await rowOf('kumasi-health');
    const deviceRows = await directory.openDirectory()('devices').where('pharmacy_id', row.id);
    assert.equal(deviceRows.length, 1);
    assert.ok(!JSON.stringify(deviceRows).includes(token), 'only the token\'s hash is kept');
    assert.equal((await inviteRow(made.code)).pharmacy_id, row.id);

    // The token opens the pharmacy's sync routes, and notes the PC was seen
    const answer = await hello(token);
    assert.equal(answer.status, 200);
    assert.equal(answer.body.data.pharmacy.code, 'kumasi-health');
    assert.equal(answer.body.data.device.deviceId, 'pc-kumasi-0001');
    assert.ok((await directory.openDirectory()('devices').where('id', device.id).first()).last_seen_at);

    // The pharmacy's data is there, and isn't a change: nothing for the PCs
    // to fetch. Its staff sign in on the cloud with the code
    const conn = pharmacies.databaseFor(row);
    assert.equal(Number((await conn('products').where('organization_id', owner.organizationId).count({ count: '*' }).first()).count), 2);
    assert.equal(Number((await conn('sync_outbox').count({ count: '*' }).first()).count), 0);
    const signIn = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-pharmacy-code': 'kumasi-health' },
      body: JSON.stringify({ username: 'owner', password: 'Owner-password-1' }),
    });
    assert.equal(signIn.status, 200);

    // Once only, and the code is now the pharmacy's
    const again = await upload(file, { invite: made.code, deviceId: 'pc-other-0001' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'INVITE_USED');
    assert.equal((await post('/join/invite', { invite: made.code, deviceId: 'pc-kumasi-0001' })).body.data.joined, true);
    assert.equal((await upload(file, { invite: made.code, deviceId: 'pc-kumasi-0001' })).body.error.code, 'ALREADY_JOINED');
    await assert.rejects(invites.createInvite({ pharmacyCode: 'kumasi-health' }), { code: 'PHARMACY_TAKEN' });
  });

  it('gives a PC that never heard the answer its token again, only until it uses one', async () => {
    const made = await invites.createInvite({ pharmacyCode: 'tema-care' });
    const { file } = await mainPcData('Tema Care');
    const first = (await upload(file, { invite: made.code, deviceId: 'pc-tema-0001' })).body.data;

    assert.equal((await post('/join/again', { invite: made.code, deviceId: 'pc-other-0002', name: 'x' })).body.error.code, 'INVITE_USED');
    const second = await post('/join/again', { invite: made.code, deviceId: 'pc-tema-0001', name: 'Front desk PC' });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.notEqual(second.body.data.token, first.token);
    assert.deepEqual(second.body.data.device.branchIds, first.device.branchIds);
    assert.equal((await hello(first.token)).body.error.code, 'DEVICE_NOT_LINKED');
    assert.equal((await hello(second.body.data.token)).status, 200);

    // It has its token now: the invite can't make another
    const third = await post('/join/again', { invite: made.code, deviceId: 'pc-tema-0001', name: 'Front desk PC' });
    assert.equal(third.status, 409);
    assert.equal((await hello(second.body.data.token)).status, 200);
  });

  it("joins with an admin platform's invite only with its licence, and once per pharmacy", async () => {
    const made = await invites.createInvite({ pharmacyCode: 'saltpond', name: 'Saltpond', adminPharmacyId: 'admin-cape', licenceId: 'licence-cape' });
    // Another licence's PC: told at the check, and refused if it sends its data anyway
    const other = await mainPcData('Wrong Pharmacy', { lid: 'licence-other' });
    const checked = await post('/join/invite', { invite: made.code, deviceId: 'pc-cape-wrong-01', licenceId: 'licence-other' });
    assert.equal(checked.status, 409);
    assert.equal(checked.body.error.code, 'INVITE_OTHER_LICENCE');
    const refused = await upload(other.file, { invite: made.code, deviceId: 'pc-cape-wrong-01' });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'INVITE_OTHER_LICENCE');
    assert.equal(await rowOf('saltpond'), undefined);
    assert.equal(await databaseExists(cloudSettings.databaseNameFor('saltpond')), false, 'nothing left behind');

    // Its own licence joins, and the pharmacy keeps whose it is
    const own = await mainPcData('Saltpond Pharmacy', { lid: 'licence-cape' });
    assert.equal((await post('/join/invite', { invite: made.code, deviceId: 'pc-cape-0001', licenceId: 'licence-cape' })).body.data.joined, false);
    const joined = await upload(own.file, { invite: made.code, deviceId: 'pc-cape-0001' });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    const row = await rowOf('saltpond');
    assert.equal(row.admin_pharmacy_id, 'admin-cape');
    assert.equal(row.licence_id, 'licence-cape');

    // One pharmacy on the cloud per admin platform pharmacy
    await assert.rejects(invites.createInvite({ pharmacyCode: 'saltpond-2', adminPharmacyId: 'admin-cape', licenceId: 'licence-cape' }), { code: 'ALREADY_ON_CLOUD' });
    await assert.rejects(invites.createInvite({ pharmacyCode: 'half-named', adminPharmacyId: 'admin-half' }), { status: 400 });
    // An invite made before the pharmacy joined under another code can't add it twice
    const early = await invites.createInvite({ pharmacyCode: 'elmina', adminPharmacyId: 'admin-elmina', licenceId: 'licence-elmina' });
    await directory.openDirectory()('pharmacies').where('id', row.id).update({ admin_pharmacy_id: 'admin-elmina' });
    const twice = await upload((await mainPcData('Elmina', { lid: 'licence-elmina' })).file, { invite: early.code, deviceId: 'pc-elmina-0001' });
    assert.equal(twice.status, 409, JSON.stringify(twice.body));
    assert.equal(twice.body.error.code, 'ALREADY_ON_CLOUD');
    assert.equal(await rowOf('elmina'), undefined);
    assert.equal(await databaseExists(cloudSettings.databaseNameFor('elmina')), false);

    // Invites from the command line name no licence and aren't checked
    const plain = await invites.createInvite({ pharmacyCode: 'plain-one' });
    assert.equal((await post('/join/invite', { invite: plain.code, deviceId: 'pc-plain-0001', licenceId: 'licence-anything' })).body.data.joined, false);
  });

  it("an admin platform's invite keeps its code from another pharmacy's; the command line's replaces it", async () => {
    const first = await invites.createInvite({ pharmacyCode: 'shared-code', adminPharmacyId: 'admin-one', licenceId: 'licence-one' });
    await assert.rejects(invites.createInvite({ pharmacyCode: 'shared-code', adminPharmacyId: 'admin-two', licenceId: 'licence-two' }), { code: 'CODE_INVITED' });
    // The same pharmacy: replaced, under the same code or another
    const second = await invites.createInvite({ pharmacyCode: 'other-code', adminPharmacyId: 'admin-one', licenceId: 'licence-one' });
    assert.equal((await post('/join/invite', { invite: first.code, deviceId: 'pc-shared-0001' })).body.error.code, 'INVITE_EXPIRED');
    assert.equal((await post('/join/invite', { invite: second.code, deviceId: 'pc-shared-0001' })).status, 200);
    const plain = await invites.createInvite({ pharmacyCode: 'other-code' });
    assert.equal((await post('/join/invite', { invite: second.code, deviceId: 'pc-shared-0001' })).body.error.code, 'INVITE_EXPIRED');
    assert.equal((await post('/join/invite', { invite: plain.code, deviceId: 'pc-shared-0001' })).status, 200);
  });

  it("refuses a main PC whose licence lacks Cloud Sync, leaving nothing behind", async () => {
    const made = await invites.createInvite({ pharmacyCode: 'no-cloud' });
    const { file } = await mainPcData('No Cloud Pharmacy', { features: { ...FULL_PLAN, cloudSync: false } });
    const refused = await upload(file, { invite: made.code, deviceId: 'pc-nocloud-01' });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, 'CLOUD_NOT_IN_PLAN');
    assert.match(refused.body.error.message, /Cloud Sync isn't included/);
    assert.equal(await rowOf('no-cloud'), undefined);
    assert.equal(await databaseExists(cloudSettings.databaseNameFor('no-cloud')), false);
    assert.equal(Number((await directory.openDirectory()('devices').where('device_id', 'pc-nocloud-01').count({ count: '*' }).first()).count), 0);
    // The invite works again
    assert.equal((await post('/join/invite', { invite: made.code, deviceId: 'pc-nocloud-01' })).body.data.joined, false);
  });

  it("refuses a branch without a code, data that isn't a database, and no data; the invite works after each", async () => {
    const made = await invites.createInvite({ pharmacyCode: 'tamale-one' });
    const { file } = await mainPcData('Tamale One', { branchCode: null });
    const noCode = await upload(file, { invite: made.code, deviceId: 'pc-tamale-01' });
    assert.equal(noCode.status, 400);
    assert.equal(noCode.body.error.code, 'BRANCH_CODE_REQUIRED');

    const garbage = await upload(Buffer.from('not a database at all, just some bytes'.repeat(20)), { invite: made.code, deviceId: 'pc-tamale-01' });
    assert.equal(garbage.status, 422, JSON.stringify(garbage.body));
    assert.equal(garbage.body.error.code, 'DATA_NOT_USABLE');

    const empty = await upload(null, { invite: made.code, deviceId: 'pc-tamale-01' });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'NO_DATA');

    assert.equal(await rowOf('tamale-one'), undefined);
    const row = await inviteRow(made.code);
    assert.equal(row.used_at, null);
    assert.equal(row.pharmacy_id, null);
  });

  it('refuses an invite that ran out, and data bigger than the cloud takes, before keeping any', async () => {
    const old = await invites.createInvite({ pharmacyCode: 'late-one', days: 1, at: Date.now() - 2 * DAY });
    const { file } = await mainPcData('Late One');
    const late = await upload(file, { invite: old.code, deviceId: 'pc-late-0001' });
    assert.equal(late.status, 410);
    assert.equal(late.body.error.code, 'INVITE_EXPIRED');

    assert.equal(joinRoutes.maxUploadBytes({}), 2048 * 1024 * 1024);
    assert.equal(joinRoutes.maxUploadBytes({ CLOUD_MAX_UPLOAD_MB: '10' }), 10 * 1024 * 1024);
    const small = express();
    small.use(express.json());
    small.use('/api/v1/join', joinRoutes.joinRouter({ maxBytes: 4096 }));
    const smallServer = await new Promise((resolve) => {
      const listening = small.listen(0, '127.0.0.1', () => resolve(listening));
    });
    try {
      const made = await invites.createInvite({ pharmacyCode: 'big-one' });
      const smallUrl = `http://127.0.0.1:${smallServer.address().port}/api/v1`;
      // Said when the invite is checked: refused before anything is sent
      const said = await fetch(`${smallUrl}/join/invite`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ invite: made.code, deviceId: 'pc-big-00001', bytes: fs.statSync(file).size }),
      });
      assert.equal(said.status, 413);
      // Sent anyway: read to the end, so the PC hears the refusal
      const tooBig = await upload(file, { invite: made.code, deviceId: 'pc-big-00001', url: smallUrl });
      assert.equal(tooBig.status, 413);
      assert.equal(tooBig.body.error.code, 'UPLOAD_TOO_BIG');
      assert.equal((await inviteRow(made.code)).used_at, null);
    } finally {
      await new Promise((resolve) => smallServer.close(resolve));
    }
  });

  it('opens the sync routes only with a known token, and not for a suspended pharmacy', async () => {
    assert.equal((await hello(null)).body.error.code, 'DEVICE_TOKEN_REQUIRED');
    assert.equal((await hello('x'.repeat(43))).body.error.code, 'DEVICE_NOT_LINKED');
    const made = await invites.createInvite({ pharmacyCode: 'ho-pharmacy' });
    const { file } = await mainPcData('Ho Pharmacy');
    const { token } = (await upload(file, { invite: made.code, deviceId: 'pc-ho-000001' })).body.data;
    await directory.setPharmacyStatus('ho-pharmacy', 'suspended');
    assert.equal((await hello(token)).status, 403);
    await directory.setPharmacyStatus('ho-pharmacy', 'active');
    assert.equal((await hello(token)).status, 200);
    // A token isn't a pharmacy code: the pharmacy's other routes still want one
    const products = await fetch(`${baseUrl}/products`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(products.status, 400);
  });

  it('the command line makes invites and lists the waiting ones and a pharmacy\'s PCs', async () => {
    const run = (args) => {
      // As the operator runs it, against this test's directory
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      return new Promise((resolve) => {
        execFile(process.execPath, [path.join(BACKEND_DIR, 'scripts', 'cloud-pharmacy.js'), ...args], { cwd: BACKEND_DIR, env }, (error, stdout, stderr) => {
          resolve({ code: error ? error.code : 0, stdout, stderr });
        });
      });
    };
    const made = await run(['invite', '--code', 'cape-coast', '--name', 'Cape Coast Pharmacy', '--days', '2']);
    assert.equal(made.code, 0, made.stderr);
    const code = made.stdout.match(/Invite code: (\S+)/)[1];
    assert.ok(normalizeInviteCode(code));
    assert.match(made.stdout, /For: cape-coast \(Cape Coast Pharmacy\)/);
    assert.match((await run(['invites'])).stdout, /cape-coast\tCape Coast Pharmacy/);
    assert.match((await run(['devices', '--code', 'kumasi-health'])).stdout, /Front desk PC\tseen /);
    assert.notEqual((await run(['invite'])).code, 0);
  });

  it('a real main PC joins from Settings > Cloud, records every change after its copy and sends them', async () => {
    const pcDir = path.join(DIR, 'main-pc');
    fs.mkdirSync(pcDir, { recursive: true });
    const owner = await buildLicensedPharmacy(path.join(pcDir, 'pharmacy.db'), { name: 'Sunyani Pharmacy', products: 3 });
    editFile(path.join(pcDir, 'pharmacy.db'), (c) => c.prepare('UPDATE branches SET code = ?').run('SUN'));
    const made = await invites.createInvite({ pharmacyCode: 'sunyani', name: 'Sunyani Pharmacy' });
    const pc = spawnBackend(pcDir, { logLevel: 'warn', env: { ADUROFIE_CLOUD_URL: root } });
    try {
      await pc.ready;
      const token = await pc.signIn(owner.username, owner.password);
      const before = await pc.request('GET', '/cloud', { token });
      assert.equal(before.status, 200, JSON.stringify(before.body));
      assert.deepEqual(
        { available: before.body.data.available, inPlan: before.body.data.inPlan, state: before.body.data.state },
        { available: true, inPlan: true, state: 'not_joined' }
      );
      const checked = await pc.request('POST', '/cloud/invite', { token, body: { invite: made.code } });
      assert.equal(checked.body.data.pharmacyCode, 'sunyani');

      const joined = await pc.request('POST', '/cloud/join', { token, body: { invite: made.code } });
      assert.equal(joined.status, 200, JSON.stringify(joined.body));
      assert.equal(joined.body.data.state, 'joined');
      assert.equal(joined.body.data.pharmacy.code, 'sunyani');
      assert.equal((await pc.request('GET', '/cloud/connection', { token })).body.data.ok, true);

      // On the cloud: the PC's data, and its device seen
      const row = await rowOf('sunyani');
      const conn = pharmacies.databaseFor(row);
      assert.equal(Number((await conn('products').where('organization_id', owner.organizationId).count({ count: '*' }).first()).count), 3);
      const [cloudDevice] = await directory.openDirectory()('devices').where('pharmacy_id', row.id);
      assert.ok(cloudDevice.last_seen_at);

      // On the PC: a change after joining is recorded; the token stays out of pharmacy.db
      const customer = await pc.request('POST', '/customers', { token, body: { full_name: 'Yaw Asante', phone: '0244000009' } });
      assert.equal(customer.status, 201, JSON.stringify(customer.body));
      const after = await pc.request('GET', '/cloud', { token });
      assert.ok(after.body.data.waitingChanges >= 2, JSON.stringify(after.body.data));
      // It sends them (Sync Now; its timer would within seconds): the cloud
      // has the customer, recorded as this PC's change. Had it said it
      // stopped, syncing again clears that (phase 5 step 3)
      await directory.openDirectory()('devices').where('id', cloudDevice.id).update({ stopped_code: 'DATA_RESTORED', stopped_at: new Date().toISOString() });
      let sent;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        sent = await pc.request('POST', '/cloud/sync', { token });
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        if (sent.body.data.overview.waitingChanges === 0) break;
      }
      assert.equal(sent.body.data.overview.waitingChanges, 0, JSON.stringify(sent.body.data));
      assert.equal(sent.body.data.overview.sync.refusedTotal, 0);
      assert.ok(sent.body.data.overview.sync.lastPushAt);
      assert.equal((await directory.openDirectory()('devices').where('id', cloudDevice.id).first()).stopped_code, null);
      const onCloud = await conn('customers').where({ organization_id: owner.organizationId, phone: '0244000009' }).first();
      assert.equal(onCloud?.full_name, 'Yaw Asante');
      const recorded = await conn('sync_outbox').where({ table_name: 'customers', row_key: JSON.stringify([onCloud.id]) }).first();
      assert.equal(recorded.origin, cloudDevice.device_id);
      assert.ok(await conn('audit_logs').where({ entity_type: 'cloud', action: 'join' }).first(), "the join's audit entry went up too");
      assert.equal(Number((await conn('sync_refusals').count({ count: '*' }).first()).count), 0);

      const link = JSON.parse(fs.readFileSync(path.join(pcDir, 'cloud-link.json'), 'utf8'));
      assert.equal(link.pharmacy.code, 'sunyani');
      assert.ok(link.pushedSeq > 0);
      const cloudState = await conn('sync_devices').where('device_id', cloudDevice.device_id).first();
      assert.equal(Number(cloudState.last_seq), link.pushedSeq);
      // The cloud knows the PC's branches from the join: it leaves their sales, stock and cash to it
      assert.deepEqual(JSON.parse(cloudState.branch_ids), JSON.parse(cloudDevice.branch_ids));
      assert.ok(JSON.parse(cloudState.branch_ids).length >= 1);

      // A change made on the cloud comes down at the next sync (step 4)
      await conn('customers').where('id', onCloud.id).update({ full_name: 'Yaw Asante Snr', updated_at: new Date().toISOString() });
      let renamed = null;
      for (let attempt = 0; attempt < 20 && renamed !== 'Yaw Asante Snr'; attempt += 1) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
        const synced = await pc.request('POST', '/cloud/sync', { token });
        assert.equal(synced.status, 200, JSON.stringify(synced.body));
        renamed = (await pc.request('GET', `/customers/${onCloud.id}`, { token })).body.data?.full_name;
      }
      assert.equal(renamed, 'Yaw Asante Snr');
      const fetchedOverview = (await pc.request('GET', '/cloud', { token })).body.data;
      assert.ok(fetchedOverview.sync.lastFetchAt);
      assert.equal(fetchedOverview.waitingChanges, 0, 'what came down is not sent back');

      // A product made on the PC is saved by the cloud first, then fetched
      // back before the PC answers (step 4, second part)
      const product = await pc.request('POST', '/products', {
        token,
        body: { name: 'Cloud First Paracetamol', unit_of_measure: 'Tablets', packs: [{ name: 'Strip', size: 10 }] },
      });
      assert.equal(product.status, 201, JSON.stringify(product.body));
      const productId = product.body.data.id;
      assert.equal((await conn('products').where('id', productId).first())?.name, 'Cloud First Paracetamol');
      const productEntry = await conn('sync_outbox').where({ table_name: 'products', row_key: JSON.stringify([productId]) }).first();
      assert.equal(productEntry.origin, null, 'saved by the cloud, so it comes down to the PC too');
      // Here at once, unless a long save elsewhere on the server held the
      // cloud's changes back (the answer says so): then with the next syncs
      let back = await pc.request('GET', `/products/${productId}`, { token });
      for (let attempt = 0; attempt < 20 && back.status !== 200 && product.body.notice; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await pc.request('POST', '/cloud/sync', { token });
        back = await pc.request('GET', `/products/${productId}`, { token });
      }
      assert.equal(back.status, 200, JSON.stringify(back.body));
      assert.deepEqual(back.body.data.packs.map((pack) => pack.size), [10]);
      assert.equal((await pc.request('GET', '/cloud/lock', { token })).body.data.throughCloud, true);
      await pc.shutdown();
      assert.ok(!fs.readFileSync(path.join(pcDir, 'pharmacy.db')).includes(Buffer.from(link.token)));
      // The data and the link agree on what the cloud has
      assert.deepEqual(queryFile(path.join(pcDir, 'pharmacy.db'), 'SELECT join_id, pushed_seq FROM sync_state'), [
        { join_id: link.joinId, pushed_seq: link.pushedSeq },
      ]);
      assert.ok(queryFile(path.join(pcDir, 'pharmacy.db'), 'SELECT pull_cursor FROM sync_state')[0].pull_cursor, 'how far it has the cloud\'s changes');
      assert.deepEqual(queryFile(path.join(pcDir, 'pharmacy.db'), "SELECT seq FROM sync_outbox WHERE table_name IN ('customers', 'products', 'product_packs')"), []);
    } finally {
      await pc.kill();
    }
  });
});
