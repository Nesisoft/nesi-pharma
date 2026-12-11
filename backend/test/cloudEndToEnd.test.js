/**
 * The whole cloud, end to end (roadmap section 8, phase 5 step 4): the real
 * cloud server (in this process, on PostgreSQL) and two real PCs (src/index.js
 * in child processes, each with its own SQLite data folder), used as a
 * pharmacy uses them:
 *
 * 1. the main PC joins with an invite from Adurofie;
 * 2. the administrator adds a branch on the cloud, and that branch's new PC
 *    joins from its first-run wizard with a PC code;
 * 3. each PC's sales go up, in its own branch;
 * 4. a customer made at one branch and a product made on the cloud's pages
 *    come down to the PCs;
 * 5. a product changed on a PC is saved on the cloud first and reaches the
 *    other PC;
 * 6. a product photo goes from one PC, through the cloud, to the other;
 * 7. the cloud's Branches report shows each branch, its sales and its PC;
 * 8. a PC restored from a backup stops, then takes the cloud's copy and
 *    syncs again;
 * 9. support frees the main PC, which then joins again with a PC code as
 *    its branch's PC.
 *
 * The other tests try each part alone, mostly against a stand-in; this one
 * checks they work together. Each step builds on the ones before: once one
 * fails, the rest are skipped. PostgreSQL only (npm run test:postgres).
 */
// The harness first: NODE_ENV=test, this file's own PostgreSQL database
import './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { testsRunOnPostgres, postgresOnly } from './postgresTestDatabase.js';
import { makeTempDir, removeDir, editFile, deviceIdOf, BACKUP_LICENCE_KEY } from './backupFixtures.js';
import { buildLicensedPharmacy, spawnBackend } from './backendProcess.js';
import { licenceToken, TEST_KID, TEST_PUBLIC_KEY } from './licenceSigning.js';

// The cloud's settings before the backend loads (in before(), below)
const DIR = testsRunOnPostgres() ? makeTempDir('adurofie-cloud-end-to-end-') : null;
if (DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  process.env.DATA_DIR = path.join(DIR, 'cloud');
  fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
}

const CODE = 'elmina';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
// A picture the app takes: PNG's first bytes, then anything
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(400)]);

