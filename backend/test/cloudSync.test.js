/**
 * A joined PC sending its changes to the cloud (services/cloudSync.js; cloud
 * phase 3 step 3), against a stand-in cloud that answers as
 * test/syncPush.test.js shows the real one does, or doesn't answer. What
 * matters most: each row goes once as it is now, the outbox loses only what
 * the cloud said it has, nothing is lost when no answer comes, and the PC
 * stops when its data no longer matches the cloud's.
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
  const cloud = { answer: 'ok', pushes: [], ackExtra: 0 };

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
    await t.db('sync_state').where('id', 1).update({ capture: 1, applying: 0, join_id: JOIN_ID, pushed_seq: 0 });
    writeLinkFile(joinedLink());
    Object.assign(cloud, { answer: 'ok', ackExtra: 0, refused: 0 });
    cloud.pushes.length = 0;
  });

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

  it('Send Now sends at once and answers what Settings > Cloud shows', async () => {
    await t.createCustomer({ full_name: 'Sent now' });
    cloud.refused = 2;
    const answer = await t.request('POST', '/cloud/send');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.data.result.outcome, 'sent');
    assert.equal(answer.body.data.overview.waitingChanges, 0);
    assert.equal(answer.body.data.overview.sync.refusedTotal, 2);
    assert.ok(answer.body.data.overview.sync.lastPushAt);

    const cashier = await t.request('POST', '/cloud/send', { as: 'cashier' });
    assert.equal(cashier.status, 403);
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
