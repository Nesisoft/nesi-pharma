/**
 * A PC that stopped syncing starts again from the cloud's copy (cloud phase 5
 * step 3; services/cloudCopy.js, firstCopySave.js replaceWithCloudCopy,
 * routes/cloud.js), against a stand-in cloud: refused while it syncs, a copy
 * cut short or of another pharmacy changing nothing, the copy put in place of
 * the data (what goes, what each PC keeps, the counters, where its changes
 * are numbered from, the safety copy), a PC the cloud no longer knows joining
 * again as another branch's PC, and finishing at the start. The cloud's side
 * is in branchJoin.test.js (PostgreSQL).
 */
import { startTestServer } from './harness.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import express from 'express';
import Database from 'better-sqlite3';
import { makeTempDir, removeDir, buildPharmacyDatabase, editFile } from './backupFixtures.js';
import { testsRunOnPostgres } from './postgresTestDatabase.js';
import { SYNC_TABLES, SYNC_WRITERS, comesDown } from '../src/sync/syncTables.js';

const CODE = 'ABCD-EFGH-JKMN-PQRS';
const NEW_CODE = 'WXYZ-2345-6789-ABCD';
const PASSWORD = 'Owner-password-1';

describe("A PC that stopped syncing takes the cloud's copy", () => {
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
  let cloudCopy;
  let token;
  const stand = { branch: 'kumasi', copy: 'whole', token: null, tokens: 0, joined: {}, lastSeq: 0, cursor: '7:42', organizationId: null, stops: [] };

  const pharmacy = { code: 'gamma', name: 'Gamma Pharmacy' };
  const branchOf = (which) => (which === 'main' ? { id: mainId, name: 'Main', code: 'MAI' } : { id: kumasiId, name: 'Kumasi', code: 'KSI' });
  const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

  // The copy the stand-in sends, as services/firstCopy.js does: every table
  // that comes down, then the branch's own records, then the counters, with
  // a count for each table sent (empty ones too)
  function copyRecords() {
    const branchId = branchOf(stand.branch).id;
    const file = new Database(source, { readonly: true });
    try {
      const records = [
        {
          type: 'start',
          format: 1,
          schema: 'x',
          cursor: stand.cursor,
          upTo: '9',
          pharmacy,
          organizationId: stand.organizationId || owner.organizationId,
          branchIds: [branchId],
          lastSeq: stand.lastSeq,
          serverTime: new Date().toISOString(),
        },
      ];
      const counts = {};
      const page = (table, rows) => {
        counts[table] = (counts[table] || 0) + rows.length;
        if (rows.length) records.push({ type: 'rows', table, rows });
      };
      const tables = [...Object.keys(SYNC_TABLES).filter(comesDown), ...Object.keys(SYNC_TABLES).filter((name) => SYNC_TABLES[name].writer === SYNC_WRITERS.BRANCH)];
      for (const table of tables) {
        const of = SYNC_TABLES[table].branchOf;
        let rows = file.prepare(`SELECT * FROM ${table}`).all();
        if (of?.parent) {
          const parents = new Set(file.prepare(`SELECT id FROM ${of.parent} WHERE branch_id = ?`).all(branchId).map((row) => row.id));
          rows = rows.filter((row) => parents.has(row[of.column]));
        } else if (of) {
          rows = rows.filter((row) => row.branch_id === branchId);
        }
        if (table === 'system_settings') rows = rows.filter((row) => row.setting_key !== 'feature_config');
        if (table === 'users') rows = rows.map(({ failed_sign_ins: _f, locked_until: _l, last_login_at: _a, ...row }) => row);
        page(table, rows.map(({ rowid: _rowid, ...row }) => row));
      }
      page('document_counters', file.prepare('SELECT * FROM document_counters').all());
      records.push({ type: 'end', counts, rows: Object.values(counts).reduce((a, b) => a + b, 0) });
      return records;
    } finally {
      file.close();
    }
  }

  const codeOf = (body) => (body?.pharmacyCode === 'gamma' && typeof body?.deviceId === 'string' && [CODE, NEW_CODE].includes(body?.code) ? body.code : null);
  function joinedAnswer(res, status) {
    stand.tokens += 1;
    stand.token = `token-${stand.tokens}`;
    const branch = branchOf(stand.branch);
    res.status(status).json({
      success: true,
      data: { pharmacy, branch, device: { id: `device-row-${stand.tokens}`, deviceId: 'pc', name: 'Desk', branchIds: [branch.id] }, token: stand.token },
    });
  }

  before(async () => {
    root = makeTempDir('adurofie-cloud-copy-');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);

    // The pharmacy's data on the cloud: Main (the main PC's) and Kumasi
    source = path.join(root, 'cloud.db');
    owner = await buildPharmacyDatabase(source, { name: 'Gamma Pharmacy', products: 3, password: PASSWORD });
    editFile(source, (c) => {
      const stamp = '2026-12-01T09:00:00.000Z';
      mainId = c.prepare('SELECT id FROM branches').get().id;
      kumasiId = crypto.randomUUID();
      c.prepare("UPDATE branches SET code = 'MAI'").run();
      c.prepare('INSERT INTO branches (id, organization_id, name, code, is_main, is_active, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)').run(kumasiId, owner.organizationId, 'Kumasi', 'KSI', stamp);
      const product = c.prepare('SELECT id FROM products ORDER BY name').get().id;
      const batch = c.prepare('INSERT INTO inventory (id, branch_id, product_id, batch_number, expiry_date, quantity_in_stock, cost_price, selling_price, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)');
      batch.run(crypto.randomUUID(), mainId, product, 'MAIN-1', '2028-01-31', 40, 500, 1000, stamp, stamp);
      batch.run(crypto.randomUUID(), kumasiId, product, 'KSI-1', '2028-01-31', 25, 500, 1200, stamp, stamp);
      c.prepare("INSERT INTO system_settings (id, organization_id, setting_key, setting_value, setting_type, created_at, updated_at) VALUES (?, ?, 'currency', 'GHS', 'string', ?, ?)").run(crypto.randomUUID(), owner.organizationId, stamp, stamp);
      c.prepare('INSERT INTO document_counters (document_type, scope_id, year, last_number, updated_at) VALUES (?, ?, 2026, ?, ?)').run('sale:KSI', kumasiId, 41, stamp);
    });

    // The stand-in cloud
    const app = express();
    app.use(express.json());
    app.post('/api/v1/join/branch/check', (req, res) => {
      const code = codeOf(req.body);
      if (!code) return refuse(res, 404, 'BRANCH_CODE_NOT_FOUND', 'That branch code is not known.');
      res.json({ success: true, data: { pharmacy, branch: branchOf(stand.branch), expiresAt: '2026-12-31T00:00:00.000Z', joined: Boolean(stand.joined[code]) } });
    });
    app.post('/api/v1/join/branch', (req, res) => {
      const code = codeOf(req.body);
      if (!code || !req.body.schema) return refuse(res, 404, 'BRANCH_CODE_NOT_FOUND', 'That branch code is not known.');
      stand.joined[code] = true;
      joinedAnswer(res, 201);
    });
    app.post('/api/v1/join/branch/again', (req, res) => {
      const code = codeOf(req.body);
      if (!code || !stand.joined[code]) return refuse(res, 409, 'BRANCH_CODE_USED', 'No PC has joined with that branch code yet.');
      joinedAnswer(res, 200);
    });
    app.get('/api/v1/sync/first-copy', (req, res) => {
      if (req.headers.authorization !== `Bearer ${stand.token}`) return refuse(res, 401, 'DEVICE_NOT_LINKED', 'Unknown device token.');
      if (stand.copy === 'busy') return refuse(res, 503, 'CLOUD_BUSY', 'The cloud is busy saving other changes. Try again in a few minutes.');
      const lines = copyRecords().map((record) => `${JSON.stringify(record)}\n`);
      res.status(200).set({ 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' });
      const gzip = zlib.createGzip();
      gzip.pipe(res);
      if (stand.copy === 'cut') {
        gzip.write(lines.slice(0, 4).join(''));
        gzip.flush(() => setTimeout(() => res.destroy(), 50));
        return;
      }
      gzip.end(lines.join(''));
    });
    app.post('/api/v1/sync/stopped', (req, res) => {
      if (req.headers.authorization !== `Bearer ${stand.token}`) return refuse(res, 401, 'DEVICE_NOT_LINKED', 'Unknown device token.');
      stand.stops.push(req.body);
      res.json({ success: true, data: { stopped: req.body.code } });
    });
    app.get('/api/v1/sync/hello', (req, res) => res.json({ success: true, data: { pharmacy } }));
    cloud = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    cloudUrl = `http://127.0.0.1:${cloud.address().port}`;
    process.env.ADUROFIE_CLOUD_URL = cloudUrl;

    // Kumasi's PC, set up from the cloud with the first-run wizard; on SQLite
    // a database file, so the safety copy is made
    t = await startTestServer({
      dataDir,
      dbFile: testsRunOnPostgres() ? undefined : path.join(root, 'pharmacy.db'),
      seed: false,
      setupFlow: true,
      capture: false,
    });
    cloudLink = await import('../src/services/cloudLink.js');
    cloudCopy = await import('../src/services/cloudCopy.js');
    const joined = await t.request('POST', '/setup/cloud/join', { body: { pharmacyCode: 'gamma', code: CODE } });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    const signedIn = await t.request('POST', '/auth/login', { body: { username: 'owner', password: PASSWORD } });
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    token = signedIn.body.data.token;
  });

  after(async () => {
    delete process.env.ADUROFIE_CLOUD_URL;
    cloudLink?.forgetLinkForTests();
    await t?.close();
    await new Promise((resolve) => cloud?.close(resolve));
    removeDir(root);
  });

  const link = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'cloud-link.json'), 'utf8'));
  const stop = (code) => cloudLink.writeLink({ ...cloudLink.readLink(), sync: { ...(cloudLink.readLink().sync || {}), stopped: { code, message: 'Stopped.', at: new Date().toISOString() } } });
  const batches = async () => (await t.db('inventory').orderBy('batch_number').pluck('batch_number'));
  const counter = async (type) => Number((await t.db('document_counters').where({ document_type: type, year: 2026 }).first())?.last_number ?? 0);
  const syncState = () => t.db('sync_state').where('id', 1).first();
  const call = (method, route, body) => t.request(method, route, { token, body });

  it('is refused while the PC syncs', async () => {
    const take = await call('POST', '/cloud/take-copy', {});
    assert.equal(take.status, 409, JSON.stringify(take.body));
    assert.equal(take.body.error.code, 'NOT_STOPPED');
    const check = await call('POST', '/cloud/join-again/check', { code: NEW_CODE });
    assert.equal(check.body.error.code, 'NOT_STOPPED');
    // Only for those who manage the cloud
    assert.equal((await t.request('POST', '/cloud/take-copy', { body: {} })).status, 401);
  });

  it('a copy cut short, or of another pharmacy, changes nothing', async () => {
    // Made here and never sent: a batch, a counter past the cloud's, and
    // what each PC keeps (a sign-in counter, its own settings)
    const product = await t.db('products').orderBy('name').first('id');
    const added = await call('POST', '/inventory', { product_id: product.id, batch_number: 'KSI-LOCAL', quantity: 5, cost_price: 5, selling_price: 10, expiry_date: '2028-06-30' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    await t.db('document_counters').where({ document_type: 'sale:KSI', year: 2026 }).update({ last_number: 60 });
    await t.db('document_counters').insert({ document_type: 'stock_take:KSI', scope_id: kumasiId, year: 2026, last_number: 5, updated_at: new Date().toISOString() });
    await t.db('users').where('username', 'owner').update({ failed_sign_ins: 3 });
    await t.db('system_settings').insert({ id: crypto.randomUUID(), organization_id: owner.organizationId, setting_key: 'licence_notice', setting_value: '{"kept":true}', setting_type: 'json', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' });
    assert.ok(Number((await t.db('sync_outbox').count({ count: '*' }).first()).count) > 0);

    // Then it was restored from a backup, as the PC sees it
    cloudLink.writeLink({ ...cloudLink.readLink(), pushedSeq: 3 });
    stop('DATA_RESTORED');
    const before = await syncState();

    // Meanwhile on the cloud: a new product and a new Kumasi batch, and the
    // cloud took 120 of this PC's changes
    editFile(source, (c) => {
      const stamp = '2026-12-05T09:00:00.000Z';
      const id = crypto.randomUUID();
      c.prepare('INSERT INTO products (id, organization_id, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)').run(id, owner.organizationId, 'Zinc Sulphate 20mg', stamp, stamp);
      c.prepare('INSERT INTO inventory (id, branch_id, product_id, batch_number, expiry_date, quantity_in_stock, cost_price, selling_price, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)').run(crypto.randomUUID(), kumasiId, id, 'KSI-CLOUD', '2028-03-31', 12, 300, 600, stamp, stamp);
      c.prepare('INSERT INTO document_counters (document_type, scope_id, year, last_number, updated_at) VALUES (?, ?, 2026, ?, ?)').run('purchase_order:KSI', owner.organizationId, 12, stamp);
    });
    stand.lastSeq = 120;
    stand.cursor = '9:300';

    stand.copy = 'cut';
    const cut = await call('POST', '/cloud/take-copy', {});
    assert.equal(cut.status, 502, JSON.stringify(cut.body));
    assert.equal(cut.body.error.code, 'FIRST_COPY_CUT_SHORT');

    stand.copy = 'whole';
    stand.organizationId = crypto.randomUUID();
    const other = await call('POST', '/cloud/take-copy', {});
    assert.equal(other.status, 409, JSON.stringify(other.body));
    assert.equal(other.body.error.code, 'OTHER_PHARMACY');
    stand.organizationId = null;

    assert.deepEqual(await batches(), ['KSI-1', 'KSI-LOCAL']);
    assert.deepEqual(await syncState(), before);
    assert.equal(link().sync.stopped.code, 'DATA_RESTORED');
    assert.equal(link().takingCopy, undefined);
    assert.deepEqual(stand.stops, []);
  });

  let joinId;

  it("puts the cloud's copy in place of the data, keeps what each PC keeps, and syncs again", async () => {
    const oldJoin = link().joinId;
    const taken = await call('POST', '/cloud/take-copy', {});
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.ok(taken.body.data.rows > 0);
    assert.equal(taken.body.data.overview.sync.stopped, null);

    // The cloud's data: Kumasi's batches as the cloud has them, never Main's;
    // what never reached the cloud is gone
    assert.deepEqual(await batches(), ['KSI-1', 'KSI-CLOUD']);
    assert.equal(Number((await t.db('products').count({ count: '*' }).first()).count), 4);
    assert.deepEqual(await t.db('system_settings').whereNot('setting_key', 'feature_config').orderBy('setting_key').pluck('setting_key'), ['currency', 'licence_notice']);
    assert.equal((await t.db('system_settings').where('setting_key', 'licence_notice').first()).setting_value, '{"kept":true}');
    // Each PC's own: the sign-in counter, the session (still signed in)
    assert.equal(Number((await t.db('users').where('username', 'owner').first()).failed_sign_ins), 3);
    assert.equal((await call('GET', '/auth/me')).status, 200);
    // Counters never go down; one the copy doesn't hold stays
    assert.equal(await counter('sale:KSI'), 60);
    assert.equal(await counter('purchase_order:KSI'), 12);
    assert.equal(await counter('stock_take:KSI'), 5);
    // Supplier balances worked out again
    assert.equal(Number((await t.db('supplier_accounts').count({ count: '*' }).first()).count), Number((await t.db('suppliers').count({ count: '*' }).first()).count));

    // Syncs again: a new join id, fetching from the copy's cursor, its next
    // changes numbered after the 120 the cloud took
    const now = link();
    joinId = now.joinId;
    assert.notEqual(joinId, oldJoin);
    assert.equal(now.sync.stopped, null);
    assert.equal(now.pushedSeq, 120);
    assert.equal(now.takingCopy, undefined);
    const state = await syncState();
    assert.deepEqual(
      { capture: Number(state.capture), applying: Number(state.applying), join_id: state.join_id, pushed_seq: Number(state.pushed_seq), pull_cursor: state.pull_cursor },
      { capture: 1, applying: 0, join_id: joinId, pushed_seq: 120, pull_cursor: '9:300' }
    );
    // Only what was done since is recorded: who took the copy, numbered after 120
    const outbox = await t.db('sync_outbox').orderBy('seq');
    assert.ok(outbox.length > 0);
    assert.ok(outbox.every((row) => Number(row.seq) > 120), JSON.stringify(outbox.map((row) => row.seq)));
    assert.ok(outbox.every((row) => row.table_name === 'audit_logs'), JSON.stringify(outbox.map((row) => row.table_name)));
    const entry = await t.db('audit_logs').where('action', 'take_copy').first();
    assert.equal(entry.branch_id, kumasiId);
    // The cloud was told
    assert.deepEqual(stand.stops, [{ code: null }]);

    // A safety copy of the whole database first (a database file: SQLite)
    if (testsRunOnPostgres()) {
      assert.equal(taken.body.data.safetyCopy, null);
    } else {
      assert.match(taken.body.data.safetyCopy.name, /pre-restore/);
      const copy = new Database(path.join(dataDir, 'safety-copies', taken.body.data.safetyCopy.name), { readonly: true });
      try {
        assert.ok(copy.prepare("SELECT 1 FROM inventory WHERE batch_number = 'KSI-LOCAL'").get(), 'the changes never sent are in the safety copy');
      } finally {
        copy.close();
      }
    }
    assert.equal((await call('POST', '/cloud/take-copy', {})).body.error.code, 'NOT_STOPPED');
  });

  it("a PC the cloud no longer knows joins again with a new PC code, as another branch's PC", async () => {
    // The copy's token is no longer known: stopped as not linked
    stop('DATA_RESTORED');
    stand.token = 'freed';
    const refused = await call('POST', '/cloud/take-copy', {});
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'DEVICE_NOT_LINKED');
    assert.equal(link().sync.stopped.code, 'DEVICE_NOT_LINKED');
    assert.equal((await call('POST', '/cloud/take-copy', {})).body.error.code, 'DEVICE_NOT_LINKED');

    // The code is checked with this PC's pharmacy code
    const typo = await call('POST', '/cloud/join-again/check', { code: 'WXYZ' });
    assert.equal(typo.status, 400, JSON.stringify(typo.body));
    stand.branch = 'main';
    const checked = await call('POST', '/cloud/join-again/check', { code: 'wxyz 2345 6789 abcd' });
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    assert.deepEqual(checked.body.data.branch, branchOf('main'));

    // Joined, but the cloud is busy: the token is kept, and the PC waits for the copy
    stand.copy = 'busy';
    const busy = await call('POST', '/cloud/join-again', { code: NEW_CODE });
    assert.equal(busy.body.error.code, 'CLOUD_BUSY', JSON.stringify(busy.body));
    assert.equal(link().token, stand.token);
    assert.equal(link().sync.stopped.code, 'COPY_NEEDED');
    assert.deepEqual(link().device.branchIds, [mainId]);
    assert.deepEqual(await batches(), ['KSI-1', 'KSI-CLOUD']);

    // Take the Cloud's Copy finishes it: Main's records now, Kumasi's gone
    stand.copy = 'whole';
    stand.lastSeq = 0;
    const taken = await call('POST', '/cloud/take-copy', {});
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.deepEqual(await batches(), ['MAIN-1']);
    assert.equal(link().kind, 'branch');
    assert.deepEqual(link().branch, branchOf('main'));
    assert.equal(link().sync.stopped, null);
    assert.equal(link().pushedSeq, 120, 'its numbering never goes back');
    assert.deepEqual(cloudLink.branchOfThisPc(), { id: mainId, name: 'Main' });
    assert.equal((await call('GET', '/auth/me')).body.data.branch.name, 'Main');
    assert.ok(await t.db('audit_logs').where({ action: 'join_again', branch_id: mainId }).first());
    assert.equal(stand.stops.at(-1).code, null);
  });

  it('a start finishes a copy that went in before the app stopped, and forgets one that did not', async () => {
    const state = await syncState();
    stop('DATA_RESTORED');
    cloudLink.writeLink({ ...cloudLink.readLink(), takingCopy: { joinId: 'another-join', seq: 500 } });
    assert.equal(await cloudCopy.settleCloudCopy(t.db), false);
    assert.equal(link().takingCopy, undefined);
    assert.equal(link().sync.stopped.code, 'DATA_RESTORED');

    cloudLink.writeLink({ ...cloudLink.readLink(), takingCopy: { joinId: state.join_id, seq: 200 } });
    assert.equal(await cloudCopy.settleCloudCopy(t.db), true);
    assert.deepEqual({ joinId: link().joinId, pushedSeq: link().pushedSeq, stopped: link().sync.stopped, taking: link().takingCopy }, { joinId: state.join_id, pushedSeq: 200, stopped: null, taking: undefined });
    assert.equal(await cloudCopy.settleCloudCopy(t.db), false);
  });
});
