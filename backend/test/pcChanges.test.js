// Products, packs, categories, settings, branches and recalls a joined PC
// passes to the cloud first (cloud phase 3 step 4, second part;
// routes/pcChanges.js). The test pharmacy's database stands for the
// pharmacy's database on the cloud, and a stand-in for the device check
// (middleware/deviceContext.js) names the PC. PostgreSQL only: the cloud runs
// on it. The PC's side is test/cloudFirst.test.js, and the whole way, a real
// PC and the real cloud, is in test/cloudJoin.test.js.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestServer } from './harness.js';
import { postgresOnly } from './postgresTestDatabase.js';
import { pcChangesRouter } from '../src/routes/pcChanges.js';
import { addApiErrorHandlers } from '../src/apiRoutes.js';
import { changesForPc } from '../src/services/syncPull.js';
import { keepDeviceBranches } from '../src/sync/branchPcs.js';
import { createLogger } from '../src/utils/logger.js';

const WAIT_MS = 15000;

describe('Changes a PC passes to the cloud first', { skip: postgresOnly('the cloud runs on PostgreSQL') }, () => {
  let t;
  let server;
  let base;
  const device = { device_id: 'pc-first-test-0001', branch_ids: '[]' };

  before(async () => {
    t = await startTestServer();
    device.branch_ids = JSON.stringify([t.branch.id]);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(
      '/api/v1/sync/act',
      (req, res, next) => {
        req.pharmacy = { id: 'pharmacy-1', code: 'test-pharmacy', name: 'Test Pharmacy', organizationId: t.organization.id };
        req.device = device;
        next();
      },
      pcChangesRouter()
    );
    addApiErrorHandlers(app, createLogger('pc-changes-test'));
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = `http://127.0.0.1:${server.address().port}/api/v1/sync/act`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await t?.close();
  });

  beforeEach(async () => {
    await t.db('sync_devices').del();
  });

  async function act(method, path, { as = 'admin', userId, body } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Acting-User': userId ?? t.users[as].id },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), mark: response.headers.get('x-committed-before') };
  }

  // The cursor past everything there is now
  async function caughtUp() {
    let cursor = '';
    for (;;) {
      const answer = await changesForPc(t.db, { device, after: cursor });
      cursor = answer.cursor;
      if (!answer.full) return cursor;
    }
  }

  // Fetch as the PC does until an answer that isn't full reaches the mark
  async function pullUntilMark(cursor, mark) {
    const changes = [];
    let at = cursor;
    const until = Date.now() + WAIT_MS;
    for (;;) {
      const answer = await changesForPc(t.db, { device, after: at });
      changes.push(...answer.changes);
      at = answer.cursor;
      assert.match(answer.upTo, /^\d+$/);
      if (!answer.full && BigInt(answer.upTo) >= BigInt(mark)) return changes;
      if (Date.now() > until) assert.fail('the change never came within reach of the mark');
      if (!answer.full) await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("saves a product as the PC's signed-in user, not as the PC's own change, so it comes down to that PC too", async () => {
    const start = await caughtUp();
    const made = await act('POST', '/products', { body: { name: 'Amoxicillin 500mg', unit_of_measure: 'Capsules', packs: [{ name: 'Strip', size: 10 }] } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.mark, /^\d+$/, 'the answer says how far a pull must reach');
    const productId = made.body.data.id;
    assert.equal((await t.db('products').where('id', productId).first()).name, 'Amoxicillin 500mg');
    const recorded = await t.db('sync_outbox').where({ table_name: 'products', row_key: JSON.stringify([productId]) }).first();
    assert.equal(recorded.origin, null);
    const audit = await t.db('audit_logs').where({ entity_type: 'product', entity_id: productId, action: 'create' }).first();
    assert.equal(audit.user_id, t.users.admin.id, 'made by the user, as on the cloud\'s own pages');

    const changes = await pullUntilMark(start, made.mark);
    assert.ok(changes.some((change) => change.table === 'products' && change.key[0] === productId), 'handed to the PC that asked');
    assert.ok(changes.some((change) => change.table === 'product_packs' && change.row?.product_id === productId));
  });

  it("refuses a user the cloud hasn't got or who is switched off, and checks the user's permissions", async () => {
    const before = await t.count('products');
    const unknown = await act('POST', '/products', { userId: 'no-such-user', body: { name: 'Nobody\'s product' } });
    assert.equal(unknown.status, 403);
    assert.equal(unknown.body.error.code, 'USER_NOT_ON_CLOUD');

    await t.db('users').where('id', t.users.pharmacist.id).update({ is_active: 0 });
    try {
      const off = await act('POST', '/products', { as: 'pharmacist', body: { name: 'Switched off' } });
      assert.equal(off.body.error.code, 'USER_NOT_ON_CLOUD');
    } finally {
      await t.db('users').where('id', t.users.pharmacist.id).update({ is_active: 1 });
    }

    const cashier = await act('POST', '/products', { as: 'cashier', body: { name: 'Not for cashiers' } });
    assert.equal(cashier.status, 403);
    assert.equal(cashier.body.error.code, 'FORBIDDEN');
    assert.equal(await t.count('products'), before, 'nothing saved');
  });

  it('takes only the changes a PC passes on', async () => {
    const sale = await act('POST', '/sales', { body: {} });
    assert.equal(sale.status, 404);
    assert.equal(sale.body.error.code, 'NOT_THROUGH_CLOUD');
  });

  it("can't save a branch's own pack price for a branch with a PC: that PC keeps it", async () => {
    await keepDeviceBranches(t.db, { deviceId: device.device_id, branchIds: [t.branch.id] });
    const name = `Priced here ${Date.now()}`;
    const refused = await act('POST', '/products', {
      body: { name, unit_of_measure: 'Tablets', packs: [{ name: 'Strip', size: 10, selling_price: '5.00', branch_price: '4.50' }] },
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, 'BRANCH_HAS_PC');
    assert.equal(await t.count('products', { name }), 0, 'the product went with it');

    // Without the branch's price (as the PC sends it), the product is saved
    const saved = await act('POST', '/products', { body: { name, unit_of_measure: 'Tablets', packs: [{ name: 'Strip', size: 10, selling_price: '5.00' }] } });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
  });
});