describe('The whole cloud, end to end', { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let directory;
  let pharmacies;
  let server;
  let root;
  // What the steps share
  const s = {};
  const pcs = [];

  // Each step needs the ones before it
  let failed = null;
  const step = (name, fn) =>
    it(name, async (t) => {
      if (failed) {
        t.skip(`an earlier step failed: ${failed}`);
        return;
      }
      try {
        await fn();
      } catch (error) {
        failed = name;
        throw error;
      }
    });

  // The cloud's own pages and API, signed in to this pharmacy
  async function onCloud(method, route, { body, token = s.cloudToken } = {}) {
    const headers = { 'content-type': 'application/json', 'x-pharmacy-code': CODE };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(`${root}/api/v1${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  const conn = () => pharmacies.databaseFor(s.row);
  const devices = () => directory.openDirectory()('devices').where('pharmacy_id', s.row.id);

  async function startPc(dir) {
    const pc = spawnBackend(dir, { logLevel: 'warn', env: { ADUROFIE_CLOUD_URL: root } });
    pcs.push(pc);
    await pc.ready;
    return pc;
  }

  const ok = (answer, status = 200) => {
    assert.equal(answer.status, status, JSON.stringify(answer.body));
    return answer.body.data;
  };

  // Sync Now (the PC's timer would too, within seconds) until `done` says so
  async function syncUntil(pc, token, done, what) {
    let last = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (attempt) await wait(250);
      last = await pc.request('POST', '/cloud/sync', { token });
      if (await done()) return last.body.data;
    }
    assert.fail(`${what}: not after 40 syncs (last: ${JSON.stringify(last?.body)})`);
  }

  async function sell(pc, token, productId, batchNumber, quantity) {
    const sale = ok(
      await pc.request('POST', '/sales', {
        token,
        body: { payment_method: 'Cash', items: [{ product_id: productId, batch_number: batchNumber, quantity }] },
      }),
      201
    );
    return sale.sale_number;
  }

  const saleOnCloud = (saleNumber) => conn()('sales').where('sale_number', saleNumber).first();
  const stockOnCloud = async (batchNumber) => Number((await conn()('inventory').where('batch_number', batchNumber).first())?.quantity_in_stock);
  const salesOn = async (pc, token) => ok(await pc.request('GET', '/sales?limit=100&status=all', { token })).map((sale) => sale.sale_number).sort();
  const nameOn = async (pc, token, productId) => (await pc.request('GET', `/products/${productId}`, { token })).body.data?.name;

  before(async () => {
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    const { createCloudApp } = await import('../src/cloud.js');
    await directory.migrateDirectory();
    server = await new Promise((resolve) => {
      const listening = createCloudApp({ webDir: null }).listen(0, '127.0.0.1', () => resolve(listening));
    });
    root = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    for (const pc of pcs) await pc.kill();
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pharmacies) await pharmacies.closePharmacyDatabases();
    if (directory) {
      const directoryConn = directory.openDirectory();
      const names = await directoryConn.raw('SELECT datname FROM pg_database WHERE datname LIKE ?', [`${new URL(process.env.TEST_DATABASE_URL).pathname.slice(1)}\\_%`]);
      for (const { datname } of names.rows) await directoryConn.raw(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      await directory.closeDirectory();
    }
    removeDir(DIR);
  });

  step('1. the main PC joins with an invite from Adurofie', async () => {
    s.mainDir = path.join(DIR, 'main-pc');
    fs.mkdirSync(s.mainDir, { recursive: true });
    const file = path.join(s.mainDir, 'pharmacy.db');
    s.owner = await buildLicensedPharmacy(file, { name: 'Elmina Pharmacy', products: 2 });
    editFile(file, (c) => c.prepare('UPDATE branches SET code = ?').run('MAI'));

    s.main = await startPc(s.mainDir);
    s.mainToken = await s.main.signIn(s.owner.username, s.owner.password);
    const products = ok(await s.main.request('GET', '/products?limit=10', { token: s.mainToken }));
    [s.productA, s.productB] = products.map((product) => product.id);
    // Its stock, from before it joined
    ok(
      await s.main.request('POST', '/inventory', {
        token: s.mainToken,
        body: { product_id: s.productA, batch_number: 'MAI-A', quantity: 50, cost_price: 1, selling_price: 2, expiry_date: '2028-06-30' },
      }),
      201
    );

    const invites = await import('../src/db/directory/invites.js');
    const invite = await invites.createInvite({ pharmacyCode: CODE, name: 'Elmina Pharmacy' });
    assert.equal(ok(await s.main.request('POST', '/cloud/invite', { token: s.mainToken, body: { invite: invite.code } })).pharmacyCode, CODE);
    const joined = ok(await s.main.request('POST', '/cloud/join', { token: s.mainToken, body: { invite: invite.code } }));
    assert.equal(joined.state, 'joined');

    s.row = await directory.openDirectory()('pharmacies').where('code', CODE).first();
    const [device] = await devices();
    assert.equal(device.device_id, deviceIdOf(s.mainDir));
    s.mainBranchId = (await conn()('branches').where('code', 'MAI').first()).id;
    assert.deepEqual(JSON.parse(device.branch_ids), [s.mainBranchId]);
    s.mainDevice = device;
    assert.equal(await stockOnCloud('MAI-A'), 50, 'its data is the pharmacy on the cloud');
  });

  step("2. a branch added on the cloud gets its own PC, from the PC's first-run wizard", async () => {
    // On the cloud: the administrator signs in with the pharmacy code
    s.cloudToken = ok(await onCloud('POST', '/auth/login', { token: null, body: { username: s.owner.username, password: s.owner.password } })).token;
    s.temaBranchId = ok(await onCloud('POST', '/branches', { body: { name: 'Tema', code: 'TMA' } }), 201).id;
    ok(
      await onCloud('POST', '/inventory', {
        body: { product_id: s.productA, batch_number: 'TMA-A', quantity: 30, cost_price: 1, selling_price: 2, expiry_date: '2028-06-30', branch_id: s.temaBranchId },
      }),
      201
    );
    // A branch the main PC writes for can't get a PC of its own
    assert.equal((await onCloud('POST', `/branches/${s.mainBranchId}/pc-code`, { body: {} })).body.error?.code, 'BRANCH_HAS_PC');
    const made = ok(await onCloud('POST', `/branches/${s.temaBranchId}/pc-code`, { body: {} }), 201);

    // A new PC: nothing set up yet
    s.temaDir = path.join(DIR, 'tema-pc');
    fs.mkdirSync(s.temaDir, { recursive: true });
    s.tema = await startPc(s.temaDir);
    assert.equal(ok(await s.tema.request('GET', '/setup/status')).status, 'UNINITIALIZED');
    const checked = ok(await s.tema.request('POST', '/setup/cloud/check', { body: { pharmacyCode: CODE, code: made.code } }));
    assert.equal(checked.branch.name, 'Tema');
    ok(await s.tema.request('POST', '/setup/cloud/join', { body: { pharmacyCode: CODE, code: made.code } }));
    assert.equal(ok(await s.tema.request('GET', '/setup/status')).status, 'READY');

    // The usual account signs in there; the pharmacy's licence is activated there
    s.temaToken = await s.tema.signIn(s.owner.username, s.owner.password);
    ok(
      await s.tema.request('POST', '/licenses/store', {
        token: s.temaToken,
        body: { license_key: BACKUP_LICENCE_KEY, licence_token: licenceToken({ licenseKey: BACKUP_LICENCE_KEY, deviceId: deviceIdOf(s.temaDir) }) },
      }),
      201
    );
    const stock = ok(await s.tema.request('GET', '/inventory?limit=100', { token: s.temaToken }));
    assert.deepEqual(stock.map((batch) => batch.batch_number), ['TMA-A'], "only its own branch's stock");
    s.temaDevice = await devices().where('device_id', deviceIdOf(s.temaDir)).first();
    assert.deepEqual(JSON.parse(s.temaDevice.branch_ids), [s.temaBranchId]);
  });

  step("3. each PC's sales go up, in its own branch", async () => {
    s.mainSale = await sell(s.main, s.mainToken, s.productA, 'MAI-A', 2);
    s.temaSale = await sell(s.tema, s.temaToken, s.productA, 'TMA-A', 3);
    assert.match(s.mainSale, /^SL-MAI-/);
    assert.match(s.temaSale, /^SL-TMA-/);

    await syncUntil(s.main, s.mainToken, () => saleOnCloud(s.mainSale), "the main PC's sale on the cloud");
    await syncUntil(s.tema, s.temaToken, () => saleOnCloud(s.temaSale), "Tema's sale on the cloud");
    assert.equal((await saleOnCloud(s.mainSale)).branch_id, s.mainBranchId);
    assert.equal((await saleOnCloud(s.temaSale)).branch_id, s.temaBranchId);
    for (const [saleNumber, device] of [
      [s.mainSale, s.mainDevice],
      [s.temaSale, s.temaDevice],
    ]) {
      const sale = await saleOnCloud(saleNumber);
      const entry = await conn()('sync_outbox').where({ table_name: 'sales', row_key: JSON.stringify([sale.id]) }).first();
      assert.equal(entry.origin, device.device_id, `${saleNumber} came from its PC`);
    }
    assert.equal(await stockOnCloud('MAI-A'), 48);
    assert.equal(await stockOnCloud('TMA-A'), 27);
    assert.equal(Number((await conn()('sync_refusals').count({ count: '*' }).first()).count), 0);
  });

  step("4. a customer made at one branch, and a product made on the cloud's pages, come down to the PCs", async () => {
    s.customerId = ok(await s.tema.request('POST', '/customers', { token: s.temaToken, body: { full_name: 'Abena Owusu', phone: '0244000101' } }), 201).id;
    s.cloudProductId = ok(await onCloud('POST', '/products', { body: { name: 'Zinc 20mg', unit_of_measure: 'Tablets' } }), 201).id;

    await syncUntil(s.tema, s.temaToken, () => conn()('customers').where('id', s.customerId).first(), "Tema's customer on the cloud");
    const customerOnMain = async () => (await s.main.request('GET', `/customers/${s.customerId}`, { token: s.mainToken })).body.data?.full_name;
    await syncUntil(
      s.main,
      s.mainToken,
      async () => (await customerOnMain()) === 'Abena Owusu' && (await nameOn(s.main, s.mainToken, s.cloudProductId)) === 'Zinc 20mg',
      'the customer and the product on the main PC'
    );
    await syncUntil(s.tema, s.temaToken, async () => (await nameOn(s.tema, s.temaToken, s.cloudProductId)) === 'Zinc 20mg', 'the product on Tema');
  });

  step('5. a product changed on a PC is saved on the cloud first, then reaches the other PC', async () => {
    const before = ok(await s.main.request('GET', `/products/${s.productB}`, { token: s.mainToken }));
    const renamed = await s.main.request('PUT', `/products/${s.productB}`, { token: s.mainToken, body: { ...before, name: 'Vitamin C 1000mg' } });
    ok(renamed);
    // Saved by the cloud (no PC's origin), so it comes down to every PC
    assert.equal((await conn()('products').where('id', s.productB).first()).name, 'Vitamin C 1000mg');
    const entries = await conn()('sync_outbox').where({ table_name: 'products', row_key: JSON.stringify([s.productB]) }).orderBy('seq', 'desc');
    assert.equal(entries[0].origin, null);
    await syncUntil(s.main, s.mainToken, async () => (await nameOn(s.main, s.mainToken, s.productB)) === 'Vitamin C 1000mg', 'the new name on the main PC');
    await syncUntil(s.tema, s.temaToken, async () => (await nameOn(s.tema, s.temaToken, s.productB)) === 'Vitamin C 1000mg', 'the new name on Tema');
  });

  step('6. a product photo goes from one PC, through the cloud, to the other', async () => {
    const bytes = png();
    const name = sha256(bytes);
    const photo = ok(
      await s.main.request('POST', '/attachments', { token: s.mainToken, body: { entity_type: 'product', entity_id: s.productA, data: bytes.toString('base64') } }),
      201
    );
    assert.ok(photo.id);
    const fileIn = (dataDir) => path.join(dataDir, 'attachments', name.slice(0, 2), `${name}.png`);
    const onCloudFile = fileIn(path.join(process.env.DATA_DIR, 'pharmacies', CODE));
    await syncUntil(s.main, s.mainToken, () => fs.existsSync(onCloudFile), 'the photo on the cloud');
    assert.ok(fs.readFileSync(onCloudFile).equals(bytes));
    await syncUntil(s.tema, s.temaToken, () => fs.existsSync(fileIn(s.temaDir)), 'the photo on Tema');
    assert.ok(fs.readFileSync(fileIn(s.temaDir)).equals(bytes));
    const listed = ok(await s.tema.request('GET', `/attachments?entity_type=product&entity_id=${s.productA}`, { token: s.temaToken }));
    assert.deepEqual(listed.map((row) => row.id), [photo.id]);
  });

  step("7. the cloud's Branches report shows each branch, its sales and its PC", async () => {
    const report = ok(await onCloud('GET', '/reports/branches?period=today'));
    const byName = Object.fromEntries(report.branches.map((branch) => [branch.name, branch]));
    assert.deepEqual(Object.keys(byName).sort(), ['Main', 'Tema']);
    assert.equal(byName.Main.sales.transactions, 1);
    assert.equal(byName.Main.sales.grossSales, 4);
    assert.equal(byName.Tema.sales.transactions, 1);
    assert.equal(byName.Tema.sales.grossSales, 6);
    assert.equal(byName.Main.pcs.length, 1);
    assert.equal(byName.Tema.pcs.length, 1);
    assert.ok(byName.Tema.pcs[0].lastSeenAt, 'seen syncing');
  });

  step("8. a PC restored from a backup stops, takes the cloud's copy and syncs again", async () => {
    const backup = ok(await s.tema.request('POST', '/backups', { token: s.temaToken, body: {} }), 201);
    const backupFile = backup.backup?.path || backup.path;
    assert.ok(fs.existsSync(backupFile), JSON.stringify(backup));
    // A sale after the backup, sent to the cloud
    s.laterSale = await sell(s.tema, s.temaToken, s.productA, 'TMA-A', 1);
    await syncUntil(s.tema, s.temaToken, () => saleOnCloud(s.laterSale), 'the later sale on the cloud');

    // The backup put back while the app is closed, as the startup restore does
    await s.tema.shutdown();
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(path.join(s.temaDir, `pharmacy.db${suffix}`), { force: true });
    fs.copyFileSync(backupFile, path.join(s.temaDir, 'pharmacy.db'));
    s.tema = await startPc(s.temaDir);
    s.temaToken = await s.tema.signIn(s.owner.username, s.owner.password);
    assert.ok(!(await salesOn(s.tema, s.temaToken)).includes(s.laterSale), 'the backup is from before it');

    // It stops sending, and says so to the cloud
    const stopped = ok(await s.tema.request('POST', '/cloud/sync', { token: s.temaToken }));
    assert.equal(stopped.result.outcome, 'stopped', JSON.stringify(stopped.result));
    assert.equal(stopped.result.stopped.code, 'DATA_RESTORED');
    assert.equal((await devices().where('id', s.temaDevice.id).first()).stopped_code, 'DATA_RESTORED');

    // Settings > Cloud's Take the Cloud's Copy
    const taken = ok(await s.tema.request('POST', '/cloud/take-copy', { token: s.temaToken }));
    assert.match(taken.safetyCopy?.name || '', /pre-restore/);
    assert.equal(taken.overview.sync.stopped, null);
    assert.deepEqual(await salesOn(s.tema, s.temaToken), [s.temaSale, s.laterSale].sort(), "the cloud's sales are back");

    // Its next sale is numbered after them, and reaches the cloud
    const next = await sell(s.tema, s.temaToken, s.productA, 'TMA-A', 1);
    assert.ok(![s.temaSale, s.laterSale].includes(next) && next > s.laterSale, `${next} follows ${s.laterSale}`);
    await syncUntil(s.tema, s.temaToken, () => saleOnCloud(next), 'the sale after taking the copy on the cloud');
    assert.equal(await stockOnCloud('TMA-A'), 25);
    assert.equal((await devices().where('id', s.temaDevice.id).first()).stopped_code, null);
    assert.equal(Number((await conn()('sync_refusals').count({ count: '*' }).first()).count), 0);
  });

  step('9. support frees the main PC, which joins again with a PC code as its branch\'s PC', async () => {
    const { freePc } = await import('../src/services/freePc.js');
    const { pc } = await freePc(s.row, s.mainDevice.id, { by: 'support@adurofie.test' });
    assert.deepEqual(pc.branchIds, [s.mainBranchId]);

    const stopped = ok(await s.main.request('POST', '/cloud/sync', { token: s.mainToken }));
    assert.equal(stopped.result.outcome, 'stopped', JSON.stringify(stopped.result));
    assert.equal(stopped.result.stopped.code, 'DEVICE_NOT_LINKED');

    // Main has no PC now: the administrator makes a code for one
    const made = ok(await onCloud('POST', `/branches/${s.mainBranchId}/pc-code`, { body: {} }), 201);
    const checked = ok(await s.main.request('POST', '/cloud/join-again/check', { token: s.mainToken, body: { code: made.code.toLowerCase() } }));
    assert.equal(checked.branch.name, 'Main');
    const joined = ok(await s.main.request('POST', '/cloud/join-again', { token: s.mainToken, body: { code: made.code } }));
    assert.equal(joined.overview.state, 'joined');
    assert.equal(joined.overview.sync.stopped, null);

    // A branch's PC now: Main's records only, and its sales still go up
    const link = JSON.parse(fs.readFileSync(path.join(s.mainDir, 'cloud-link.json'), 'utf8'));
    assert.equal(link.kind, 'branch');
    assert.equal(link.branch.name, 'Main');
    const stock = ok(await s.main.request('GET', '/inventory?limit=100', { token: s.mainToken }));
    assert.deepEqual(stock.map((batch) => `${batch.batch_number}:${batch.quantity_in_stock}`), ['MAI-A:48']);
    const sale = await sell(s.main, s.mainToken, s.productA, 'MAI-A', 1);
    await syncUntil(s.main, s.mainToken, () => saleOnCloud(sale), "the main PC's sale after joining again");
    assert.equal(await stockOnCloud('MAI-A'), 47);

    const tokens = await devices().where('device_id', deviceIdOf(s.mainDir)).orderBy('created_at');
    assert.deepEqual(
      tokens.map((row) => [Boolean(row.revoked_at), JSON.parse(row.branch_ids)]),
      [
        [true, [s.mainBranchId]],
        [false, [s.mainBranchId]],
      ]
    );
    const audit = await conn()('audit_logs').where('entity_type', 'cloud').whereIn('action', ['join_again', 'take_copy']).orderBy('created_at').select('action', 'branch_id');
    assert.deepEqual(
      audit.map((row) => [row.action, row.branch_id]),
      [
        ['take_copy', s.temaBranchId],
        ['join_again', s.mainBranchId],
        ['take_copy', s.mainBranchId],
      ]
    );
  });
});
