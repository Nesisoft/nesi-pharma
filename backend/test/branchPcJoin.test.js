/**
 * A real new PC (src/index.js in a child process, an empty SQLite data
 * folder) joining a pharmacy on the real cloud as a branch's PC, through the
 * first-run wizard's routes (cloud phase 3 step 5; services/branchPcSetup.js
 * on the PC, services/branchJoin.js and services/firstCopy.js on the cloud):
 * the code an administrator makes on the cloud, the copy saved on the PC,
 * signing in there with the usual account, the licence activated there, every
 * write going to the PC's branch and up to the cloud as that PC's, and the
 * cloud's changes coming down from where the copy ended.
 * branchPcSetup.test.js tries the PC's side against a stand-in cloud.
 *
 * The cloud server runs on PostgreSQL only (npm run test:postgres).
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
import { licenceToken, FULL_PLAN, TEST_KID, TEST_PUBLIC_KEY } from './licenceSigning.js';
import { spawnBackend } from './backendProcess.js';
import { deviceIdOf, queryFile } from './backupFixtures.js';

// The cloud's settings before the backend loads (in before(), below)
const DIR = testsRunOnPostgres() ? fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-branch-pc-join-')) : null;
if (DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  process.env.DATA_DIR = path.join(DIR, 'cloud');
  fs.mkdirSync(process.env.DATA_DIR);
}

const PASSWORD = 'Delta-password-1';
const MAIN_PC = 'delta-main-pc-0001';
const LICENCE_KEY = 'DELT-AMAI-NPCK-EY00-0001';

describe("A new PC joining as a branch's PC from its first-run wizard", { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let backend;
  let directory;
  let pharmacies;
  let server;
  let root;
  let pharmacy;
  const ids = {};

  const conn = () => pharmacies.databaseFor(pharmacy);

  async function call(method, route, { token, body } = {}) {
    const headers = { 'content-type': 'application/json', 'x-pharmacy-code': 'delta' };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(`${root}/api/v1${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  // The pharmacy delta: Main (its main PC writes for it) and Accra (no PC yet,
  // worked on from the cloud's pages so far)
  async function makePharmacy() {
    const url = await createPostgresTestDatabase();
    const databaseName = new URL(url).pathname.slice(1);
    const { generateId, now } = backend.helpers;
    const db = pharmacies.databaseFor({ database_name: databaseName });
    await db.migrate.latest();
    const stamp = now();
    ids.org = generateId();
    await db('organizations').insert({ id: ids.org, name: 'Delta Pharmacy', created_at: stamp, updated_at: stamp });
    for (const [name, code] of [
      ['Main', 'MAI'],
      ['Accra', 'ACC'],
    ]) {
      ids[name] = generateId();
      await db('branches').insert({ id: ids[name], organization_id: ids.org, name, code, is_active: 1, is_main: name === 'Main' ? 1 : 0, created_at: stamp });
    }
    for (const [username, role, branch] of [
      ['admin', 'admin', 'Main'],
      ['esi', 'cashier', 'Accra'],
    ]) {
      ids[username] = generateId();
      await db('users').insert({
        id: ids[username],
        organization_id: ids.org,
        branch_id: ids[branch],
        username,
        password_hash: await bcrypt.hash(PASSWORD, 4),
        full_name: username,
        role,
        is_active: 1,
        created_at: stamp,
        updated_at: stamp,
      });
    }
    await db('licenses').insert({
      id: generateId(),
      organization_id: ids.org,
      license_key: LICENCE_KEY,
      tier: 'enterprise',
      plan_code: 'enterprise',
      status: 'active',
      activated_at: stamp,
      features: JSON.stringify(FULL_PLAN),
      limits: '{}',
      licence_token: licenceToken({ licenseKey: LICENCE_KEY, deviceId: MAIN_PC, plan: 'enterprise', tier: 'ENTERPRISE', features: FULL_PLAN }),
      created_at: stamp,
      updated_at: stamp,
    });
    await db('system_settings').insert({ id: generateId(), organization_id: ids.org, setting_key: 'currency', setting_value: 'GHS', setting_type: 'string', created_at: stamp, updated_at: stamp });
    ids.product = generateId();
    await db('products').insert({ id: ids.product, organization_id: ids.org, name: 'Amoxicillin 250mg', is_active: 1, created_at: stamp, updated_at: stamp });
    for (const branch of ['Main', 'Accra']) {
      await db('inventory').insert({
        id: generateId(),
        branch_id: ids[branch],
        product_id: ids.product,
        batch_number: `B-${branch}`,
        expiry_date: '2028-03-31',
        quantity_in_stock: 30,
        cost_price: 200,
        selling_price: 350,
        is_active: 1,
        created_at: stamp,
        updated_at: stamp,
      });
    }
    await db('document_counters').insert({ document_type: 'sale:ACC', scope_id: ids.Accra, year: 2026, last_number: 12, updated_at: stamp });

    const row = await directory.addPharmacy({ code: 'delta', name: 'Delta Pharmacy', organizationId: ids.org, databaseName });
    const { addDevice } = await import('../src/db/directory/devices.js');
    await addDevice(directory.openDirectory(), { pharmacyId: row.id, deviceId: MAIN_PC, name: 'MAIN-DESK', branchIds: [ids.Main] });
    await (await import('../src/sync/branchPcs.js')).keepDeviceBranches(db, { deviceId: MAIN_PC, branchIds: [ids.Main] });
    return row;
  }

  before(async () => {
    backend = {
      database: await import('../src/config/database.js'),
      helpers: await import('../src/utils/helpers.js'),
      cloud: await import('../src/cloud.js'),
    };
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    await directory.migrateDirectory();
    pharmacy = await makePharmacy();
    server = await new Promise((resolve) => {
      const listening = backend.cloud.createCloudApp({ webDir: null }).listen(0, '127.0.0.1', () => resolve(listening));
    });
    root = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (backend) await backend.database.closeConnections();
    if (DIR) fs.rmSync(DIR, { recursive: true, force: true });
  });

  it("joins with the cloud's code, saves its data, and works and syncs as Accra's PC", async () => {
    // On the cloud: an administrator makes the code for Accra's PC
    const admin = await call('POST', '/auth/login', { body: { username: 'admin', password: PASSWORD } });
    assert.equal(admin.status, 200, JSON.stringify(admin.body));
    const made = await call('POST', `/branches/${ids.Accra}/pc-code`, { token: admin.body.data.token, body: {} });
    assert.equal(made.status, 201, JSON.stringify(made.body));

    // A new PC: nothing set up yet
    const pcDir = path.join(DIR, 'accra-pc');
    fs.mkdirSync(pcDir);
    const pc = spawnBackend(pcDir, { logLevel: 'warn', env: { ADUROFIE_CLOUD_URL: root } });
    try {
      await pc.ready;
      assert.equal((await pc.request('GET', '/setup/status')).body.data.status, 'UNINITIALIZED');
      assert.deepEqual((await pc.request('GET', '/setup/cloud')).body.data, { available: true, pending: null });

      const checked = await pc.request('POST', '/setup/cloud/check', { body: { pharmacyCode: 'delta', code: made.body.data.code } });
      assert.equal(checked.status, 200, JSON.stringify(checked.body));
      assert.deepEqual(checked.body.data.branch, { id: ids.Accra, name: 'Accra', code: 'ACC' });

      const joined = await pc.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'delta', code: made.body.data.code } });
      assert.equal(joined.status, 200, JSON.stringify(joined.body));
      assert.equal((await pc.request('GET', '/setup/status')).body.data.status, 'READY');

      // The cloud now leaves Accra's stock to its PC
      const [device] = await directory.openDirectory()('devices').where({ pharmacy_id: pharmacy.id, name: os.hostname().slice(0, 100) }).whereNot('device_id', MAIN_PC);
      assert.deepEqual(JSON.parse(device.branch_ids), [ids.Accra]);
      assert.equal(device.device_id, deviceIdOf(pcDir));
      assert.ok(await conn()('sync_devices').where('device_id', device.device_id).first());

      // The usual accounts sign in on the PC; its data is Accra's
      const esi = await pc.signIn('esi', PASSWORD);
      const stock = await pc.request('GET', '/inventory?limit=100', { token: esi });
      assert.equal(stock.status, 200, JSON.stringify(stock.body));
      assert.deepEqual(stock.body.data.map((batch) => batch.batch_number), ['B-Accra']);

      // The pharmacy's licence, activated on this PC (owner's decision)
      const owner = await pc.signIn('admin', PASSWORD);
      const stored = await pc.request('POST', '/licenses/store', {
        token: owner,
        body: {
          license_key: LICENCE_KEY,
          licence_token: licenceToken({ licenseKey: LICENCE_KEY, deviceId: deviceIdOf(pcDir), plan: 'enterprise', tier: 'ENTERPRISE', features: FULL_PLAN }),
        },
      });
      assert.equal(stored.status, 201, JSON.stringify(stored.body));

      // The admin's own branch is Main, but here every write is Accra's
      const refused = await pc.request('POST', '/inventory', {
        token: owner,
        body: { product_id: ids.product, batch_number: 'B-ACC-2', quantity: 10, cost_price: 2, selling_price: 3.5, expiry_date: '2028-06-30', branch_id: ids.Main },
      });
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(refused.body.error.code, 'BRANCH_FORBIDDEN');
      const added = await pc.request('POST', '/inventory', {
        token: owner,
        body: { product_id: ids.product, batch_number: 'B-ACC-2', quantity: 10, cost_price: 2, selling_price: 3.5, expiry_date: '2028-06-30' },
      });
      assert.equal(added.status, 201, JSON.stringify(added.body));

      // Sent up as this PC's change, in Accra; a change on the cloud comes
      // down from where the copy ended
      await conn()('products').where('id', ids.product).update({ name: 'Amoxicillin 250mg capsules', updated_at: new Date().toISOString() });
      let onCloud = null;
      let renamed = null;
      for (let attempt = 0; attempt < 40 && !(onCloud && renamed === 'Amoxicillin 250mg capsules'); attempt += 1) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
        const synced = await pc.request('POST', '/cloud/sync', { token: owner });
        assert.equal(synced.status, 200, JSON.stringify(synced.body));
        onCloud = await conn()('inventory').where('batch_number', 'B-ACC-2').first();
        renamed = (await pc.request('GET', `/products/${ids.product}`, { token: owner })).body.data?.name;
      }
      assert.equal(onCloud?.branch_id, ids.Accra);
      assert.equal(renamed, 'Amoxicillin 250mg capsules');
      const entry = await conn()('sync_outbox').where({ table_name: 'inventory', row_key: JSON.stringify([onCloud.id]) }).first();
      assert.equal(entry.origin, device.device_id);
      const overview = (await pc.request('GET', '/cloud', { token: owner })).body.data;
      assert.equal(overview.state, 'joined');
      assert.equal(overview.sync.refusedTotal, 0, JSON.stringify(await conn()('sync_refusals').select('table_name', 'op', 'reason', 'message', 'row_data')));
      assert.equal(overview.sync.stopped, null);

      // The PC's next sale number follows the cloud's counter
      await pc.shutdown();
      assert.deepEqual(queryFile(path.join(pcDir, 'pharmacy.db'), "SELECT last_number FROM document_counters WHERE document_type = 'sale:ACC'"), [{ last_number: 12 }]);
      const link = JSON.parse(fs.readFileSync(path.join(pcDir, 'cloud-link.json'), 'utf8'));
      assert.equal(link.kind, 'branch');
      assert.ok(!fs.existsSync(path.join(pcDir, 'branch-join.json')));
      assert.ok(!fs.readFileSync(path.join(pcDir, 'pharmacy.db')).includes(Buffer.from(link.token)));
    } finally {
      await pc.kill();
    }
  });
});
