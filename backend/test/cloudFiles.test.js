/**
 * Photos and scans travelling with sync, a joined PC's side
 * (services/cloudFiles.js; cloud phase 5), against a stand-in cloud that
 * answers as test/syncFiles.test.js shows the real one does. What matters
 * most: a row never reaches the cloud before its file, no answer keeps the
 * batch here, one bad file never stops sync, the photos the PC had when it
 * joined go a few at a time, and a PC fetches only the files of the records
 * it has.
 *
 * A PC is the desktop app: SQLite.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import express from 'express';
import { startTestServer, sqliteOnly } from './harness.js';
import { generateId, now } from '../src/utils/helpers.js';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-cloud-files-'));
const TOKEN = 'device-token-from-the-cloud-0123456789';
const JOIN_ID = '0b6a3c1e-1111-4222-8333-444455556666';
const HOUR = 60 * 60 * 1000;

const png = (size = 300) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(size)]);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const nameOf = (bytes) => `${sha(bytes)}.png`;

describe('Photos and scans going across with sync', { skip: sqliteOnly('a PC is the desktop app') }, () => {
  let t;
  let cloudServer;
  let cloudUrl;
  let sync;
  let files;
  // What the stand-in cloud has, does and saw
  const cloud = { files: new Map(), notForPc: new Set(), fileAnswer: 'ok', getAnswer: 'ok', events: [], pullQueue: [] };

  function startCloud() {
    const app = express();
    app.put('/api/v1/sync/files/:name', express.raw({ type: () => true, limit: '10mb' }), (req, res) => {
      cloud.events.push(['put', req.params.name]);
      if (cloud.fileAnswer === 'drop') return req.socket.destroy();
      if (cloud.fileAnswer === 'refuse') return res.status(415).json({ success: false, error: { code: 'ATTACHMENT_TYPE', message: "That isn't a PNG picture" } });
      const stored = !cloud.files.has(req.params.name);
      cloud.files.set(req.params.name, req.body);
      return res.status(stored ? 201 : 200).json({ success: true, data: { name: req.params.name, stored } });
    });
    app.use(express.json({ limit: '10mb' }));
    app.post('/api/v1/sync/files/missing', (req, res) => {
      cloud.events.push(['missing', req.body.files]);
      res.json({ success: true, data: { missing: req.body.files.filter((name) => !cloud.files.has(name)) } });
    });
    app.get('/api/v1/sync/files/:name', (req, res) => {
      cloud.events.push(['get', req.params.name]);
      if (cloud.getAnswer === 'error') return res.status(503).json({ success: false, error: { code: 'PHARMACY_UNAVAILABLE', message: 'Not now' } });
      if (cloud.notForPc.has(req.params.name)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Not for this PC' } });
      const bytes = cloud.files.get(req.params.name);
      if (!bytes) return res.status(404).json({ success: false, error: { code: 'FILE_NOT_HERE_YET', message: 'Not here yet' } });
      return res.type('application/octet-stream').send(bytes);
    });
    app.post('/api/v1/sync/push', (req, res) => {
      cloud.events.push(['push', req.body.changes.map((change) => change.table)]);
      res.json({
        success: true,
        data: { acked: req.body.toSeq, applied: req.body.changes.length, older: 0, ignored: 0, refusedCount: 0, refused: [], refusedTotal: 0, serverTime: new Date().toISOString() },
      });
    });
    app.get('/api/v1/sync/pull', (req, res) => {
      const changes = cloud.pullQueue.shift() || [];
      res.json({ success: true, data: { cursor: `0:${Date.now()}`, full: false, changes, serverTime: new Date().toISOString() } });
    });
    return new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
  }

  const linkFile = () => path.join(DATA_DIR, 'cloud-link.json');
  const readLinkFile = () => JSON.parse(fs.readFileSync(linkFile(), 'utf8'));
  const writeLinkFile = (link) => fs.writeFileSync(linkFile(), JSON.stringify(link));
  const storedHere = (bytes) => path.join(DATA_DIR, 'attachments', sha(bytes).slice(0, 2), nameOf(bytes));
  const events = (kind) => cloud.events.filter(([what]) => what === kind);

  before(async () => {
    cloudServer = await startCloud();
    cloudUrl = `http://127.0.0.1:${cloudServer.address().port}`;
    t = await startTestServer({ dataDir: DATA_DIR });
    sync = await import('../src/services/cloudSync.js');
    files = await import('../src/services/cloudFiles.js');
  });

  after(async () => {
    sync?.resetCloudSyncForTests();
    files?.resetCloudFilesForTests();
    if (t) await t.close();
    if (cloudServer) await new Promise((resolve) => cloudServer.close(resolve));
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  });

  // Each test starts from a PC that has just joined, with no photos
  beforeEach(async () => {
    sync.resetCloudSyncForTests();
    files.resetCloudFilesForTests();
    await t.db('attachments').del();
    await t.db('sync_outbox').del();
    await t.db('sync_state').where('id', 1).update({ capture: 1, applying: 0, join_id: JOIN_ID, pushed_seq: 0, pull_cursor: null });
    writeLinkFile({
      state: 'joined',
      cloudUrl,
      pharmacy: { code: 'agnes-pharmacy', name: 'Agnes Pharmacy' },
      device: { id: 'device-1', name: 'FRONT-DESK', branchIds: [t.branch.id] },
      token: TOKEN,
      joinedAt: new Date().toISOString(),
      joinId: JOIN_ID,
      pushedSeq: 0,
      sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: null },
      // Nothing from before it joined (each test says otherwise)
      files: { joinId: JOIN_ID, sentAfter: '', sentAll: true, fetchDue: false, waitingHere: 0, lastCheckAt: null, error: null },
    });
    Object.assign(cloud, { fileAnswer: 'ok', getAnswer: 'ok' });
    cloud.files.clear();
    cloud.notForPc.clear();
    cloud.events.length = 0;
    cloud.pullQueue.length = 0;
  });

  async function productPhoto(bytes = png(), thumbnail = null) {
    const product = await t.createProduct({ name: `Photo item ${crypto.randomBytes(3).toString('hex')}` });
    const added = await t.request('POST', '/attachments', {
      body: { entity_type: 'product', entity_id: product.id, data: bytes.toString('base64'), ...(thumbnail ? { thumbnail: thumbnail.toString('base64') } : {}) },
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    return { product, attachment: added.body.data, bytes };
  }

  // An attachment row as the cloud hands it out
  const attachmentFromCloud = (entityType, entityId, bytes, fields = {}) => ({
    table: 'attachments',
    key: [fields.id || generateId()],
    op: 'upsert',
    changedAt: new Date().toISOString(),
    row: {
      id: fields.id || generateId(),
      organization_id: t.organization.id,
      entity_type: entityType,
      entity_id: entityId,
      kind: entityType === 'prescription' ? 'scan' : entityType === 'organization' ? 'logo' : 'photo',
      sha256: sha(bytes),
      file_ext: 'png',
      mime_type: 'image/png',
      size_bytes: bytes.length,
      thumb_sha256: null,
      thumb_ext: null,
      original_name: null,
      created_by: null,
      created_at: now(),
      removed_at: null,
      removed_by: null,
      ...fields,
    },
  });
  const fixKeys = (change) => ({ ...change, key: [change.row.id] });

  it("sends a batch's photos before the batch, only those the cloud doesn't have", async () => {
    const preview = png(40);
    const first = await productPhoto(png(), preview);
    const second = await productPhoto();
    // The cloud has the second already (the same photo added elsewhere)
    cloud.files.set(nameOf(second.bytes), second.bytes);

    const result = await sync.syncWithCloud();
    assert.equal(result.outcome, 'sent', JSON.stringify(result));
    assert.deepEqual(
      events('put').map(([, name]) => name).sort(),
      [nameOf(first.bytes), nameOf(preview)].sort(),
      'the photo and its preview, not the one the cloud has'
    );
    assert.ok(cloud.files.get(nameOf(first.bytes)).equals(first.bytes));
    // Asked and sent before the rows that name them
    const order = cloud.events.map(([what]) => what);
    assert.ok(order.lastIndexOf('put') < order.indexOf('push'), order.join(' '));
    assert.ok(events('push')[0][1].includes('attachments'));
    assert.equal((await t.db('sync_outbox')).length, 0);
  });

  it('keeps the batch here while a photo gets no answer', async () => {
    await productPhoto();
    cloud.fileAnswer = 'drop';
    const result = await sync.syncWithCloud();
    assert.equal(result.outcome, 'failed');
    assert.equal(result.error.code, 'CLOUD_UNREACHABLE');
    assert.equal(events('push').length, 0, 'the rows wait for their files');
    assert.ok((await t.db('sync_outbox')).some((entry) => entry.table_name === 'attachments'));

    cloud.fileAnswer = 'ok';
    assert.equal((await sync.syncWithCloud()).outcome, 'sent');
    assert.equal(events('push').length, 1);
  });

  it("sends the rows when the cloud refuses a photo, or the PC doesn't have it", async () => {
    const refused = await productPhoto();
    const lost = await productPhoto();
    fs.rmSync(storedHere(lost.bytes));
    cloud.fileAnswer = 'refuse';
    const result = await sync.syncWithCloud();
    assert.equal(result.outcome, 'sent', JSON.stringify(result));
    assert.deepEqual(events('put').map(([, name]) => name), [nameOf(refused.bytes)], 'the lost one is not sent');
    assert.equal(events('push').length, 1);
    assert.ok(!cloud.files.has(nameOf(refused.bytes)));
  });

  it('sends the photos it had when it joined, a few at a time, then says so', async () => {
    const photos = [];
    for (let i = 0; i < 5; i += 1) photos.push(await productPhoto());
    // They came to the cloud in the PC's copy, not through the outbox
    await t.db('sync_outbox').del();
    writeLinkFile({ ...readLinkFile(), files: undefined });
    files.configureCloudFiles({ filesPerPass: 2 });
    const overview = async () => (await t.request('GET', '/cloud')).body.data.files;
    assert.equal((await overview()).sending, true);

    const passes = [];
    for (let i = 0; i < 5 && readLinkFile().files?.sentAll !== true; i += 1) {
      const result = await sync.syncWithCloud();
      passes.push(result.files?.sent);
      if (i === 0) assert.equal(result.files.more, true, 'more to come at once');
    }
    assert.deepEqual(passes, [2, 2, 1]);
    for (const photo of photos) assert.ok(cloud.files.get(nameOf(photo.bytes)).equals(photo.bytes));
    assert.equal(readLinkFile().files.sentAll, true);
    assert.deepEqual(await overview(), { sending: false, waitingHere: 0, error: null });

    // Nothing more to send: the next sync asks nothing
    cloud.events.length = 0;
    await sync.syncWithCloud();
    assert.equal(events('missing').length, 0);
  });

  it('fetches the files of the records on this PC, and only those', async () => {
    const product = await t.createProduct({ name: 'Paracetamol 500mg' });
    const rx = await t.request('POST', '/prescriptions', { body: { items: [{ product_id: product.id, quantity: 1 }] } });
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    const photo = png();
    const logo = png();
    const scan = png();
    const otherBranchScan = png();
    const notYet = png();
    for (const bytes of [photo, logo, scan, otherBranchScan]) cloud.files.set(nameOf(bytes), bytes);
    cloud.pullQueue.push(
      [
        attachmentFromCloud('product', product.id, photo),
        attachmentFromCloud('organization', t.organization.id, logo),
        attachmentFromCloud('prescription', rx.body.data.id, scan),
        // Another branch's prescription never comes to this PC
        attachmentFromCloud('prescription', generateId(), otherBranchScan),
        attachmentFromCloud('product', product.id, notYet, { removed_at: null }),
      ].map(fixKeys)
    );

    const result = await sync.syncWithCloud();
    assert.equal(result.fetch.outcome, 'fetched', JSON.stringify(result));
    assert.equal(result.files.fetched, 3, JSON.stringify(result.files));
    assert.equal(result.files.waiting, 1);
    for (const bytes of [photo, logo, scan]) assert.ok(fs.readFileSync(storedHere(bytes)).equals(bytes));
    assert.ok(!fs.existsSync(storedHere(otherBranchScan)));
    assert.ok(!events('get').some(([, name]) => name === nameOf(otherBranchScan)), "another branch's scan isn't asked for");
    assert.equal(readLinkFile().files.waitingHere, 1);
    assert.equal((await t.request('GET', '/cloud')).body.data.files.waitingHere, 1);

    // The one the cloud is waiting for: not asked again at once
    cloud.events.length = 0;
    cloud.files.set(nameOf(notYet), notYet);
    await sync.syncWithCloud();
    assert.equal(events('get').length, 0);
    // An hour later it is
    const later = new Date(Date.now() + HOUR + 1000);
    files.configureCloudFiles({ clock: () => later });
    const again = await sync.syncWithCloud();
    assert.equal(again.files.fetched, 1);
    assert.ok(fs.readFileSync(storedHere(notYet)).equals(notYet));
    assert.equal(readLinkFile().files.waitingHere, 0);
  });

  it("keeps fetching later when the cloud doesn't answer, and never keeps a wrong file", async () => {
    const product = await t.createProduct({ name: 'Ibuprofen 200mg' });
    const photo = png();
    // The cloud sends other bytes than the name says
    cloud.files.set(nameOf(photo), png());
    cloud.getAnswer = 'error';
    cloud.pullQueue.push([fixKeys(attachmentFromCloud('product', product.id, photo))]);

    const first = await sync.syncWithCloud();
    assert.equal(first.files.outcome, 'failed');
    assert.equal(readLinkFile().files.fetchDue, true, 'still to fetch');
    assert.equal((await t.request('GET', '/cloud')).body.data.files.error.code, 'PHARMACY_UNAVAILABLE');

    cloud.getAnswer = 'ok';
    const second = await sync.syncWithCloud();
    assert.equal(second.files.fetched, 0);
    assert.equal(second.files.waiting, 1);
    assert.ok(!fs.existsSync(storedHere(photo)), 'a file that does not match its name is not kept');
    assert.equal(readLinkFile().files.error, null);
  });

  it("says a picture is on its way while it isn't here yet", async () => {
    const product = await t.createProduct({ name: 'Vitamin C 1000mg' });
    const photo = png();
    cloud.pullQueue.push([fixKeys(attachmentFromCloud('product', product.id, photo))]);
    await sync.syncWithCloud();
    const [row] = await t.db('attachments').where('entity_id', product.id);
    const shown = await t.request('GET', `/attachments/${row.id}/file`);
    assert.equal(shown.status, 404);
    assert.equal(shown.body.error.code, 'ATTACHMENT_NOT_HERE_YET');

    // Not joined: the backup's message as before
    writeLinkFile({ ...readLinkFile(), state: 'joining' });
    assert.equal((await t.request('GET', `/attachments/${row.id}/file`)).body.error.code, 'ATTACHMENT_FILE_MISSING');
  });
});
