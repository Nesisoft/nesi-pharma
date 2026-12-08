/**
 * Products, packs, categories, settings, branches and recalls on a joined PC
 * (services/cloudFirst.js, services/cloudFirstProducts.js; cloud phase 3 step
 * 4, second part): passed to a stand-in cloud, which answers as
 * test/pcChanges.test.js shows the real one does, and fetched back before
 * the PC answers. What matters most: one place decides (nothing is saved on
 * the PC itself), nothing is saved while the cloud can't be reached, and what
 * is the branch's own (its pack prices, a CSV import's stock, each PC's own
 * settings) stays on the PC and goes up as its change.
 *
 * A PC is the desktop app: SQLite.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { startTestServer, sqliteOnly } from './harness.js';
import { generateId, now } from '../src/utils/helpers.js';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-cloud-first-'));
const TOKEN = 'device-token-from-the-cloud-0123456789';
const JOIN_ID = '0b6a3c1e-1111-4222-8333-555566667777';

describe('Changes saved on the cloud first', { skip: sqliteOnly('a PC is the desktop app') }, () => {
  let t;
  let cloudServer;
  let cloudUrl;
  let sync;
  // What the stand-in cloud does and saw. act(req): { status, body, changes }
  const cloud = { acts: [], pullQueue: [], mark: 100, upTo: 101, act: null, drop: false };

  function startCloud() {
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.post('/api/v1/sync/push', (req, res) => {
      res.json({ success: true, data: { acked: req.body.toSeq, applied: req.body.changes.length, older: 0, ignored: 0, refusedCount: 0, refused: [], refusedTotal: 0, serverTime: new Date().toISOString() } });
    });
    app.get('/api/v1/sync/pull', (req, res) => {
      const changes = cloud.pullQueue.shift() || [];
      res.json({ success: true, data: { cursor: `1:${Date.now()}`, full: false, changes, serverTime: new Date().toISOString(), upTo: String(cloud.upTo) } });
    });
    app.use('/api/v1/sync/act', (req, res) => {
      cloud.acts.push({ method: req.method, path: req.path, body: req.body, user: req.get('X-Acting-User'), auth: req.get('Authorization') });
      if (cloud.drop) return req.socket.destroy();
      const reply = cloud.act(req);
      if (reply.changes?.length) cloud.pullQueue.push(reply.changes);
      res.set('X-Committed-Before', String(cloud.mark));
      return res.status(reply.status).json(reply.body);
    });
    return new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
  }

  const linkFile = () => path.join(DATA_DIR, 'cloud-link.json');
  const writeLinkFile = (link) => fs.writeFileSync(linkFile(), JSON.stringify(link));
  function joinedLink(sync = {}) {
    return {
      state: 'joined',
      cloudUrl,
      pharmacy: { code: 'agnes-pharmacy', name: 'Agnes Pharmacy' },
      device: { id: 'device-1', name: 'FRONT-DESK', branchIds: [t.branch.id] },
      token: TOKEN,
      joinedAt: new Date().toISOString(),
      joinId: JOIN_ID,
      pushedSeq: 0,
      sync: { lastPushAt: null, lastError: null, refusedTotal: 0, stopped: null, ...sync },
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

  beforeEach(async () => {
    sync.resetCloudSyncForTests();
    sync.configureCloudSync({ catchUpMs: 1500, catchUpPollMs: 20 });
    await t.db('sync_outbox').del();
    await t.db('sync_state').where('id', 1).update({ capture: 1, applying: 0, join_id: JOIN_ID, pushed_seq: 0, pull_cursor: null });
    writeLinkFile(joinedLink());
    Object.assign(cloud, { mark: 100, upTo: 101, drop: false, act: null });
    cloud.acts.length = 0;
    cloud.pullQueue.length = 0;
  });

  const fromCloud = (table, row) => ({ table, key: [row.id], op: 'upsert', changedAt: new Date().toISOString(), row });
  const recorded = async (table) => (await t.db('sync_outbox').where('table_name', table)).map((entry) => JSON.parse(entry.row_key));
  const productRow = (fields = {}) => ({
    id: generateId(),
    organization_id: t.organization.id,
    name: 'A product',
    reorder_level: 10,
    is_active: 1,
    created_at: now(),
    updated_at: now(),
    ...fields,
  });
  // The cloud saving a product (and its packs) from the body it was sent
  const savesProduct = (req, fields = {}) => {
    const row = productRow({ name: req.body.name, unit_of_measure: req.body.unit_of_measure || null, ...fields });
    const packs = (req.body.packs || []).map((pack) => ({
      id: generateId(),
      product_id: row.id,
      name: pack.name,
      size: pack.size,
      barcode: null,
      selling_price: pack.selling_price ? t.stored(Number(pack.selling_price)) : null,
      created_at: now(),
      updated_at: now(),
    }));
    return {
      status: 201,
      body: { success: true, data: { ...row, packs: packs.map((pack) => ({ id: pack.id, name: pack.name, size: pack.size, barcode: null, selling_price: Number(req.body.packs.find((p) => p.size === pack.size).selling_price) || null, branch_price: null })) } },
      changes: [fromCloud('products', row), ...packs.map((pack) => fromCloud('product_packs', pack))],
    };
  };
  const categoryRow = (name) => ({ id: generateId(), organization_id: t.organization.id, name, is_active: 1, created_at: now(), updated_at: now() });
  const savesCategory = (req) => {
    const row = categoryRow(req.body.name);
    return { status: 201, body: { success: true, data: row }, changes: [fromCloud('product_categories', row)] };
  };

  it("a PC that hasn't joined saves products itself, as before", async () => {
    fs.rmSync(linkFile(), { force: true });
    const made = await t.request('POST', '/products', { body: { name: 'Saved Here' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.ok(await t.db('products').where('id', made.body.data.id).first());
    assert.equal(cloud.acts.length, 0);
  });

  it('passes a new product to the cloud as the signed-in user, and answers once it is back here', async () => {
    cloud.act = (req) => savesProduct(req);
    const made = await t.request('POST', '/products', { body: { name: 'Ibuprofen 200mg', unit_of_measure: 'Tablets' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.notice, undefined);
    const [sent] = cloud.acts;
    assert.deepEqual([sent.method, sent.path, sent.user, sent.auth], ['POST', '/products', t.users.admin.id, `Bearer ${TOKEN}`]);
    const here = await t.db('products').where('id', made.body.data.id).first();
    assert.equal(here?.name, 'Ibuprofen 200mg', 'fetched back before the answer');
    assert.deepEqual(await recorded('products'), [], "the cloud's change isn't sent back");
  });

  it("keeps the branch's own pack prices on this PC, saved once the product is back and sent up as its change", async () => {
    cloud.act = (req) => savesProduct(req);
    const made = await t.request('POST', '/products', {
      body: { name: 'Paracetamol 500mg', unit_of_measure: 'Tablets', packs: [{ name: 'Strip', size: 10, selling_price: '6.00', branch_price: '5.50' }] },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(Object.hasOwn(cloud.acts[0].body.packs[0], 'branch_price'), false, "the cloud doesn't get the branch's price");
    const [pack] = await t.db('product_packs').where('product_id', made.body.data.id);
    const price = await t.db('branch_pack_prices').where({ pack_id: pack.id, branch_id: t.branch.id }).first();
    assert.equal(t.cedis(price.selling_price), 5.5);
    assert.deepEqual(await recorded('branch_pack_prices'), [[pack.id, t.branch.id]], 'goes up as this PC\'s change');
    assert.equal(made.body.data.packs[0].branch_price, 5.5, 'the answer has this branch\'s price');
    assert.ok(await t.db('audit_logs').where({ entity_id: made.body.data.id, description: "Changed this branch's pack prices of Paracetamol 500mg" }).first());

    // Without the permission to change prices: refused before anything is sent
    await t.setPermission('pharmacist', 'inventory.edit_prices', false);
    try {
      const refused = await t.request('PUT', `/products/${made.body.data.id}`, {
        as: 'pharmacist',
        body: { packs: [{ id: pack.id, name: 'Strip', size: 10, selling_price: '6.00', branch_price: '5.00' }] },
      });
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(cloud.acts.length, 1);
    } finally {
      await t.setPermission('pharmacist', 'inventory.edit_prices', true);
    }
  });

  it("refuses while the cloud can't be reached or the PC stopped syncing, saving nothing; the screens are told", async () => {
    const lock = async () => (await t.request('GET', '/cloud/lock', { as: 'cashier' })).body.data;
    assert.deepEqual(await lock(), { throughCloud: true, locked: false, code: null, message: null });

    cloud.drop = true;
    const offline = await t.request('POST', '/product-categories', { body: { name: 'Offline Category' } });
    assert.equal(offline.status, 503, JSON.stringify(offline.body));
    assert.equal(offline.body.error.code, 'CLOUD_UNREACHABLE');
    assert.match(offline.body.error.message, /Nothing was saved/);
    assert.equal(await t.db('product_categories').where('name', 'Offline Category').first(), undefined);

    writeLinkFile(joinedLink({ lastError: { code: 'CLOUD_UNREACHABLE', message: "Can't reach the cloud", at: now() } }));
    const offlineLock = await lock();
    assert.equal(offlineLock.locked, true);
    assert.equal(offlineLock.code, 'CLOUD_UNREACHABLE');
    assert.match(offlineLock.message, /can't reach the cloud/);

    writeLinkFile(joinedLink({ stopped: { code: 'DATA_RESTORED', message: 'Restored', at: now() } }));
    const asked = cloud.acts.length;
    const stopped = await t.request('POST', '/product-categories', { body: { name: 'Stopped Category' } });
    assert.equal(stopped.status, 409);
    assert.equal(stopped.body.error.code, 'CLOUD_SYNC_STOPPED');
    assert.equal(cloud.acts.length, asked, 'not even asked');
    assert.equal((await lock()).code, 'CLOUD_SYNC_STOPPED');

    fs.rmSync(linkFile(), { force: true });
    assert.deepEqual(await lock(), { throughCloud: false, locked: false, code: null, message: null });
  });

  it("passes the cloud's refusals on as they are, but never a 401, which would sign the user out", async () => {
    cloud.act = () => ({ status: 400, body: { success: false, error: { code: 'VALIDATION_ERROR', message: 'Category name is required' } } });
    const invalid = await t.request('POST', '/product-categories', { body: {} });
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body.error, { code: 'VALIDATION_ERROR', message: 'Category name is required' });

    cloud.act = () => ({ status: 401, body: { success: false, error: { code: 'DEVICE_NOT_LINKED', message: 'Unknown token' } } });
    const unlinked = await t.request('POST', '/product-categories', { body: { name: 'Unlinked' } });
    assert.equal(unlinked.status, 409);
    assert.equal(unlinked.body.error.code, 'DEVICE_NOT_LINKED');
  });

  it('answers with a notice when the change has not come back within the wait', async () => {
    cloud.act = (req) => savesCategory(req);
    // The cloud's answers don't reach the change yet
    cloud.upTo = 50;
    const made = await t.request('POST', '/product-categories', { body: { name: 'Coming Soon' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.body.notice, /Saved on the cloud/);
  });

  it("keeps each PC's own settings here, and passes the shared ones on", async () => {
    const own = await t.request('POST', '/system-settings', { body: { setting_key: 'feature_config', setting_value: { customers: true } } });
    assert.ok([200, 201].includes(own.status), JSON.stringify(own.body));
    assert.equal(cloud.acts.length, 0, 'the plan each PC keeps stays here');

    cloud.act = (req) => {
      const row = { id: generateId(), organization_id: t.organization.id, setting_key: req.body.setting_key, setting_value: req.body.setting_value, setting_type: 'string', created_at: now(), updated_at: now() };
      return { status: 201, body: { success: true, data: row }, changes: [fromCloud('system_settings', row)] };
    };
    const shared = await t.request('POST', '/system-settings', { body: { setting_key: 'receipt_footer', setting_value: 'Get well soon' } });
    assert.equal(shared.status, 201, JSON.stringify(shared.body));
    assert.equal(cloud.acts.length, 1);
    const saved = await t.db('system_settings').where({ organization_id: t.organization.id, setting_key: 'receipt_footer' }).first();
    assert.equal(saved.setting_value, 'Get well soon');
  });

  it('Import CSV: new products go to the cloud without their stock, which this PC adds once they are back', async () => {
    cloud.act = (req) => {
      const rows = req.body.products.map((row) => productRow({ name: row.name, strength: row.strength || null, dosage_form: row.dosage_form || null }));
      return {
        status: 201,
        body: { success: true, data: { imported: true, summary: { productsToCreate: rows.length, batchesToAdd: 0 } } },
        changes: rows.map((row) => fromCloud('products', row)),
      };
    };
    const file = [{ row: 2, name: 'Cetirizine 10mg', quantity: '20', batch_number: 'CT-1', expiry_date: '2099-01-31', cost_price: '1.00', selling_price: '2.00' }];
    const imported = await t.request('POST', '/products/bulk', { body: { products: file, fileName: 'stock.csv' } });
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    assert.equal(imported.body.data.imported, true);
    assert.equal(imported.body.data.summary.productsToCreate, 1);
    assert.equal(imported.body.data.summary.batchesToAdd, 1);
    const [sent] = cloud.acts;
    assert.equal(sent.path, '/products/bulk');
    for (const column of ['quantity', 'batch_number', 'expiry_date', 'cost_price', 'selling_price']) {
      assert.equal(Object.hasOwn(sent.body.products[0], column), false, `${column} stays here`);
    }
    const product = await t.db('products').where({ organization_id: t.organization.id, name: 'Cetirizine 10mg' }).first();
    const batch = await t.db('inventory').where({ product_id: product.id, batch_number: 'CT-1' }).first();
    assert.equal(batch.branch_id, t.branch.id);
    assert.equal(Number(batch.quantity_in_stock), 20);
    assert.deepEqual(await recorded('inventory'), [[batch.id]], 'the stock goes up as this PC\'s change');
    assert.deepEqual(await recorded('products'), []);

    // "Check file", and a file of products this PC has, are done here: even offline
    cloud.drop = true;
    const checked = await t.request('POST', '/products/bulk', { body: { products: [{ ...file[0], batch_number: 'CT-2' }], dryRun: true } });
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    const stockOnly = await t.request('POST', '/products/bulk', { body: { products: [{ ...file[0], batch_number: 'CT-2' }] } });
    assert.equal(stockOnly.status, 201, JSON.stringify(stockOnly.body));
    assert.equal(stockOnly.body.data.summary.productsToCreate, 0);
    assert.ok(await t.db('inventory').where({ product_id: product.id, batch_number: 'CT-2' }).first());
    assert.equal(cloud.acts.length, 1, 'nothing more for the cloud');

    // A new product offline: refused, nothing saved, not even its stock
    const newOffline = await t.request('POST', '/products/bulk', { body: { products: [{ ...file[0], name: 'Loratadine 10mg', batch_number: 'LR-1' }] } });
    assert.equal(newOffline.status, 503);
    assert.equal(await t.db('products').where('name', 'Loratadine 10mg').first(), undefined);
  });

  it("records a recall on the cloud; this PC holds its own batches when the recall is back, and answers with it", async () => {
    const product = await t.createProduct({ name: 'Recalled Syrup' });
    const batch = await t.createBatch(product, { batch_number: 'LOT-CF-1' });
    await t.db('sync_outbox').del();
    cloud.act = (req) => {
      const row = {
        id: generateId(),
        organization_id: t.organization.id,
        recall_number: 'RC-2026-0042',
        product_id: req.body.product_id,
        batch_number: req.body.batch_number,
        reason: req.body.reason,
        source: req.body.source || 'internal',
        reference: null,
        status: 'open',
        created_by: req.get('X-Acting-User'),
        closed_by: null,
        closed_at: null,
        closing_notes: null,
        release_on_close: 0,
        created_at: now(),
        updated_at: now(),
      };
      return { status: 201, body: { success: true, data: { ...row, product_name: 'Recalled Syrup' } }, changes: [fromCloud('recalls', row)] };
    };
    const made = await t.request('POST', '/recalls', { body: { product_id: product.id, batch_number: 'LOT-CF-1', reason: 'Manufacturer notice' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.data.recall_number, 'RC-2026-0042', 'numbered by the cloud');
    assert.equal(made.body.data.product_name, 'Recalled Syrup');
    const held = await t.db('inventory').where('id', batch.id).first();
    assert.equal(held.hold_status, 'quarantined');
    assert.equal(held.recall_id, made.body.data.id);
    assert.deepEqual(await recorded('inventory'), [[batch.id]], 'the hold goes up as this PC\'s change');
    assert.deepEqual(await recorded('recalls'), []);
  });
});
