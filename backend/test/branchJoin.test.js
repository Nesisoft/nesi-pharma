/**
 * A new branch's PC joining from the cloud, on the cloud server (roadmap
 * section 8, phase 3 step 5; services/branchJoin.js, services/firstCopy.js):
 * the code an administrator makes on the cloud's Settings > Branches, only
 * for a branch without a PC; checking it with the pharmacy code; joining,
 * after which the cloud leaves the branch's sales, stock and cash to the PC;
 * asking for the token again when the answer was lost; and the first copy
 * the PC starts from: the shared records, the branch's own records and
 * counters, and where its fetching goes on from, read once every page that
 * might still be saving the branch's records has ended.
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

// The cloud's settings before the backend loads (in before(), below)
const DATA_DIR = testsRunOnPostgres() ? fs.mkdtempSync(path.join(os.tmpdir(), 'adurofie-branch-join-')) : null;
if (DATA_DIR) {
  process.env.TEST_PHARMACY_DIRECTORY_URL = process.env.TEST_DATABASE_URL;
  process.env.DATA_DIR = DATA_DIR;
}

const HOUR = 60 * 60 * 1000;
const PASSWORD = 'Gamma-password-1';
const MAIN_PC = 'gamma-main-pc-0001';
const KUMASI_PC = 'kumasi-branch-pc-0001';
const TEMA_PC = 'tema-branch-pc-0002';

describe("A new branch's PC joining from the cloud", { skip: postgresOnly('the cloud server runs on PostgreSQL') }, () => {
  let backend;
  let directory;
  let pharmacies;
  let server;
  let baseUrl;
  let pharmacy;
  let adminToken;
  let cashierToken;
  const ids = {};

  const conn = () => pharmacies.databaseFor(pharmacy);

  async function call(method, route, { token, body, code = 'gamma' } = {}) {
    const headers = { 'content-type': 'application/json', 'x-pharmacy-code': code };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(baseUrl + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  async function join(route, body) {
    const response = await fetch(`${baseUrl}/join/branch${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }

  async function sync(route, token) {
    const response = await fetch(`${baseUrl}/sync${route}`, { headers: { authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json() };
  }

  /** The first copy: { status, records } (records: each line parsed), or the error answer */
  async function firstCopy(token) {
    const response = await fetch(`${baseUrl}/sync/first-copy`, { headers: { authorization: `Bearer ${token}` } });
    if (response.status !== 200) return { status: response.status, body: await response.json() };
    assert.equal(response.headers.get('content-encoding'), 'gzip');
    const text = await response.text();
    return { status: 200, records: text.split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
  }

  const rowsOf = (records, table) => records.filter((record) => record.type === 'rows' && record.table === table).flatMap((record) => record.rows);
  const makeCode = (branchId, token = adminToken) => call('POST', `/branches/${branchId}/pc-code`, { token, body: {} });

  // One pharmacy (code gamma) with four branches: Main (the main PC writes for
  // it), Kumasi and Tema (no PC), Tamale (no code) and Old (switched off)
  async function makePharmacy() {
    const url = await createPostgresTestDatabase();
    const databaseName = new URL(url).pathname.slice(1);
    const { generateId, now } = backend.helpers;
    const db = pharmacies.databaseFor({ database_name: databaseName });
    await db.migrate.latest();
    const stamp = now();
    ids.org = generateId();
    await db('organizations').insert({ id: ids.org, name: 'Gamma Pharmacy', created_at: stamp, updated_at: stamp });
    for (const [name, code, active] of [
      ['Main', 'MAI', 1],
      ['Kumasi', 'KSI', 1],
      ['Tema', 'TMA', 1],
      ['Tamale', null, 1],
      ['Old', 'OLD', 0],
    ]) {
      ids[name] = generateId();
      await db('branches').insert({ id: ids[name], organization_id: ids.org, name, code, is_active: active, is_main: name === 'Main' ? 1 : 0, created_at: stamp });
    }
    const user = async (username, role, branch) => {
      const id = generateId();
      await db('users').insert({
        id,
        organization_id: ids.org,
        branch_id: ids[branch],
        username,
        password_hash: await bcrypt.hash(PASSWORD, 4),
        full_name: username,
        role,
        failed_sign_ins: 2,
        created_at: stamp,
        updated_at: stamp,
      });
      return id;
    };
    ids.admin = await user('admin', 'admin', 'Main');
    ids.cashier = await user('kofi', 'cashier', 'Kumasi');

    // The main PC's licence (Cloud Sync in its plan) and its own settings row
    const key = 'GAMM-AMAI-NPCK-EY00-0001';
    await db('licenses').insert({
      id: generateId(),
      organization_id: ids.org,
      license_key: key,
      tier: 'enterprise',
      plan_code: 'enterprise',
      status: 'active',
      activated_at: stamp,
      features: JSON.stringify(FULL_PLAN),
      limits: '{}',
      licence_token: licenceToken({ licenseKey: key, deviceId: MAIN_PC, plan: 'enterprise', tier: 'ENTERPRISE', features: FULL_PLAN }),
      created_at: stamp,
      updated_at: stamp,
    });
    for (const [settingKey, value] of [
      ['currency', 'GHS'],
      ['feature_config', '{}'],
    ]) {
      await db('system_settings').insert({ id: generateId(), organization_id: ids.org, setting_key: settingKey, setting_value: value, setting_type: 'string', created_at: stamp, updated_at: stamp });
    }

    // Shared records, and each branch's stock and a sale (as pms-migrate
    // copies them: no record of changes)
    ids.product = generateId();
    await db('products').insert({ id: ids.product, organization_id: ids.org, name: 'Paracetamol 500mg', is_active: 1, created_at: stamp, updated_at: stamp });
    ids.customer = generateId();
    await db('customers').insert({ id: ids.customer, organization_id: ids.org, full_name: 'Ama Mensah', created_at: stamp, updated_at: stamp });
    for (const branch of ['Main', 'Kumasi']) {
      ids[`${branch}Batch`] = generateId();
      await db('inventory').insert({
        id: ids[`${branch}Batch`],
        branch_id: ids[branch],
        product_id: ids.product,
        batch_number: `B-${branch}`,
        quantity_in_stock: 40,
        cost_price: 100,
        selling_price: 150,
        created_at: stamp,
        updated_at: stamp,
      });
      ids[`${branch}Sale`] = generateId();
      await db('sales').insert({
        id: ids[`${branch}Sale`],
        branch_id: ids[branch],
        sale_number: `SL-${branch === 'Main' ? 'MAI' : 'KSI'}-2026-0007`,
        sale_date: stamp,
        subtotal: 300,
        total_amount: 300,
        payment_method: 'cash',
        created_by: ids.admin,
        created_at: stamp,
        updated_at: stamp,
      });
      ids[`${branch}Line`] = generateId();
      await db('sale_items').insert({
        id: ids[`${branch}Line`],
        sale_id: ids[`${branch}Sale`],
        product_id: ids.product,
        batch_number: `B-${branch}`,
        quantity: 2,
        unit_price: 150,
        subtotal: 300,
        created_at: stamp,
      });
    }
    // Counters: Kumasi's own, the pharmacy's carrying KSI or MAI, and recalls
    // (numbered by the cloud only)
    for (const [type, scope, last] of [
      ['sale:KSI', ids.Kumasi, 9],
      ['sale:MAI', ids.Main, 7],
      ['purchase_order:KSI', ids.org, 3],
      ['purchase_order:MAI', ids.org, 5],
      ['recall:KSI', ids.org, 2],
    ]) {
      await db('document_counters').insert({ document_type: type, scope_id: scope, year: 2026, last_number: last, updated_at: stamp });
    }

    const row = await directory.addPharmacy({ code: 'gamma', name: 'Gamma Pharmacy', organizationId: ids.org, databaseName });
    // The main PC, which joined with an invite and writes for Main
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
      schema: await import('../src/sync/schemaVersion.js'),
    };
    (await import('../src/services/licenceToken.js')).trustLicencePublicKeysForTests({ [TEST_KID]: TEST_PUBLIC_KEY });
    directory = await import('../src/db/directory/directory.js');
    pharmacies = await import('../src/db/pharmacyDatabases.js');
    await directory.migrateDirectory();
    pharmacy = await makePharmacy();
    server = await new Promise((resolve) => {
      const listening = backend.cloud.createCloudApp({ webDir: null }).listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
    const admin = await call('POST', '/auth/login', { body: { username: 'admin', password: PASSWORD } });
    assert.equal(admin.status, 200, JSON.stringify(admin.body));
    adminToken = admin.body.data.token;
    const cashier = await call('POST', '/auth/login', { body: { username: 'kofi', password: PASSWORD } });
    assert.equal(cashier.status, 200, JSON.stringify(cashier.body));
    cashierToken = cashier.body.data.token;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (backend) await backend.database.closeConnections();
    if (DATA_DIR) fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  let kumasiCode;
  let kumasiToken;

  it('makes a code only for an active branch with a code and no PC, for administrators', async () => {
    assert.equal((await makeCode(ids.Kumasi, cashierToken)).status, 403);
    const noCode = await makeCode(ids.Tamale);
    assert.equal(noCode.status, 400);
    assert.equal(noCode.body.error.code, 'BRANCH_CODE_REQUIRED');
    assert.equal((await makeCode(ids.Old)).body.error.code, 'BRANCH_INACTIVE');
    // The main PC writes for Main: moving a branch to another PC is later
    const taken = await makeCode(ids.Main);
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.code, 'BRANCH_HAS_PC');
    assert.match(taken.body.error.message, /MAIN-DESK/);
    assert.equal((await makeCode('no-such-branch')).status, 404);

    const first = await makeCode(ids.Kumasi);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.match(first.body.data.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    assert.equal(first.body.data.pharmacyCode, 'gamma');
    assert.deepEqual(first.body.data.branch, { id: ids.Kumasi, name: 'Kumasi', code: 'KSI' });
    const lasts = new Date(first.body.data.expiresAt).getTime() - Date.now();
    assert.ok(lasts > 23.9 * HOUR && lasts <= 24 * HOUR, String(lasts));
    const kept = await directory.openDirectory()('branch_codes').where('branch_id', ids.Kumasi);
    assert.equal(kept.length, 1);
    assert.ok(!JSON.stringify(kept).includes(first.body.data.code.replace(/-/g, '')), 'the code itself is never kept');
    assert.equal(kept[0].made_by, ids.admin);
    assert.ok(await conn()('audit_logs').where({ action: 'pc_code_made', entity_id: ids.Kumasi }).first());

    // A new code replaces it
    const second = await makeCode(ids.Kumasi);
    assert.equal(second.status, 201);
    const old = await join('/check', { pharmacyCode: 'gamma', code: first.body.data.code, deviceId: KUMASI_PC });
    assert.equal(old.status, 410);
    assert.equal(old.body.error.code, 'BRANCH_CODE_EXPIRED');
    kumasiCode = second.body.data.code;

    // The Branches tab's list: Main's PC, Kumasi's open code
    const list = await call('GET', '/branches/pcs', { token: adminToken });
    assert.equal(list.status, 200);
    const of = (id) => list.body.data.find((info) => info.branchId === id);
    assert.deepEqual(of(ids.Main).pcs.map((pc) => [pc.name, pc.branchCount]), [['MAIN-DESK', 1]]);
    assert.equal(of(ids.Kumasi).pcs.length, 0);
    assert.equal(of(ids.Kumasi).codeExpiresAt, second.body.data.expiresAt);
    assert.equal(of(ids.Tema).codeExpiresAt, null);
    assert.equal((await call('GET', '/branches/pcs', { token: cashierToken })).status, 403);
  });

  it('checks a code with its pharmacy code before anything changes', async () => {
    for (const [pharmacyCode, code] of [
      ['alpha', kumasiCode],
      ['gamma', 'ABCD-EFGH-JKMN-PQRS'],
      ['gamma', 'not a code'],
    ]) {
      const refused = await join('/check', { pharmacyCode, code, deviceId: KUMASI_PC });
      assert.equal(refused.status, 404, `${pharmacyCode} ${code}`);
      assert.equal(refused.body.error.code, 'BRANCH_CODE_NOT_FOUND');
    }
    assert.equal((await join('/check', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: 'x' })).status, 400);
    const checked = await join('/check', { pharmacyCode: ' Gamma ', code: kumasiCode.toLowerCase(), deviceId: KUMASI_PC });
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    assert.deepEqual(checked.body.data.pharmacy, { code: 'gamma', name: 'Gamma Pharmacy' });
    assert.deepEqual(checked.body.data.branch, { id: ids.Kumasi, name: 'Kumasi', code: 'KSI' });
    assert.equal(checked.body.data.joined, false);
    assert.equal(await conn()('sync_devices').where('device_id', KUMASI_PC).first(), undefined);
  });

  it("joins: the branch's sales, stock and cash are its PC's from then on, and its token opens sync", async () => {
    const schema = backend.schema.lastMigrationName();
    const newer = await join('', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: KUMASI_PC, name: 'KUMASI-PC', schema: '999_from_the_future.js' });
    assert.equal(newer.status, 409);
    assert.equal(newer.body.error.code, 'CLOUD_NEEDS_UPDATE');

    const joined = await join('', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: KUMASI_PC, name: 'KUMASI-PC', schema });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    assert.deepEqual(joined.body.data.branch, { id: ids.Kumasi, name: 'Kumasi', code: 'KSI' });
    assert.deepEqual(joined.body.data.device.branchIds, [ids.Kumasi]);
    const lost = joined.body.data.token;

    // The cloud's guards now leave Kumasi's records to the PC
    assert.deepEqual(JSON.parse((await conn()('sync_devices').where('device_id', KUMASI_PC).first()).branch_ids), [ids.Kumasi]);
    await assert.rejects(conn()('inventory').where('id', ids.KumasiBatch).update({ quantity_in_stock: 39 }), /BRANCH_HAS_PC/);
    assert.ok(await conn()('audit_logs').where({ action: 'pc_joined', entity_id: ids.Kumasi }).first());

    // Used once; no second PC for the branch
    const again = await join('', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: TEMA_PC, name: 'OTHER', schema });
    assert.equal(again.body.error.code, 'BRANCH_CODE_USED');
    const another = await makeCode(ids.Kumasi);
    assert.equal(another.body.error.code, 'BRANCH_HAS_PC');
    assert.match(another.body.error.message, /KUMASI-PC/);

    // The answer never arrived: the same code gives this PC a new token
    assert.equal((await join('/check', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: KUMASI_PC })).body.data.joined, true);
    assert.equal((await join('/again', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: TEMA_PC })).status, 409);
    const renewed = await join('/again', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: KUMASI_PC, name: 'KUMASI-PC' });
    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
    kumasiToken = renewed.body.data.token;
    assert.equal((await sync('/hello', lost)).status, 401);
    const hello = await sync('/hello', kumasiToken);
    assert.equal(hello.status, 200);
    assert.deepEqual(hello.body.data.device.branchIds, [ids.Kumasi]);
    // Once its token is used, the code can't make another
    const late = await join('/again', { pharmacyCode: 'gamma', code: kumasiCode, deviceId: KUMASI_PC });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'BRANCH_CODE_USED');

    const list = await call('GET', '/branches/pcs', { token: adminToken });
    const kumasi = list.body.data.find((info) => info.branchId === ids.Kumasi);
    assert.deepEqual(kumasi.pcs.map((pc) => pc.name), ['KUMASI-PC']);
    assert.equal(kumasi.codeExpiresAt, null);
  });

  let copyCursor;

  it("sends the first copy: the shared records, the branch's own records and counters, and where fetching goes on", async () => {
    const copy = await firstCopy(kumasiToken);
    assert.equal(copy.status, 200, JSON.stringify(copy.body));
    const [start] = copy.records;
    const end = copy.records[copy.records.length - 1];
    assert.equal(start.type, 'start');
    assert.equal(start.schema, backend.schema.lastMigrationName());
    assert.deepEqual(start.branchIds, [ids.Kumasi]);
    assert.deepEqual(start.pharmacy, { code: 'gamma', name: 'Gamma Pharmacy' });
    assert.equal(start.organizationId, ids.org);
    assert.match(start.cursor, /^(\d+:\d+)?$/);
    assert.equal(start.lastSeq, 0, 'none of its changes taken yet');
    assert.equal(end.type, 'end');
    copyCursor = start.cursor;

    // Shared records: every row, less each PC's own settings and columns
    assert.deepEqual(rowsOf(copy.records, 'products').map((row) => row.id), [ids.product]);
    assert.deepEqual(rowsOf(copy.records, 'customers').map((row) => row.id), [ids.customer]);
    assert.equal(rowsOf(copy.records, 'branches').length, 5);
    const users = rowsOf(copy.records, 'users');
    assert.deepEqual(users.map((row) => row.username).sort(), ['admin', 'kofi']);
    assert.ok(users.every((row) => !('failed_sign_ins' in row) && row.password_hash));
    assert.deepEqual(rowsOf(copy.records, 'system_settings').map((row) => row.setting_key), ['currency']);
    assert.ok(copy.records.every((record) => record.type !== 'rows' || record.rows.every((row) => !('rowid' in row))));
    assert.equal(rowsOf(copy.records, 'licenses').length, 0);
    assert.equal(rowsOf(copy.records, 'sync_outbox').length, 0);

    // Kumasi's own records, never Main's
    assert.deepEqual(rowsOf(copy.records, 'inventory').map((row) => row.id), [ids.KumasiBatch]);
    assert.deepEqual(rowsOf(copy.records, 'sales').map((row) => row.id), [ids.KumasiSale]);
    assert.deepEqual(rowsOf(copy.records, 'sale_items').map((row) => row.id), [ids.KumasiLine]);
    assert.ok(rowsOf(copy.records, 'audit_logs').every((row) => row.branch_id === ids.Kumasi));
    assert.ok(rowsOf(copy.records, 'audit_logs').some((row) => row.action === 'pc_joined'));

    // Its counters: its own series and the pharmacy's carrying KSI
    const counters = rowsOf(copy.records, 'document_counters').map((row) => `${row.document_type} ${row.last_number}`).sort();
    assert.deepEqual(counters, ['purchase_order:KSI 3', 'sale:KSI 9']);

    // The end says what came, so the PC knows the copy is whole
    const rowLines = copy.records.filter((record) => record.type === 'rows');
    assert.equal(end.rows, rowLines.reduce((total, record) => total + record.rows.length, 0));
    assert.equal(end.counts.inventory, 1);
    assert.equal(end.counts.document_counters, 2);
  });

  it('starts fetching from where the copy ends', async () => {
    await conn()('products').where('id', ids.product).update({ name: 'Paracetamol 500mg tablets' });
    // Handed out once every older transaction on the server has ended (other
    // test files run beside this one)
    let product;
    for (const until = Date.now() + 15000; !product && Date.now() < until; ) {
      const pulled = await sync(`/pull?after=${encodeURIComponent(copyCursor)}`, kumasiToken);
      assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
      product = pulled.body.data.changes.find((change) => change.table === 'products' && change.key[0] === ids.product);
      if (!product) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(product?.row.name, 'Paracetamol 500mg tablets');
  });

  it("waits for a page that was still saving the branch's records when its PC joined", async () => {
    const made = await makeCode(ids.Tema);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const { generateId, now } = backend.helpers;
    const batchId = generateId();
    // A page saving Tema's stock: past the guard before the PC joined, not yet saved
    let release;
    const released = new Promise((resolve) => {
      release = resolve;
    });
    let inserted;
    const insertedYet = new Promise((resolve) => {
      inserted = resolve;
    });
    const page = conn().transaction(async (trx) => {
      await trx('inventory').insert({
        id: batchId,
        branch_id: ids.Tema,
        product_id: ids.product,
        batch_number: 'B-Tema',
        quantity_in_stock: 12,
        cost_price: 100,
        selling_price: 150,
        created_at: now(),
        updated_at: now(),
      });
      inserted();
      await released;
    });
    await insertedYet;
    const joined = await join('', { pharmacyCode: 'gamma', code: made.body.data.code, deviceId: TEMA_PC, name: 'TEMA-PC', schema: backend.schema.lastMigrationName() });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));

    let copied = false;
    const copying = firstCopy(joined.body.data.token).then((answer) => {
      copied = true;
      return answer;
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(copied, false, 'the copy waits for the page');
    release();
    await page;
    const copy = await copying;
    assert.equal(copy.status, 200, JSON.stringify(copy.body));
    assert.deepEqual(rowsOf(copy.records, 'inventory').map((row) => row.id), [batchId]);
  });

  it('gives up waiting after a while: the PC tries again later', async () => {
    const { writeFirstCopy } = await import('../src/services/firstCopy.js');
    let release;
    const released = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const startedYet = new Promise((resolve) => {
      started = resolve;
    });
    const busy = conn().transaction(async (trx) => {
      await trx.raw('SELECT pg_current_xact_id()');
      started();
      await released;
    });
    await startedYet;
    const written = [];
    try {
      await assert.rejects(
        writeFirstCopy(conn(), {
          device: { branch_ids: JSON.stringify([ids.Kumasi]) },
          pharmacy: { code: 'gamma', name: 'Gamma Pharmacy' },
          organizationId: ids.org,
          write: async (record) => written.push(record),
          waitMs: 400,
          pollMs: 50,
        }),
        (error) => error.code === 'CLOUD_BUSY' && error.status === 503
      );
      assert.equal(written.length, 0, 'nothing is written before the snapshot');
    } finally {
      release();
      await busy;
    }
  });

  it("shows each branch's PCs on the Branches report, and when the cloud last heard from them", async () => {
    const { status, body } = await call('GET', '/reports/branches?period=today', { token: adminToken });
    assert.equal(status, 200, JSON.stringify(body));
    const row = (name) => body.data.branches.find((branch) => branch.name === name);
    // Old is switched off: not listed
    assert.equal(row('Old'), undefined);
    // Kumasi's PC said hello with its token
    assert.deepEqual(row('Kumasi').pcs.map((pc) => pc.name), ['KUMASI-PC']);
    assert.ok(!Number.isNaN(Date.parse(row('Kumasi').pcs[0].lastSeenAt)), JSON.stringify(row('Kumasi').pcs));
    // The main PC writes for Main and hasn't been heard from here; Tamale works on the cloud
    assert.deepEqual(row('Main').pcs, [{ name: 'MAIN-DESK', lastSeenAt: null }]);
    assert.deepEqual(row('Tamale').pcs, []);
    // Kumasi's stock came with the first copy: the report reads the cloud's copy of it
    assert.ok(row('Kumasi').stock.retailValue > 0, JSON.stringify(row('Kumasi').stock));
    assert.equal((await call('GET', '/reports/branches', { token: cashierToken })).status, 403);
  });

  it("keeps the branches' PCs and codes to signed-in administrators", async () => {
    assert.equal((await call('GET', '/branches/pcs')).status, 401);
    assert.equal((await call('POST', `/branches/${ids.Tema}/pc-code`, { body: {} })).status, 401);
  });

  // Phase 5 step 3: a PC that stopped syncing takes the cloud's copy again
  // (services/cloudCopy.js on the PC)
  it("tells a PC taking the copy the last of its changes the cloud took; a PC that took it says it syncs again", async () => {
    await conn()('sync_devices').where('device_id', KUMASI_PC).update({ last_seq: 37 });
    const copy = await firstCopy(kumasiToken);
    assert.equal(copy.status, 200, JSON.stringify(copy.body));
    assert.equal(copy.records[0].lastSeq, 37);

    const devices = () => directory.openDirectory()('devices').where({ device_id: KUMASI_PC }).whereNull('revoked_at');
    await devices().update({ stopped_code: 'DATA_RESTORED', stopped_at: new Date().toISOString() });
    const post = async (body) => {
      const response = await fetch(`${baseUrl}/sync/stopped`, {
        method: 'POST',
        headers: { authorization: `Bearer ${kumasiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await post({ code: 'SOMETHING_ELSE' })).status, 400);
    assert.equal((await devices().first()).stopped_code, 'DATA_RESTORED');
    const cleared = await post({ code: null });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.deepEqual({ code: (await devices().first()).stopped_code, at: (await devices().first()).stopped_at }, { code: null, at: null });
  });

  it('a PC support freed joins again with a new code, and may ask again for an answer it lost', async () => {
    const [device] = await directory.openDirectory()('devices').where({ device_id: KUMASI_PC }).whereNull('revoked_at');
    await (await import('../src/services/freePc.js')).freePc(pharmacy, device.id, { by: 'support@example.com' });
    assert.equal((await sync('/hello', kumasiToken)).status, 401);

    // Kumasi has no PC: a new code, used by the same PC
    const made = await makeCode(ids.Kumasi);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const code = made.body.data.code;
    assert.equal((await join('/check', { pharmacyCode: 'gamma', code, deviceId: KUMASI_PC })).body.data.joined, false);
    const lost = await join('', { pharmacyCode: 'gamma', code, deviceId: KUMASI_PC, name: 'KUMASI-PC', schema: backend.schema.lastMigrationName() });
    assert.equal(lost.status, 201, JSON.stringify(lost.body));

    // The answer never arrived: its tokens from before (used, then freed) don't count
    assert.equal((await join('/check', { pharmacyCode: 'gamma', code, deviceId: KUMASI_PC })).body.data.joined, true);
    const renewed = await join('/again', { pharmacyCode: 'gamma', code, deviceId: KUMASI_PC, name: 'KUMASI-PC' });
    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
    assert.equal((await sync('/hello', lost.body.data.token)).status, 401);
    assert.equal((await sync('/hello', renewed.body.data.token)).status, 200);
    assert.deepEqual(JSON.parse((await conn()('sync_devices').where('device_id', KUMASI_PC).first()).branch_ids), [ids.Kumasi]);

    // Used now: no other token from that code
    const late = await join('/again', { pharmacyCode: 'gamma', code, deviceId: KUMASI_PC });
    assert.equal(late.body.error.code, 'BRANCH_CODE_USED');
  });
});
