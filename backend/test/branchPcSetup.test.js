/**
 * A new branch's PC joining its pharmacy on the cloud from the first-run
 * wizard (cloud phase 3 step 5, second part; services/branchPcSetup.js,
 * services/firstCopySave.js, routes/setup.js), against a stand-in cloud: the
 * codes checked first, a join whose answer was lost, a copy cut short or
 * refused, stopping, the copy saved (what it holds and leaves out), the link,
 * finishing at the start, and every write on the PC going to its branch.
 * branchJoin.test.js joins a real PC to the real cloud (PostgreSQL).
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import Database from 'better-sqlite3';
import { makeTempDir, removeDir, buildPharmacyDatabase, editFile } from './backupFixtures.js';
import { SYNC_TABLES, SYNC_WRITERS, comesDown } from '../src/sync/syncTables.js';

const CODE = 'ABCD-EFGH-JKMN-PQRS';
const CURSOR = '7:42';

describe("A new branch's PC joining from the first-run wizard", () => {
  let t;
  let root;
  let dataDir;
  let source;
  let owner;
  let kumasiId;
  let mainId;
  let cloud;
  let cloudUrl;
  let cloudLink;
  let branchPcSetup;
  const stand = { join: 'answer', copy: 'whole', joined: false, token: null, tokens: 0, calls: [] };

  const pharmacy = { code: 'gamma', name: 'Gamma Pharmacy' };
  const kumasi = () => ({ id: kumasiId, name: 'Kumasi', code: 'KSI' });
  const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

  // The first copy the stand-in sends: the shared records, then Kumasi's own,
  // as services/firstCopy.js does, plus what a newer cloud could send
  function copyRecords() {
    const file = new Database(source, { readonly: true });
    try {
      const records = [{ type: 'start', format: 1, schema: 'x', cursor: CURSOR, upTo: '8', pharmacy, organizationId: owner.organizationId, branchIds: [kumasiId], serverTime: new Date().toISOString() }];
      const counts = {};
      const page = (table, rows) => {
        if (!rows.length) return;
        records.push({ type: 'rows', table, rows });
        counts[table] = (counts[table] || 0) + rows.length;
      };
      const tables = [...Object.keys(SYNC_TABLES).filter(comesDown), ...Object.keys(SYNC_TABLES).filter((name) => SYNC_TABLES[name].writer === SYNC_WRITERS.BRANCH)];
      for (const table of tables) {
        const of = SYNC_TABLES[table].branchOf;
        let rows = file.prepare(`SELECT * FROM ${table}`).all();
        if (of?.parent) {
          const parents = new Set(file.prepare(`SELECT id FROM ${of.parent} WHERE branch_id = ?`).all(kumasiId).map((row) => row.id));
          rows = rows.filter((row) => parents.has(row[of.column]));
        } else if (of) {
          rows = rows.filter((row) => row.branch_id === kumasiId);
        }
        // A column this PC doesn't have yet
        if (table === 'products') rows = rows.map((row) => ({ ...row, future_column: 'new' }));
        page(table, rows);
      }
      // A table this PC doesn't have, and a setting each PC keeps for itself
      page('future_table', [{ id: 'f1' }]);
      page('system_settings', [{ id: 'local-1', organization_id: owner.organizationId, setting_key: 'feature_config', setting_value: '{"customers":true}', setting_type: 'json', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }]);
      page('document_counters', file.prepare('SELECT * FROM document_counters').all());
      records.push({ type: 'end', counts, rows: Object.values(counts).reduce((a, b) => a + b, 0) });
      return records;
    } finally {
      file.close();
    }
  }

  function sameCodes(body) {
    return body?.pharmacyCode === 'gamma' && body?.code === CODE && typeof body?.deviceId === 'string';
  }

  function joinedAnswer(res, status) {
    stand.tokens += 1;
    stand.token = `token-${stand.tokens}`;
    res.status(status).json({
      success: true,
      data: { pharmacy, branch: kumasi(), device: { id: 'device-row-1', deviceId: 'pc', name: 'Kumasi desk', branchIds: [kumasiId] }, token: stand.token },
    });
  }

  before(async () => {
    root = makeTempDir('adurofie-branch-pc-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);

    // The pharmacy's data on the cloud: Main (the main PC's) and Kumasi
    source = path.join(root, 'cloud.db');
    owner = await buildPharmacyDatabase(source, { name: 'Gamma Pharmacy', products: 3 });
    const kofiHash = await bcrypt.hash('Kofi-password-1', 4);
    editFile(source, (c) => {
      const stamp = '2026-12-01T09:00:00.000Z';
      mainId = c.prepare('SELECT id FROM branches').get().id;
      kumasiId = crypto.randomUUID();
      c.prepare("UPDATE branches SET code = 'MAI'").run();
      c.prepare('INSERT INTO branches (id, organization_id, name, code, is_main, is_active, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)').run(kumasiId, owner.organizationId, 'Kumasi', 'KSI', stamp);
      c.prepare("INSERT INTO users (id, organization_id, branch_id, username, password_hash, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 'kofi', ?, 'Kofi Mensah', 'cashier', 1, ?, ?)").run(crypto.randomUUID(), owner.organizationId, kumasiId, kofiHash, stamp, stamp);
      const product = c.prepare('SELECT id FROM products ORDER BY name').get().id;
      const batch = c.prepare('INSERT INTO inventory (id, branch_id, product_id, batch_number, expiry_date, quantity_in_stock, cost_price, selling_price, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)');
      batch.run(crypto.randomUUID(), mainId, product, 'MAIN-1', '2028-01-31', 40, 500, 1000, stamp, stamp);
      batch.run(crypto.randomUUID(), kumasiId, product, 'KSI-1', '2028-01-31', 25, 500, 1200, stamp, stamp);
      c.prepare("INSERT INTO system_settings (id, organization_id, setting_key, setting_value, setting_type, created_at, updated_at) VALUES (?, ?, 'currency', 'GHS', 'string', ?, ?)").run(crypto.randomUUID(), owner.organizationId, stamp, stamp);
      const counter = c.prepare('INSERT INTO document_counters (document_type, scope_id, year, last_number, updated_at) VALUES (?, ?, 2026, ?, ?)');
      counter.run('sale:KSI', kumasiId, 41, stamp);
    });

    // The stand-in cloud
    const app = express();
    app.use(express.json());
    app.post('/api/v1/join/branch/check', (req, res) => {
      stand.calls.push('check');
      if (!sameCodes(req.body)) return refuse(res, 404, 'BRANCH_CODE_NOT_FOUND', 'That branch code is not known.');
      res.json({ success: true, data: { pharmacy, branch: kumasi(), expiresAt: '2026-12-31T00:00:00.000Z', joined: stand.joined } });
    });
    app.post('/api/v1/join/branch', (req, res) => {
      stand.calls.push('join');
      if (!sameCodes(req.body) || !req.body.schema) return refuse(res, 404, 'BRANCH_CODE_NOT_FOUND', 'That branch code is not known.');
      if (stand.join === 'limited') return refuse(res, 429, 'TOO_MANY_JOIN_TRIES', "Too many codes that didn't work came from this address. Try again in 15 minutes.");
      stand.joined = true;
      if (stand.join === 'lost') {
        stand.tokens += 1;
        return res.status(504).send('Gateway timeout');
      }
      joinedAnswer(res, 201);
    });
    app.post('/api/v1/join/branch/again', (req, res) => {
      stand.calls.push('again');
      if (!sameCodes(req.body) || !stand.joined) return refuse(res, 409, 'BRANCH_CODE_USED', 'No PC has joined with that branch code yet.');
      joinedAnswer(res, 200);
    });
    app.get('/api/v1/sync/first-copy', (req, res) => {
      stand.calls.push(`copy:${stand.copy}`);
      if (req.headers.authorization !== `Bearer ${stand.token}`) return refuse(res, 401, 'DEVICE_NOT_LINKED', 'Unknown device token.');
      if (stand.copy === 'busy') return refuse(res, 503, 'CLOUD_BUSY', 'The cloud is busy saving other changes. Try again in a few minutes.');
      const lines = copyRecords().map((record) => `${JSON.stringify(record)}\n`);
      res.status(200).set({ 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' });
      const gzip = zlib.createGzip();
      gzip.pipe(res);
      if (stand.copy === 'cut') {
        // The connection drops after the first records
        gzip.write(lines[0] + lines[1]);
        gzip.flush(() => setTimeout(() => res.destroy(), 50));
        return;
      }
      gzip.end(lines.join(''));
    });
    app.get('/api/v1/sync/hello', (req, res) => res.json({ success: true, data: { pharmacy } }));
    cloud = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    cloudUrl = `http://127.0.0.1:${cloud.address().port}`;

    // A new PC: an empty database and the first-run wizard
    t = await startTestServer({ dataDir, seed: false, setupFlow: true, capture: false });
    cloudLink = await import('../src/services/cloudLink.js');
    branchPcSetup = await import('../src/services/branchPcSetup.js');
  });

  after(async () => {
    delete process.env.ADUROFIE_CLOUD_URL;
    cloudLink?.forgetLinkForTests();
    await t?.close();
    await new Promise((resolve) => cloud?.close(resolve));
    removeDir(root);
  });

  const count = async (table) => Number((await t.db(table).count({ count: '*' }).first()).count);
  const pendingFile = () => path.join(dataDir, 'branch-join.json');
  const linkFile = () => path.join(dataDir, 'cloud-link.json');

  it('reads the format the cloud writes', async () => {
    const written = (await import('../src/services/firstCopy.js')).FIRST_COPY_FORMAT;
    assert.equal((await import('../src/services/firstCopySave.js')).FIRST_COPY_FORMAT, written);
  });

  it("offers joining only while the cloud's address is set", async () => {
    delete process.env.ADUROFIE_CLOUD_URL;
    let state = await t.request('GET', '/setup/cloud');
    assert.equal(state.status, 200, JSON.stringify(state.body));
    assert.deepEqual(state.body.data, { available: false, pending: null });
    const closed = await t.request('POST', '/setup/cloud/check', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(closed.body.error.code, 'CLOUD_NOT_AVAILABLE');

    process.env.ADUROFIE_CLOUD_URL = cloudUrl;
    state = await t.request('GET', '/setup/cloud');
    assert.deepEqual(state.body.data, { available: true, pending: null });
  });

  it('checks the codes with the cloud before changing anything', async () => {
    const typo = await t.request('POST', '/setup/cloud/check', { body: { pharmacyCode: 'gamma', code: 'ABCD-EFGH' } });
    assert.equal(typo.status, 400);
    assert.equal(typo.body.error.code, 'VALIDATION_ERROR');
    const badPharmacy = await t.request('POST', '/setup/cloud/check', { body: { pharmacyCode: '9x', code: CODE } });
    assert.equal(badPharmacy.status, 400);
    assert.deepEqual(stand.calls, [], 'nothing typed wrongly reaches the cloud');

    const wrong = await t.request('POST', '/setup/cloud/check', { body: { pharmacyCode: 'beta', code: CODE } });
    assert.equal(wrong.status, 404);
    assert.equal(wrong.body.error.code, 'BRANCH_CODE_NOT_FOUND');

    // Read as typed: any case, spaces, no dashes
    const checked = await t.request('POST', '/setup/cloud/check', { body: { pharmacyCode: ' Gamma ', code: 'abcd efgh jkmn pqrs' } });
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    assert.deepEqual(checked.body.data.branch, kumasi());
    assert.equal(checked.body.data.pharmacy.name, 'Gamma Pharmacy');
    assert.equal(fs.existsSync(pendingFile()), false);
    assert.equal(await count('users'), 0);
  });

  it('a join whose answer was lost keeps nothing; joining again gets its token again', async () => {
    // The cloud's limit on requests: said as it is, and nothing kept
    stand.join = 'limited';
    const limited = await t.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(limited.status, 429, JSON.stringify(limited.body));
    assert.equal(limited.body.error.code, 'TOO_MANY_JOIN_TRIES');
    assert.equal((await t.request('GET', '/setup/cloud')).body.data.pending, null);

    stand.calls.length = 0;
    stand.join = 'lost';
    const lost = await t.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(lost.status, 502, JSON.stringify(lost.body));
    assert.equal(lost.body.error.code, 'CLOUD_JOIN_UNSURE');
    assert.equal((await t.request('GET', '/setup/cloud')).body.data.pending, null);

    // The cloud is busy: the token is kept, the data isn't here yet
    stand.join = 'answer';
    stand.copy = 'busy';
    const busy = await t.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(busy.body.error.code, 'CLOUD_BUSY', JSON.stringify(busy.body));
    assert.deepEqual(stand.calls, ['check', 'join', 'check', 'again', 'copy:busy']);
    const pending = (await t.request('GET', '/setup/cloud')).body.data.pending;
    assert.deepEqual({ pharmacy: pending.pharmacy, branch: pending.branch }, { pharmacy, branch: kumasi() });
    assert.equal(JSON.parse(fs.readFileSync(pendingFile(), 'utf8')).token, 'token-2');
    assert.equal(fs.existsSync(linkFile()), false, 'nothing syncs before the data is here');
    assert.equal(await count('users'), 0);
  });

  it('refuses setting the PC up any other way while a join waits for its data', async () => {
    const setUp = await t.request('POST', '/setup/initialize', {
      body: { organization: { name: 'Other' }, branch: { name: 'Main' }, admin: { username: 'other', password: 'Other-password-1', full_name: 'Other' } },
    });
    assert.equal(setUp.status, 409, JSON.stringify(setUp.body));
    assert.equal(setUp.body.error.code, 'BRANCH_JOIN_PENDING');
    const restored = await t.request('POST', '/setup/restore', { body: { path: source, username: 'owner', password: 'Owner-password-1' } });
    assert.equal(restored.body.error.code, 'BRANCH_JOIN_PENDING', JSON.stringify(restored.body));
    assert.equal(await count('users'), 0);
  });

  it('stopping forgets the token; joining again asks the cloud for it again', async () => {
    const stopped = await t.request('POST', '/setup/cloud/stop');
    assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
    assert.deepEqual(stopped.body.data, { available: true, pending: null });
    assert.equal(fs.existsSync(pendingFile()), false);
    assert.equal((await t.request('POST', '/setup/cloud/stop')).body.error.code, 'NOT_JOINING');

    // A copy cut short saves nothing; the token waits for the next try
    stand.calls.length = 0;
    stand.copy = 'cut';
    const cut = await t.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(cut.status, 502, JSON.stringify(cut.body));
    assert.equal(cut.body.error.code, 'FIRST_COPY_CUT_SHORT');
    assert.deepEqual(stand.calls, ['check', 'again', 'copy:cut']);
    assert.equal(await count('users'), 0);
    assert.equal(await count('products'), 0);
    assert.equal(JSON.parse(fs.readFileSync(pendingFile(), 'utf8')).token, 'token-3');
  });

  it('saves the shared records and its branch\'s own, and joins', async () => {
    stand.calls.length = 0;
    stand.copy = 'whole';
    // No codes needed: the token kept fetches the copy
    const joined = await t.request('POST', '/setup/cloud/join', { body: {} });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    assert.deepEqual(stand.calls, ['copy:whole']);
    assert.deepEqual(joined.body.data.branch, kumasi());
    assert.ok(joined.body.data.rows > 0);
    assert.equal((await t.request('GET', '/setup/status')).body.data.status, 'READY');

    // The shared records, Kumasi's own records and counters, nothing of Main's
    assert.equal(await count('organizations'), 1);
    assert.equal(await count('branches'), 2);
    assert.equal(await count('products'), 3);
    assert.deepEqual((await t.db('users').orderBy('username').pluck('username')), ['kofi', 'owner']);
    assert.deepEqual((await t.db('inventory').pluck('batch_number')), ['KSI-1']);
    const counter = await t.db('document_counters').where({ document_type: 'sale:KSI', scope_id: kumasiId }).first();
    assert.equal(Number(counter.last_number), 41);
    // Left out: a setting each PC keeps, and what this PC doesn't have
    assert.deepEqual((await t.db('system_settings').pluck('setting_key')), ['currency']);
    assert.ok(!(await t.db.schema.hasTable('future_table')));
    // Supplier balances are worked out here (none without invoices)
    assert.equal(await count('supplier_accounts'), await count('suppliers'));

    // Recording from now on, fetching from where the copy ends; the copy itself wasn't recorded
    const link = JSON.parse(fs.readFileSync(linkFile(), 'utf8'));
    assert.equal(link.state, 'joined');
    assert.equal(link.kind, 'branch');
    assert.equal(link.token, 'token-3');
    assert.deepEqual(link.device.branchIds, [kumasiId]);
    assert.deepEqual(link.branch, kumasi());
    const state = await t.db('sync_state').where('id', 1).first();
    assert.deepEqual(
      { capture: Number(state.capture), applying: Number(state.applying), join_id: state.join_id, pushed_seq: Number(state.pushed_seq), pull_cursor: state.pull_cursor },
      { capture: 1, applying: 0, join_id: link.joinId, pushed_seq: 0, pull_cursor: CURSOR }
    );
    assert.equal(await count('sync_outbox'), 0);
    assert.equal(fs.existsSync(pendingFile()), false);
  });

  it("works in the PC's branch whoever signs in, and refuses another branch", async () => {
    const admin = await t.db('users').where('username', 'owner').first();
    assert.equal(admin.branch_id, mainId, "the owner's own branch is Main");
    // Signed in here, the app is told the PC's branch, and so is the audit log
    const signedIn = await t.request('POST', '/auth/login', { body: { username: 'owner', password: 'Owner-password-1' } });
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    assert.equal(signedIn.body.data.user.branch_id, kumasiId);
    assert.equal(signedIn.body.data.branch.name, 'Kumasi');
    const token = signedIn.body.data.token;
    assert.equal((await t.request('GET', '/auth/me', { token })).body.data.branch.name, 'Kumasi');
    assert.equal((await t.db('audit_logs').where({ action: 'login', user_id: admin.id }).first()).branch_id, kumasiId);
    const product = await t.db('products').orderBy('name').first('id');

    const elsewhere = await t.request('POST', '/inventory', {
      token,
      body: { product_id: product.id, batch_number: 'MAIN-2', quantity: 5, cost_price: 5, selling_price: 10, expiry_date: '2028-06-30', branch_id: mainId },
    });
    assert.equal(elsewhere.status, 403, JSON.stringify(elsewhere.body));
    assert.equal(elsewhere.body.error.code, 'BRANCH_FORBIDDEN');
    assert.match(elsewhere.body.error.message, /Kumasi/);

    const here = await t.request('POST', '/inventory', {
      token,
      body: { product_id: product.id, batch_number: 'KSI-2', quantity: 5, cost_price: 5, selling_price: 10, expiry_date: '2028-06-30' },
    });
    assert.equal(here.status, 201, JSON.stringify(here.body));
    const batch = await t.db('inventory').where('batch_number', 'KSI-2').first();
    assert.equal(batch.branch_id, kumasiId);
    // Recorded, to be sent up
    assert.ok(await t.db('sync_outbox').where({ table_name: 'inventory', row_key: JSON.stringify([batch.id]) }).first());
  });

  it('a start after the copy was saved finishes the join; another copy is not taken for it', async () => {
    const link = JSON.parse(fs.readFileSync(linkFile(), 'utf8'));
    const pending = { cloudUrl, pharmacy, branch: kumasi(), device: link.device, token: link.token, joinedAt: link.joinedAt };
    fs.rmSync(linkFile());
    cloudLink.forgetLinkForTests();

    // The data holds another join: left alone
    fs.writeFileSync(pendingFile(), JSON.stringify({ ...pending, joinId: 'another-join' }));
    assert.equal(await branchPcSetup.settleBranchJoin(t.db), false);
    assert.equal(fs.existsSync(linkFile()), false);
    assert.equal(cloudLink.branchOfThisPc(), null);

    fs.writeFileSync(pendingFile(), JSON.stringify({ ...pending, joinId: link.joinId }));
    assert.equal(await branchPcSetup.settleBranchJoin(t.db), true);
    const settled = JSON.parse(fs.readFileSync(linkFile(), 'utf8'));
    assert.deepEqual({ state: settled.state, kind: settled.kind, joinId: settled.joinId, branchIds: settled.device.branchIds }, { state: 'joined', kind: 'branch', joinId: link.joinId, branchIds: [kumasiId] });
    assert.equal(fs.existsSync(pendingFile()), false);
    assert.deepEqual(cloudLink.branchOfThisPc(), { id: kumasiId, name: 'Kumasi' });

    // Set up now: the wizard's routes are closed
    const again = await t.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(again.status, 403);
    assert.equal(again.body.error.code, 'ALREADY_INITIALIZED');
  });
});
