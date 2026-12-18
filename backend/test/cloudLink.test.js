/**
 * Settings > Cloud on the main PC (services/cloudLink.js, routes/cloud.js;
 * roadmap section 8, phase 3 step 2): joining with an invite code, against a
 * stand-in cloud that answers as test/cloudJoin.test.js shows the real one
 * does, or doesn't answer at all. What matters most: the copy sent and the
 * start of recording changes happen in one moment, a refusal leaves the PC as
 * it was, and a join that got no answer keeps recording until it is finished
 * or given up.
 *
 * SQLite only: the main PC is the desktop app (its database is copied with
 * SQLite's backup API).
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import Database from 'better-sqlite3';
import { startTestServer, sqliteOnly } from './harness.js';
import { FULL_PLAN } from './licenceSigning.js';
import * as backups from '../src/services/backups.js';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-cloud-link-'));
const INVITE = 'ABCD-EFGH-JKMN-PQRS';
const TOKEN = 'device-token-from-the-cloud-0123456789';

describe('Joining the cloud from the main PC', { skip: sqliteOnly("the main PC's database is copied with SQLite's backup API") }, () => {
  let t;
  let cloudServer;
  // What the stand-in cloud does and saw
  const cloud = {
    check: { status: 200, body: null },
    join: 'ok',
    again: 'ok',
    calls: [],
    uploads: [],
  };

  const pharmacy = { code: 'agnes-pharmacy', name: 'Agnes Pharmacy' };
  const okBody = (data) => ({ success: true, data });
  const refusalBody = (code, message) => ({ success: false, error: { code, message } });

  function startCloud() {
    const app = express();
    app.use(express.json());
    app.post('/api/v1/join/invite', (req, res) => {
      cloud.calls.push({ route: 'invite', body: req.body });
      res.status(cloud.check.status).json(cloud.check.body);
    });
    app.put('/api/v1/join', (req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        cloud.calls.push({ route: 'join', headers: { invite: req.get('X-Invite-Code'), device: req.get('X-Device-Id'), name: req.get('X-Device-Name') } });
        const file = path.join(DATA_DIR, `upload-${cloud.uploads.length + 1}.db`);
        fs.writeFileSync(file, Buffer.concat(chunks));
        cloud.uploads.push(file);
        if (cloud.join === 'ok') {
          res.status(201).json(okBody({ pharmacy, device: { id: 'device-1', name: req.get('X-Device-Name'), branchIds: [t.branch.id] }, token: TOKEN }));
        } else if (cloud.join === 'refuse') {
          res.status(403).json(refusalBody('CLOUD_NOT_IN_PLAN', "Cloud Sync isn't included in this pharmacy's plan."));
        } else if (cloud.join === 'error') {
          res.status(504).send('<html>Gateway timeout</html>');
        } else if (cloud.join === 'limited') {
          res.status(429).set('Retry-After', '60').json(refusalBody('TOO_MANY_REQUESTS', 'Too many requests came from this address. Try again in a minute.'));
        } else {
          // The connection drops before any answer
          req.socket.destroy();
        }
      });
    });
    app.post('/api/v1/join/again', (req, res) => {
      cloud.calls.push({ route: 'again', body: req.body });
      res.json(okBody({ pharmacy, device: { id: 'device-2', name: req.body.name, branchIds: [t.branch.id] }, token: `${TOKEN}-again` }));
    });
    app.get('/api/v1/sync/hello', (req, res) => {
      cloud.calls.push({ route: 'hello', auth: req.get('Authorization') });
      if (!String(req.get('Authorization')).startsWith(`Bearer ${TOKEN}`)) {
        return res.status(401).json(refusalBody('DEVICE_NOT_LINKED', "This PC's link to the cloud doesn't work any more."));
      }
      return res.json(okBody({ pharmacy, device: {}, serverTime: new Date().toISOString() }));
    });
    return new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
  }

  const linkFile = () => path.join(DATA_DIR, 'cloud-link.json');
  const readLinkFile = () => (fs.existsSync(linkFile()) ? JSON.parse(fs.readFileSync(linkFile(), 'utf8')) : null);
  const capture = async () => Number((await t.db('sync_state').where('id', 1).first()).capture);
  const outbox = async () => Number((await t.db('sync_outbox').count({ count: '*' }).first()).count);
  const join = (invite = INVITE) => t.request('POST', '/cloud/join', { body: invite ? { invite } : {} });
  const overview = async () => (await t.request('GET', '/cloud')).body.data;

  function queryUpload(file, sql) {
    const copy = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return copy.prepare(sql).all();
    } finally {
      copy.close();
    }
  }

  before(async () => {
    cloudServer = await startCloud();
    process.env.ADUROFIE_CLOUD_URL = `http://127.0.0.1:${cloudServer.address().port}`;
    t = await startTestServer({ dataDir: DATA_DIR });
    await t.db('branches').where('id', t.branch.id).update({ code: 'ACC' });
  });

  after(async () => {
    delete process.env.ADUROFIE_CLOUD_URL;
    if (t) await t.close();
    if (cloudServer) await new Promise((resolve) => cloudServer.close(resolve));
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  // Each test starts from a PC that hasn't joined
  beforeEach(async () => {
    fs.rmSync(linkFile(), { force: true });
    await t.db('sync_state').where('id', 1).update({ capture: 0, applying: 0 });
    await t.db('sync_outbox').del();
    cloud.check = { status: 200, body: okBody({ pharmacyCode: pharmacy.code, name: pharmacy.name, expiresAt: '2099-01-01T00:00:00.000Z', joined: false }) };
    cloud.join = 'ok';
    cloud.calls.length = 0;
  });

  it('says what is missing before joining: the cloud, the plan, branch codes, the right person', async () => {
    const address = process.env.ADUROFIE_CLOUD_URL;
    delete process.env.ADUROFIE_CLOUD_URL;
    try {
      const closed = await overview();
      assert.equal(closed.available, false);
      assert.equal(closed.state, 'not_joined');
      assert.equal((await join()).body.error.code, 'CLOUD_NOT_AVAILABLE');
    } finally {
      process.env.ADUROFIE_CLOUD_URL = address;
    }

    const ready = await overview();
    assert.deepEqual(
      { available: ready.available, inPlan: ready.inPlan, state: ready.state, branchesWithoutCode: ready.branchesWithoutCode, recording: ready.recording },
      { available: true, inPlan: true, state: 'not_joined', branchesWithoutCode: [], recording: false }
    );

    await t.db('branches').insert({ id: 'branch-2', organization_id: t.organization.id, name: 'Kumasi', is_active: 1, created_at: new Date().toISOString() });
    try {
      assert.deepEqual((await overview()).branchesWithoutCode, ['Kumasi']);
      const refused = await join();
      assert.equal(refused.status, 400);
      assert.equal(refused.body.error.code, 'BRANCH_CODE_REQUIRED');
      assert.match(refused.body.error.message, /Kumasi/);
    } finally {
      await t.db('branches').where('id', 'branch-2').del();
    }

    // Cashiers can't; nor can a plan without Cloud Sync
    assert.equal((await t.request('GET', '/cloud', { as: 'cashier' })).status, 403);
    await t.request('POST', '/licenses/store', { body: t.storeBody({ licenseKey: 'TEST-NO-CLOUD-0001', features: { ...FULL_PLAN, cloudSync: false } }) });
    try {
      assert.equal((await overview()).inPlan, false);
      const refused = await join();
      assert.equal(refused.status, 403);
      assert.equal(refused.body.error.code, 'FEATURE_NOT_IN_PLAN');
      assert.equal((await t.request('POST', '/cloud/invite', { body: { invite: INVITE } })).body.error.code, 'FEATURE_NOT_IN_PLAN');
    } finally {
      await t.useFullPlan();
    }
    assert.equal(cloud.calls.length, 0, 'nothing was asked of the cloud');
    assert.equal(await capture(), 0);
  });

  it('asks the cloud what an invite joins, sending this PC\'s device id and the id of its signed licence', async () => {
    const answer = await t.request('POST', '/cloud/invite', { body: { invite: 'abcd efgh jkmn pqrs' } });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.data.pharmacyCode, 'agnes-pharmacy');
    // licence-test: the test licence's id (test/licenceSigning.js)
    assert.deepEqual(cloud.calls, [{ route: 'invite', body: { invite: INVITE, deviceId: t.deviceId, licenceId: 'licence-test' } }]);

    const garbled = await t.request('POST', '/cloud/invite', { body: { invite: 'ABCD-EFGH' } });
    assert.equal(garbled.status, 400);
    assert.equal(cloud.calls.length, 1, 'a code that can\'t be one is never sent');

    cloud.check = { status: 410, body: refusalBody('INVITE_EXPIRED', 'That invite code has run out. Ask Adurofie for a new one.') };
    const expired = await t.request('POST', '/cloud/invite', { body: { invite: INVITE } });
    assert.equal(expired.status, 410);
    assert.equal(expired.body.error.message, 'That invite code has run out. Ask Adurofie for a new one.');
  });

  it('joins: the copy sent holds the data, recording starts in the same moment, and the link stays outside the database', async () => {
    const product = await t.createProduct({ name: 'Paracetamol before joining' });
    const answer = await join();
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.data.state, 'joined');
    assert.deepEqual(answer.body.data.pharmacy, pharmacy);

    // The copy: the pharmacy's data, taken with recording already on and
    // nothing recorded yet
    const [sent] = cloud.uploads.slice(-1);
    assert.deepEqual(queryUpload(sent, `SELECT name FROM products WHERE id = '${product.id}'`), [{ name: 'Paracetamol before joining' }]);
    assert.deepEqual(queryUpload(sent, 'SELECT capture FROM sync_state'), [{ capture: 1 }]);
    assert.deepEqual(queryUpload(sent, 'SELECT COUNT(*) AS n FROM sync_outbox'), [{ n: 0 }]);
    assert.deepEqual(queryUpload(sent, 'PRAGMA journal_mode'), [{ journal_mode: 'delete' }]);
    const sentWith = cloud.calls.find((call) => call.route === 'join').headers;
    assert.equal(sentWith.invite, INVITE);
    assert.equal(sentWith.device, t.deviceId);
    assert.equal(sentWith.name, os.hostname().slice(0, 100));

    // From now on every change is recorded: the first is the join's own audit entry
    assert.equal(await capture(), 1);
    assert.deepEqual(await t.db('sync_outbox').pluck('table_name'), ['audit_logs']);
    const customer = await t.request('POST', '/customers', { body: { full_name: 'Ama Mensah', phone: '0244000001' } });
    assert.equal(customer.status, 201, JSON.stringify(customer.body));
    assert.ok((await t.db('sync_outbox').pluck('table_name')).includes('customers'));
    assert.equal((await overview()).waitingChanges, await outbox());

    // The token is in cloud-link.json, never in pharmacy.db (a backup carries none)
    const link = readLinkFile();
    assert.equal(link.state, 'joined');
    assert.equal(link.token, TOKEN);
    // The copy the cloud got carries the join id the link keeps (services/cloudSync.js
    // stops sending once the data no longer has it)
    assert.match(link.joinId, /^[0-9a-f-]{36}$/);
    assert.equal(link.pushedSeq, 0);
    assert.deepEqual(queryUpload(sent, 'SELECT join_id, pushed_seq, pull_cursor FROM sync_state'), [{ join_id: link.joinId, pushed_seq: 0, pull_cursor: null }]);
    assert.equal((await t.db('sync_state').where('id', 1).first()).join_id, link.joinId);
    assert.deepEqual((await overview()).sync, {
      lastPushAt: null,
      lastError: null,
      refusedTotal: 0,
      stopped: null,
      lastFetchAt: null,
      fetchError: null,
      fetchRefusedTotal: 0,
    });
    const settings = await t.db('system_settings').select('setting_value');
    assert.ok(!JSON.stringify(settings).includes(TOKEN));
    // The cloud heard from this PC at once, so the invite can't make another token
    assert.ok(cloud.calls.some((call) => call.route === 'hello' && call.auth === `Bearer ${TOKEN}`));
    const audit = await t.db('audit_logs').where({ entity_type: 'cloud', action: 'join' }).first();
    assert.match(audit.description, /Joined the cloud as agnes-pharmacy/);

    const connection = await t.request('GET', '/cloud/connection');
    assert.equal(connection.body.data.ok, true);
    assert.equal((await join()).body.error.code, 'ALREADY_JOINED');
  });

  it("a copy that can't be made (a backup running) sends nothing and leaves the PC as it was", async () => {
    let release;
    const backup = backups.withJobLock('manual', () => new Promise((resolve) => { release = resolve; }));
    try {
      const busy = await join();
      assert.equal(busy.status, 409, JSON.stringify(busy.body));
      assert.equal(busy.body.error.code, 'JOB_IN_PROGRESS');
    } finally {
      release();
      await backup;
    }
    assert.equal(cloud.calls.some((call) => call.route === 'join'), false, 'nothing was sent');
    assert.equal(await capture(), 0);
    assert.equal(readLinkFile(), null);
    assert.equal((await overview()).state, 'not_joined');
    assert.equal((await join()).status, 200, 'it joins once the backup is done');
  });

  it('a refusal from the cloud stops recording and leaves the PC as it was', async () => {
    cloud.join = 'refuse';
    const refused = await join();
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, 'CLOUD_NOT_IN_PLAN');
    assert.equal(await capture(), 0);
    assert.equal(await outbox(), 0);
    assert.equal(readLinkFile(), null);
    assert.equal((await overview()).state, 'not_joined');
  });

  it('no answer: the PC keeps recording, and trying again finishes the join without losing what was sold meanwhile', async () => {
    cloud.join = 'drop';
    const unsure = await join();
    assert.equal(unsure.status, 502);
    assert.equal(unsure.body.error.code, 'CLOUD_JOIN_UNSURE');
    const waiting = await overview();
    assert.equal(waiting.state, 'joining');
    assert.equal(waiting.invite.pharmacyCode, 'agnes-pharmacy');
    assert.equal(await capture(), 1);

    // Sold meanwhile: recorded
    await t.request('POST', '/customers', { body: { full_name: 'Kofi Boateng', phone: '0244000002' } });
    const recorded = await t.db('sync_outbox').orderBy('seq').pluck('seq');
    assert.ok(recorded.length >= 1);

    // The cloud had joined it after all: this PC only gets its token
    cloud.check = { status: 200, body: okBody({ pharmacyCode: pharmacy.code, name: pharmacy.name, expiresAt: '2099-01-01T00:00:00.000Z', joined: true }) };
    const uploadsBefore = cloud.uploads.length;
    const finished = await join(null);
    assert.equal(finished.status, 200, JSON.stringify(finished.body));
    assert.equal(finished.body.data.state, 'joined');
    assert.equal(cloud.uploads.length, uploadsBefore, 'no second copy');
    assert.deepEqual(cloud.calls.find((call) => call.route === 'again').body, { invite: INVITE, deviceId: t.deviceId, name: os.hostname().slice(0, 100) });
    assert.equal(readLinkFile().token, `${TOKEN}-again`);
    const kept = await t.db('sync_outbox').whereIn('seq', recorded).count({ count: '*' }).first();
    assert.equal(Number(kept.count), recorded.length, 'what was recorded meanwhile is kept, to be sent');
  });

  it('no answer, and the cloud never made it: trying again sends a new copy', async () => {
    cloud.join = 'error';
    assert.equal((await join()).body.error.code, 'CLOUD_JOIN_UNSURE');
    await t.request('POST', '/customers', { body: { full_name: 'Esi Owusu', phone: '0244000003' } });
    assert.ok((await outbox()) >= 1);

    // Still being added on the cloud: not a refusal, still joining
    cloud.check = { status: 409, body: refusalBody('JOIN_UNDER_WAY', "The cloud is still adding this pharmacy's data. Wait a few minutes and try again.") };
    const underWay = await join(null);
    assert.equal(underWay.body.error.code, 'JOIN_UNDER_WAY');
    assert.equal((await overview()).state, 'joining');
    assert.equal(await capture(), 1);

    cloud.check = { status: 200, body: okBody({ pharmacyCode: pharmacy.code, name: pharmacy.name, expiresAt: '2099-01-01T00:00:00.000Z', joined: false }) };
    cloud.join = 'ok';
    const uploadsBefore = cloud.uploads.length;
    const finished = await join(null);
    assert.equal(finished.body.data.state, 'joined');
    assert.equal(cloud.uploads.length, uploadsBefore + 1);
    // The new copy holds everything: the records before it went (only the
    // join's own audit entry is recorded after it)
    assert.equal(queryUpload(cloud.uploads.at(-1), "SELECT COUNT(*) AS n FROM customers WHERE full_name = 'Esi Owusu'")[0].n, 1);
    assert.deepEqual(await t.db('sync_outbox').pluck('table_name'), ['audit_logs']);
  });

  it("the cloud's limit on requests (429) is never a refusal: a PC joining stays joining and keeps recording", async () => {
    cloud.join = 'drop';
    assert.equal((await join()).body.error.code, 'CLOUD_JOIN_UNSURE');
    await t.request('POST', '/customers', { body: { full_name: 'Yaw Mensah', phone: '0244000004' } });
    const recorded = await outbox();
    assert.ok(recorded >= 1);

    // Turned away when asking about the invite again: the cloud may have it
    cloud.check = { status: 429, body: refusalBody('TOO_MANY_JOIN_TRIES', "Too many codes that didn't work came from this address. Try again in 15 minutes.") };
    const asked = await join(null);
    assert.equal(asked.status, 429);
    assert.equal(asked.body.error.code, 'TOO_MANY_JOIN_TRIES');
    assert.match(asked.body.error.message, /Try again in 15 minutes/);
    assert.equal((await overview()).state, 'joining');
    assert.equal(await capture(), 1);
    assert.equal(await outbox(), recorded);

    // Turned away when sending the copy: said as it is (not "the answer didn't arrive"), still joining
    cloud.check = { status: 200, body: okBody({ pharmacyCode: pharmacy.code, name: pharmacy.name, expiresAt: '2099-01-01T00:00:00.000Z', joined: false }) };
    cloud.join = 'limited';
    const sent = await join(null);
    assert.equal(sent.status, 429);
    assert.equal(sent.body.error.code, 'TOO_MANY_REQUESTS');
    assert.equal((await overview()).state, 'joining');
    assert.equal(await capture(), 1);

    cloud.join = 'ok';
    assert.equal((await join(null)).body.data.state, 'joined');
  });

  it('a kept invite the cloud now refuses stops the join; so does giving up', async () => {
    cloud.join = 'drop';
    await join();
    cloud.check = { status: 409, body: refusalBody('INVITE_USED', 'That invite code has been used. Ask Adurofie for a new one.') };
    const refused = await join(null);
    assert.equal(refused.body.error.code, 'INVITE_USED');
    assert.equal((await overview()).state, 'not_joined');
    assert.equal(await capture(), 0);
    assert.equal(await outbox(), 0);

    cloud.check = { status: 200, body: okBody({ pharmacyCode: pharmacy.code, name: pharmacy.name, expiresAt: '2099-01-01T00:00:00.000Z', joined: false }) };
    await join();
    assert.equal((await overview()).state, 'joining');
    const stopped = await t.request('POST', '/cloud/stop', {});
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.data.state, 'not_joined');
    assert.equal(await capture(), 0);
    assert.equal(await outbox(), 0);
    assert.equal(readLinkFile(), null);
    assert.ok(await t.db('audit_logs').where({ entity_type: 'cloud', action: 'stop_joining' }).first());
    assert.equal((await t.request('POST', '/cloud/stop', {})).body.error.code, 'NOT_JOINING');
  });
});
