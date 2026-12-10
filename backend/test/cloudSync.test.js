/**
 * A joined PC sending its changes to the cloud (services/cloudSync.js; cloud
 * phase 3 step 3), against a stand-in cloud that answers as
 * test/syncPush.test.js shows the real one does, or doesn't answer. What
 * matters most: each row goes once as it is now, the outbox loses only what
 * the cloud said it has, nothing is lost when no answer comes, and the PC
 * stops when its data no longer matches the cloud's.
 *
 * And fetching the cloud's changes (services/cloudFetch.js; step 4, the
 * cloud's side in test/syncPull.test.js): saved without being recorded, the
 * later change winning, what can't be saved kept apart, and what follows
 * (recall holds, packs' branch prices, staff signed out) recorded and sent.
 *
 * The PC's side runs on either database, but a PC is the desktop app: SQLite.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { startTestServer, sqliteOnly } from './harness.js';
import { FULL_PLAN } from './licenceSigning.js';
import { lastMigrationName } from '../src/sync/schemaVersion.js';
import { generateId, now } from '../src/utils/helpers.js';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-cloud-sync-'));
const TOKEN = 'device-token-from-the-cloud-0123456789';
const JOIN_ID = '0b6a3c1e-1111-4222-8333-444455556666';
const MINUTE = 60 * 1000;

describe('Sending the changes to the cloud', { skip: sqliteOnly('a PC is the desktop app') }, () => {
  let t;
  let cloudServer;
  let cloudUrl;
  let sync;
  // What the stand-in cloud does and saw
  const cloud = { answer: 'ok', pushes: [], ackExtra: 0, pullAnswer: 'ok', pulls: [], pullQueue: [], stoppedAnswer: 'ok', stops: [] };

  function startCloud() {
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.post('/api/v1/sync/push', (req, res) => {
      cloud.pushes.push({ auth: req.get('Authorization'), body: req.body });
      if (cloud.answer === 'ok') {
        const { toSeq, changes } = req.body;
        return res.json({
          success: true,
          data: {
            acked: toSeq + cloud.ackExtra,
            duplicate: false,
            applied: changes.length,
            older: 0,
            ignored: 0,
            refusedCount: cloud.refused || 0,
            refused: [],
            refusedTotal: cloud.refused || 0,
            licence: { outcome: req.body.licence ? 'kept' : 'none' },
            serverTime: new Date().toISOString(),
          },
        });
      }
      if (cloud.answer === 'unlinked') {
        return res.status(401).json({ success: false, error: { code: 'DEVICE_NOT_LINKED', message: "This PC's link to the cloud doesn't work any more." } });
      }
      if (cloud.answer === 'error') return res.status(503).json({ success: false, error: { code: 'PHARMACY_UNAVAILABLE', message: "This pharmacy's data can't be opened at the moment." } });
      // The connection drops before any answer
      return req.socket.destroy();
    });
    // A PC stopped for its data says why (phase 5 step 3)
    app.post('/api/v1/sync/stopped', (req, res) => {
      cloud.stops.push({ auth: req.get('Authorization'), body: req.body });
      if (cloud.stoppedAnswer === 'ok') return res.json({ success: true, data: { stopped: req.body } });
      if (cloud.stoppedAnswer === 'unlinked') {
        return res.status(401).json({ success: false, error: { code: 'DEVICE_NOT_LINKED', message: "This PC's link to the cloud doesn't work any more." } });
      }
      return res.status(503).json({ success: false, error: { code: 'PHARMACY_UNAVAILABLE', message: "This pharmacy's data can't be opened at the moment." } });
    });
    // Each pull hands out the next list of changes in the queue
    app.get('/api/v1/sync/pull', (req, res) => {
      cloud.pulls.push({ auth: req.get('Authorization'), after: req.query.after, limit: req.query.limit });
      if (cloud.pullAnswer === 'ok') {
        const changes = cloud.pullQueue.shift() || [];
        return res.json({ success: true, data: { cursor: `0:${cloud.pulls.length}`, full: false, changes, serverTime: new Date().toISOString() } });
      }
      if (cloud.pullAnswer === 'unlinked') {
        return res.status(401).json({ success: false, error: { code: 'DEVICE_NOT_LINKED', message: "This PC's link to the cloud doesn't work any more." } });
      }
      return res.status(503).json({ success: false, error: { code: 'PHARMACY_UNAVAILABLE', message: "This pharmacy's data can't be opened at the moment." } });
    });
    return new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
  }

  const linkFile = () => path.join(DATA_DIR, 'cloud-link.json');
  const readLinkFile = () => JSON.parse(fs.readFileSync(linkFile(), 'utf8'));
  const writeLinkFile = (link) => fs.writeFileSync(linkFile(), JSON.stringify(link));
  const state = () => t.db('sync_state').where('id', 1).first();
  const outbox = () => t.db('sync_outbox').orderBy('seq');

  function joinedLink(overrides = {}) {
    return {
      state: 'joined',
      cloudUrl,
      pharmacy: { code: 'agnes-pharmacy', name: 'Agnes Pharmacy' },
      device: { id: 'device-1', name: 'FRONT-DESK', branchIds: [t.branch.id] },
      token: TOKEN,
      joinedAt: new Date().toISOString(),
      joinId: JOIN_ID,
      pushedSeq: 0,
      sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: null },
      ...overrides,
    };
  }

  before(async () => {
    cloudServer = await startCloud();
    cloudUrl = `http://127.0.0.1:${cloudServer.address().port}`;
    t = await startTestServer({ dataDir: DATA_DIR });
    sync = await import('../src/services/cloudSync.js');
  });

  after(async () => {
    sync?.resetCloudSyncForTests();
    if (t) await t.close();
    if (cloudServer) await new Promise((resolve) => cloudServer.close(resolve));
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  // Each test starts from a PC that has just joined: recording, nothing sent
  beforeEach(async () => {
    sync.resetCloudSyncForTests();
    await t.db('sync_outbox').del();
    await t.db('sync_state').where('id', 1).update({ capture: 1, applying: 0, join_id: JOIN_ID, pushed_seq: 0, pull_cursor: null });
    writeLinkFile(joinedLink());
    Object.assign(cloud, { answer: 'ok', ackExtra: 0, refused: 0, pullAnswer: 'ok', stoppedAnswer: 'ok' });
    cloud.pushes.length = 0;
    cloud.stops.length = 0;
    cloud.pulls.length = 0;
    cloud.pullQueue.length = 0;
  });

  // A change as the cloud hands it out (services/syncPull.js)
  const fromCloud = (table, row, { changedAt = new Date().toISOString(), op = 'upsert', key = [row.id] } = {}) =>
    op === 'delete' ? { table, key, op, changedAt } : { table, key, op, changedAt, row };
  // A PC row as the cloud would send it: without the PC's own columns
  const asSent = (row) => {
    const { failed_sign_ins: _f, locked_until: _l, last_login_at: _a, ...rest } = row;
    return rest;
  };
  const customerRow = (fields = {}) => ({
    id: generateId(),
    organization_id: t.organization.id,
    full_name: 'Abena Darko',
    phone: '0244111000',
    loyalty_points: 0,
    total_purchases: 0,
    is_active: 1,
    created_at: now(),
    updated_at: now(),
    ...fields,
  });
  const recorded = async (table) => (await outbox()).filter((entry) => entry.table_name === table).map((entry) => JSON.parse(entry.row_key)[0]);

  it('sends each recorded row once, as it is now, and removes what the cloud has', async () => {
    const kept = await t.createCustomer({ full_name: 'Ama Mensah', phone: '0244000001' });
    await t.db('customers').where('id', kept.id).update({ phone: '0244000002' });
    const removed = await t.createCustomer({ full_name: 'Gone Again' });
    await t.db('customers').where('id', removed.id).delete();
    // A settings row each PC keeps for itself: recorded, never sent
    await t.setSetting('feature_config', { ...FULL_PLAN, customers: true });
    const recorded = await outbox();
    const lastSeq = Number(recorded[recorded.length - 1].seq);

    const result = await sync.sendChanges();
    assert.equal(result.outcome, 'sent', JSON.stringify(result));
    assert.equal(result.acked, lastSeq);
    assert.equal(cloud.pushes.length, 1);
    const [{ auth, body }] = cloud.pushes;
    assert.equal(auth, `Bearer ${TOKEN}`);
    assert.equal(body.schema, lastMigrationName());
    assert.equal(body.fromSeq, Number(recorded[0].seq));
    assert.equal(body.toSeq, lastSeq);
    assert.ok(body.licence?.token, "the PC's signed licence goes with it");
    assert.ok(Date.parse(body.sentAt) > 0);

    const customers = body.changes.filter((change) => change.table === 'customers');
    assert.deepEqual(
      customers.map((change) => [change.key[0], change.op]),
      [
        [kept.id, 'upsert'],
        [removed.id, 'delete'],
      ]
    );
    assert.equal(customers[0].row.phone, '0244000002', 'the row as it is now');
    assert.equal(customers[1].row, undefined);
    assert.ok(Date.parse(customers[0].changedAt) > 0);
    // The plan stays on this PC. (The old row's delete can go: the PC can't
    // tell what a removed row was, and the cloud sees it is a PC's own setting.)
    assert.ok(!body.changes.some((change) => change.table === 'system_settings' && change.op === 'upsert'), 'the plan stays on this PC');

    // Gone from the outbox, and the same seq in the data and the link
    assert.equal((await outbox()).length, 0);
    assert.equal(Number((await state()).pushed_seq), lastSeq);
    const link = readLinkFile();
    assert.equal(link.pushedSeq, lastSeq);
    assert.ok(link.sync.lastPushAt);
    assert.equal(link.sync.lastError, null);

    // A change after sending goes next time; nothing waiting: nothing sent
    assert.equal((await sync.sendChanges()).outcome, 'nothing');
    await t.db('customers').where('id', kept.id).update({ phone: '0244000003' });
    const next = await sync.sendChanges();
    assert.equal(next.outcome, 'sent');
    assert.equal(cloud.pushes[1].body.fromSeq > lastSeq, true);
    assert.equal(cloud.pushes[1].body.changes[0].row.phone, '0244000003');
  });

  it("leaves out the PC's own columns of a row", async () => {
    await t.db('users').where('id', t.users.cashier.id).update({ full_name: 'Cashier Renamed', failed_sign_ins: 3 });
    await sync.sendChanges();
    const user = cloud.pushes[0].body.changes.find((change) => change.table === 'users');
    assert.equal(user.row.full_name, 'Cashier Renamed');
    assert.ok(!('failed_sign_ins' in user.row));
    assert.ok(!('locked_until' in user.row));
  });

  it('keeps every change when no answer comes or the cloud fails, and says why', async () => {
    await t.createCustomer({ full_name: 'Waiting' });
    const before = (await outbox()).length;

    cloud.answer = 'drop';
    const dropped = await sync.sendChanges();
    assert.equal(dropped.outcome, 'failed');
    assert.equal(dropped.error.code, 'CLOUD_UNREACHABLE');
    assert.equal((await outbox()).length, before);
    assert.equal(Number((await state()).pushed_seq), 0);
    assert.equal(readLinkFile().sync.lastError.code, 'CLOUD_UNREACHABLE');

    cloud.answer = 'error';
    const failed = await sync.sendChanges();
    assert.equal(failed.error.code, 'PHARMACY_UNAVAILABLE');
    assert.equal((await outbox()).length, before);
    const overview = (await t.request('GET', '/cloud')).body.data;
    assert.equal(overview.sync.lastError.code, 'PHARMACY_UNAVAILABLE');
    assert.equal(overview.waitingChanges, before);

    // Once the cloud answers, all of it goes, and the error is cleared
    cloud.answer = 'ok';
    assert.equal((await sync.sendChanges()).outcome, 'sent');
    assert.equal((await outbox()).length, 0);
    assert.equal(readLinkFile().sync.lastError, null);
  });

  it('removes no more than the batch covered, whatever the cloud says', async () => {
    await t.createCustomer({ full_name: 'First' });
    cloud.ackExtra = 50;
    const result = await sync.sendChanges();
    assert.equal(result.acked, cloud.pushes[0].body.toSeq);
    assert.equal(Number((await state()).pushed_seq), cloud.pushes[0].body.toSeq);
  });

  it('sends a big outbox in batches, the next at once after a full one', async () => {
    sync.configureCloudSync({ batchRows: 2 });
    for (let i = 0; i < 5; i += 1) await t.createCustomer({ full_name: `Customer ${i}` });
    const first = await sync.sendChanges();
    assert.equal(first.full, true);
    assert.equal(cloud.pushes[0].body.changes.length, 2);
    let sends = 1;
    while ((await sync.sendChanges()).outcome === 'sent') sends += 1;
    assert.equal(sends, 3);
    assert.equal((await outbox()).length, 0);

    // Big rows: fewer at a time, down to one
    sync.configureCloudSync({ batchRows: 500, maxBatchBytes: 10 });
    await t.createCustomer({ full_name: 'Big one' });
    await t.createCustomer({ full_name: 'Big two' });
    await sync.sendChanges();
    assert.equal(cloud.pushes[cloud.pushes.length - 1].body.changes.length, 1);
  });

  it('stops when its data was restored from a backup: another join id, or behind what the cloud has', async () => {
    await t.createCustomer({ full_name: 'After the restore' });
    await t.db('sync_state').where('id', 1).update({ join_id: null });
    const stopped = await sync.sendChanges();
    assert.equal(stopped.outcome, 'stopped');
    assert.equal(stopped.stopped.code, 'DATA_RESTORED');
    assert.equal(cloud.pushes.length, 0);
    assert.equal(readLinkFile().sync.stopped.code, 'DATA_RESTORED');
    // It stays stopped, and Settings > Cloud says so
    await t.db('sync_state').where('id', 1).update({ join_id: JOIN_ID });
    assert.equal((await sync.sendChanges()).outcome, 'stopped');
    const overview = (await t.request('GET', '/cloud')).body.data;
    assert.match(overview.sync.stopped.message, /restored from a backup/);

    writeLinkFile(joinedLink({ pushedSeq: 1000 }));
    const behind = await sync.sendChanges();
    assert.equal(behind.stopped.code, 'DATA_RESTORED');
    assert.equal(cloud.pushes.length, 0);
  });

  it('tells the cloud why it stopped, then every hour; a 401 there means the cloud no longer knows it', async () => {
    await t.db('sync_state').where('id', 1).update({ join_id: null });
    const stopped = await sync.syncWithCloud();
    assert.equal(stopped.stopped.code, 'DATA_RESTORED');
    assert.equal(cloud.stops.length, 1);
    assert.equal(cloud.stops[0].auth, `Bearer ${TOKEN}`);
    assert.deepEqual(cloud.stops[0].body, { code: 'DATA_RESTORED', at: stopped.stopped.at });

    const later = (minutes) => sync.configureCloudSync({ clock: () => new Date(Date.now() + minutes * MINUTE) });
    await sync.syncWithCloud();
    later(30);
    await sync.syncWithCloud();
    assert.equal(cloud.stops.length, 1, 'once an hour');
    later(61);
    await sync.syncWithCloud();
    assert.equal(cloud.stops.length, 2);

    // No answer: tried again after 5 minutes
    cloud.stoppedAnswer = 'error';
    later(125);
    await sync.syncWithCloud();
    later(127);
    await sync.syncWithCloud();
    assert.equal(cloud.stops.length, 3);
    later(131);
    await sync.syncWithCloud();
    assert.equal(cloud.stops.length, 4);
    assert.equal(readLinkFile().sync.stoppedReport.ok, false);

    // The cloud no longer knows it (support freed it): stopped for that now
    cloud.stoppedAnswer = 'unlinked';
    later(140);
    const unlinked = await sync.syncWithCloud();
    assert.equal(unlinked.outcome, 'stopped');
    assert.equal(unlinked.stopped.code, 'DEVICE_NOT_LINKED');
    assert.equal(readLinkFile().sync.stopped.code, 'DEVICE_NOT_LINKED');
    later(300);
    await sync.syncWithCloud();
    assert.equal(cloud.stops.length, 5, 'nothing more to tell');
    assert.equal(cloud.pushes.length, 0);
  });

  it("stops when the cloud doesn't know the PC any more", async () => {
    await t.createCustomer({ full_name: 'Unsent' });
    cloud.answer = 'unlinked';
    const result = await sync.sendChanges();
    assert.equal(result.outcome, 'stopped');
    assert.equal(result.stopped.code, 'DEVICE_NOT_LINKED');
    assert.ok((await outbox()).length > 0);
    cloud.answer = 'ok';
    assert.equal((await sync.sendChanges()).outcome, 'stopped');
    assert.equal(cloud.pushes.length, 1);
  });

  it("sends nothing while this PC's plan lacks Cloud Sync, nor during a restore", async () => {
    await t.createCustomer({ full_name: 'Waits for the plan' });
    const { cloudSync: _cloudSync, ...withoutCloud } = FULL_PLAN;
    const stored = await t.request('POST', '/licenses/store', { body: t.storeBody({ licenseKey: 'TEST-FULL-PLAN-0000-0002', features: withoutCloud }) });
    assert.equal(stored.status, 201, JSON.stringify(stored.body));
    try {
      const result = await sync.sendChanges();
      assert.equal(result.outcome, 'failed');
      assert.equal(result.error.code, 'CLOUD_NOT_IN_PLAN');
      assert.equal(cloud.pushes.length, 0);
    } finally {
      await t.useFullPlan();
    }

    const backups = await import('../src/services/backups.js');
    let release;
    const restore = backups.withJobLock('restore', () => new Promise((resolve) => { release = resolve; }));
    try {
      assert.equal((await sync.sendChanges()).outcome, 'busy');
    } finally {
      release();
      await restore;
    }
    assert.equal((await sync.sendChanges()).outcome, 'sent');
  });

  it('with nothing to send, still goes once an hour so the cloud keeps the licence current', async () => {
    assert.equal((await sync.sendChanges()).outcome, 'sent', 'never sent yet: it goes');
    assert.deepEqual(cloud.pushes[0].body.changes, []);
    assert.ok(cloud.pushes[0].body.licence.token);
    assert.equal((await sync.sendChanges()).outcome, 'nothing');

    sync.configureCloudSync({ clock: () => new Date(Date.now() + 61 * MINUTE) });
    assert.equal((await sync.sendChanges()).outcome, 'sent');
    assert.equal(cloud.pushes.length, 2);
  });

  it('Sync Now sends and fetches at once, and answers what Settings > Cloud shows', async () => {
    await t.createCustomer({ full_name: 'Sent now' });
    cloud.refused = 2;
    const arrived = customerRow({ full_name: 'Came down' });
    cloud.pullQueue.push([fromCloud('customers', arrived)]);
    const answer = await t.request('POST', '/cloud/sync');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.data.result.outcome, 'sent');
    assert.equal(answer.body.data.result.fetch.outcome, 'fetched');
    assert.equal(answer.body.data.result.fetch.applied, 1);
    const { overview } = answer.body.data;
    assert.equal(overview.waitingChanges, 0);
    assert.equal(overview.sync.refusedTotal, 2);
    assert.ok(overview.sync.lastPushAt);
    assert.ok(overview.sync.lastFetchAt);
    assert.equal(overview.sync.fetchError, null);
    assert.equal(overview.sync.fetchRefusedTotal, 0);
    assert.equal((await t.db('customers').where('id', arrived.id).first()).full_name, 'Came down');

    const cashier = await t.request('POST', '/cloud/sync', { as: 'cashier' });
    assert.equal(cashier.status, 403);
  });

  it("saves the cloud's changes without recording them, and keeps how far it got", async () => {
    const supplier = await t.createSupplier({ name: 'Old Name Ltd' });
    const product = await t.createProduct();
    const arrived = customerRow();
    await t.db('sync_outbox').del();
    cloud.pullQueue.push([
      fromCloud('customers', arrived),
      fromCloud('suppliers', { ...(await t.db('suppliers').where('id', supplier.id).first()), name: 'New Name Ltd' }),
      fromCloud('products', null, { op: 'delete', key: [product.id] }),
    ]);

    const result = await sync.syncWithCloud();
    assert.equal(result.fetch.outcome, 'fetched', JSON.stringify(result));
    assert.equal(result.fetch.applied, 3);
    assert.equal((await t.db('customers').where('id', arrived.id).first()).full_name, 'Abena Darko');
    assert.equal((await t.db('suppliers').where('id', supplier.id).first()).name, 'New Name Ltd');
    assert.equal(await t.db('products').where('id', product.id).first(), undefined);
    assert.deepEqual(await outbox(), [], 'came from elsewhere: not sent back');
    assert.equal((await state()).pull_cursor, '0:1');
    assert.equal((await state()).applying, 0);
    assert.deepEqual(cloud.pulls[0], { auth: `Bearer ${TOKEN}`, after: '', limit: '500' });
    assert.ok(readLinkFile().sync.lastFetchAt);

    // The next fetch carries on from there; this PC's writes are recorded again
    await sync.syncWithCloud();
    assert.equal(cloud.pulls[1].after, '0:1');
    await t.db('customers').where('id', arrived.id).update({ phone: '0244111001' });
    assert.deepEqual(await recorded('customers'), [arrived.id]);
  });

  it("keeps this PC's own columns and settings, and leaves out columns it doesn't have", async () => {
    const admin = await t.db('users').where('id', t.users.admin.id).first();
    await t.db('users').where('id', admin.id).update({ failed_sign_ins: 3 });
    const featureConfig = (await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: 'feature_config' }).first())?.setting_value;
    cloud.pullQueue.push([
      fromCloud('users', { ...asSent(admin), full_name: 'Renamed on the cloud', column_from_a_newer_cloud: 'x' }),
      fromCloud('system_settings', { id: generateId(), organization_id: t.organization.id, setting_key: 'feature_config', setting_value: '{}', setting_type: 'json', created_at: now(), updated_at: now() }),
    ]);

    const result = await sync.fetchChanges();
    assert.equal(result.outcome, 'fetched', JSON.stringify(result));
    assert.equal(result.applied, 1);
    assert.equal(result.ignored, 1);
    const after = await t.db('users').where('id', admin.id).first();
    assert.equal(after.full_name, 'Renamed on the cloud');
    assert.equal(Number(after.failed_sign_ins), 3, "this PC's sign-in counter stays");
    assert.equal((await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: 'feature_config' }).first())?.setting_value, featureConfig);
    await t.db('users').where('id', admin.id).update({ full_name: admin.full_name, failed_sign_ins: 0 });
  });

  it("the later change wins: this PC's unsent change stays, the cloud's later one goes in", async () => {
    const mine = await t.createCustomer({ full_name: 'Changed here last' });
    const theirs = await t.createCustomer({ full_name: 'Changed on the cloud last' });
    await t.db('customers').whereIn('id', [mine.id, theirs.id]).update({ phone: '0244000777' });
    const row = async (id) => t.db('customers').where('id', id).first();
    const hour = 60 * MINUTE;
    cloud.pullQueue.push([
      fromCloud('customers', { ...(await row(mine.id)), phone: '0200000001' }, { changedAt: new Date(Date.now() - hour).toISOString() }),
      fromCloud('customers', { ...(await row(theirs.id)), phone: '0200000002' }, { changedAt: new Date(Date.now() + hour).toISOString() }),
    ]);

    const result = await sync.fetchChanges();
    assert.equal(result.older, 1);
    assert.equal(result.applied, 1);
    assert.equal((await row(mine.id)).phone, '0244000777');
    assert.equal((await row(theirs.id)).phone, '0200000002');
  });

  it("skips and keeps a change it can't save or that isn't shared; the rest go in", async () => {
    const good = customerRow({ full_name: 'Went in' });
    const { full_name: _name, ...nameless } = customerRow();
    cloud.pullQueue.push([
      fromCloud('sales', { id: generateId(), branch_id: t.branch.id }),
      fromCloud('no_such_table', { id: generateId() }),
      fromCloud('customers', nameless),
      fromCloud('customers', good),
    ]);

    const result = await sync.fetchChanges();
    assert.equal(result.applied, 1);
    assert.equal(result.refusedCount, 3);
    assert.ok(await t.db('customers').where('id', good.id).first());
    const kept = await t.db('sync_refusals').where('device_id', 'cloud').orderBy('received_at');
    assert.deepEqual(kept.slice(-3).map((row) => [row.table_name, row.reason]), [
      ['sales', 'NOT_SHARED'],
      ['no_such_table', 'BAD_CHANGE'],
      ['customers', 'NOT_SAVED'],
    ]);
    assert.equal((await state()).pull_cursor, '0:1', 'it moves on');
    const overview = await t.request('GET', '/cloud');
    assert.equal(overview.body.data.sync.fetchRefusedTotal, 3);
  });

  it('holds this PC\'s batches of a recall that comes down, sent up as its own change, and releases them when it comes back closed', async () => {
    const product = await t.createProduct();
    const recalledBatch = await t.createBatch(product, { batch_number: 'LOT-RECALLED' });
    const otherBatch = await t.createBatch(product, { batch_number: 'LOT-FINE' });
    await t.db('sync_outbox').del();
    const recall = {
      id: generateId(),
      organization_id: t.organization.id,
      recall_number: 'RC-2026-0901',
      product_id: product.id,
      batch_number: 'LOT-RECALLED',
      reason: 'FDA alert',
      source: 'fda',
      reference: null,
      status: 'open',
      created_by: t.users.admin.id,
      closed_by: null,
      closed_at: null,
      closing_notes: null,
      release_on_close: 0,
      created_at: now(),
      updated_at: now(),
    };
    cloud.pullQueue.push([fromCloud('recalls', recall)]);

    const result = await sync.fetchChanges();
    assert.equal(result.held, 1, JSON.stringify(result));
    const held = await t.db('inventory').where('id', recalledBatch.id).first();
    assert.equal(held.hold_status, 'quarantined');
    assert.equal(held.recall_id, recall.id);
    assert.equal((await t.db('inventory').where('id', otherBatch.id).first()).hold_status, null);
    assert.deepEqual(await recorded('inventory'), [recalledBatch.id], 'the hold goes up as this PC\'s change');
    assert.deepEqual(await recorded('recalls'), [], 'the recall itself came from the cloud');
    assert.ok((await recorded('audit_logs')).length >= 1);

    cloud.pullQueue.push([fromCloud('recalls', { ...recall, status: 'closed', closed_by: t.users.admin.id, closed_at: now(), closing_notes: 'Withdrawn', release_on_close: 1 })]);
    const closed = await sync.fetchChanges();
    assert.equal(closed.released, 1);
    assert.equal((await t.db('inventory').where('id', recalledBatch.id).first()).hold_status, null);
  });

  it("signs out staff deactivated elsewhere, and a pack removed takes this PC's branch prices along", async () => {
    const cashier = await t.db('users').where('id', t.users.cashier.id).first();
    const someone = { ...cashier, id: generateId(), username: `away-${Date.now()}`, created_at: now(), updated_at: now() };
    await t.db('users').insert(someone);
    await t.tokenFor(someone);
    // Made before the PC joined (a joined PC saves products on the cloud
    // first: test/cloudFirst.test.js)
    fs.rmSync(linkFile(), { force: true });
    const made = await t.request('POST', '/products', { body: { name: 'Packed Tabs', unit_of_measure: 'Tablet', packs: [{ name: 'Strip', size: 10, branch_price: 12 }] } });
    writeLinkFile(joinedLink());
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const [pack] = await t.db('product_packs').where('product_id', made.body.data.id);
    assert.ok(await t.db('branch_pack_prices').where('pack_id', pack.id).first());
    await t.db('sync_outbox').del();

    cloud.pullQueue.push([
      fromCloud('users', { ...asSent(someone), is_active: 0 }),
      fromCloud('product_packs', null, { op: 'delete', key: [pack.id] }),
    ]);
    const result = await sync.fetchChanges();
    assert.equal(result.applied, 2, JSON.stringify(result));
    assert.equal(await t.count('sessions', { user_id: someone.id }), 0);
    assert.equal(await t.db('product_packs').where('id', pack.id).first(), undefined);
    assert.equal(await t.db('branch_pack_prices').where('pack_id', pack.id).first(), undefined);
    assert.equal((await outbox()).filter((entry) => entry.table_name === 'branch_pack_prices' && entry.op === 'delete').length, 1);
  });

  it('notes a failed fetch apart and tries again; a 401 stops syncing', async () => {
    cloud.pullAnswer = 'error';
    const failed = await sync.syncWithCloud();
    assert.equal(failed.outcome, 'sent');
    assert.equal(failed.fetch.outcome, 'failed');
    assert.equal(readLinkFile().sync.fetchError.code, 'PHARMACY_UNAVAILABLE');
    assert.equal(readLinkFile().sync.lastError, null, 'sending went fine');
    assert.equal((await state()).pull_cursor, null);

    cloud.pullAnswer = 'ok';
    assert.equal((await sync.syncWithCloud()).fetch.outcome, 'fetched');
    assert.equal(readLinkFile().sync.fetchError, null);

    cloud.pullAnswer = 'unlinked';
    const stopped = await sync.fetchChanges();
    assert.equal(stopped.outcome, 'stopped');
    assert.equal(readLinkFile().sync.stopped.code, 'DEVICE_NOT_LINKED');
  });

  it('sends on its own once started, and stops when told', async () => {
    sync.configureCloudSync({ firstDelayMs: 10, intervalMs: 20 });
    await t.createCustomer({ full_name: 'Sent by the timer' });
    sync.startCloudSync();
    try {
      const until = Date.now() + 5000;
      while (cloud.pushes.length === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(cloud.pushes.length >= 1, true);
    } finally {
      sync.stopCloudSync();
    }
    assert.equal(sync.isCloudSyncRunning(), false);
  });
});
