// Pruning the cloud's record of changes (services/outboxPruning.js): each
// row keeps, of each origin, its latest entry in (tx, seq) order (fetching)
// and its newest by changed_at (later change wins); a branch's records keep
// none. The test pharmacy's database stands for the pharmacy's database on
// the cloud. PostgreSQL only: the cloud runs on it. The cloud server's
// schedule, every pharmacy in its own database, is in
// test/cloudPharmacies.test.js.
import { startTestServer } from './harness.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { postgresOnly } from './postgresTestDatabase.js';
import { pruneOutbox, PRUNE_LOCK } from '../src/services/outboxPruning.js';
import { changesForPc } from '../src/services/syncPull.js';
import { receivePush } from '../src/services/syncPush.js';
import { lastMigrationName } from '../src/sync/schemaVersion.js';
import { generateId, now } from '../src/utils/helpers.js';

const MINUTE = 60 * 1000;
const WAIT_MS = 15000;
// A transaction that hasn't ended: far above any the server has given out
const STILL_RUNNING = '4611686018427387904';

describe("Pruning the cloud's record of changes", () => {
  it('runs on the cloud only: a PC removes what the cloud took', async () => {
    const pc = { client: { config: { client: 'better-sqlite3' } } };
    await assert.rejects(pruneOutbox(pc), /Only the cloud prunes/);
  });
});

describe("Pruning the cloud's record of changes", { skip: postgresOnly('the cloud runs on PostgreSQL') }, () => {
  let t;

  before(async () => {
    t = await startTestServer();
  });

  after(async () => {
    await t?.close();
  });

  describe('which entries go', () => {
    beforeEach(async () => {
      await t.db('sync_outbox').del();
    });

    // An entry as the capture trigger writes it, in a transaction that ended
    // (a small tx) unless said otherwise
    async function entry(table, id, { origin = null, tx, changedAt, op = 'upsert' }) {
      const [row] = await t
        .db('sync_outbox')
        .insert({ table_name: table, row_key: JSON.stringify([id]), op, origin, changed_at: changedAt, tx })
        .returning('seq');
      return Number(row.seq ?? row);
    }

    const left = async () => (await t.db('sync_outbox').orderBy('seq').pluck('seq')).map(Number);

    it("keeps each row's latest entry in (tx, seq) order and its newest by changed_at, of each origin; a branch's records keep none", async () => {
      const kept = [];
      // The cloud's own pages: its second change is both
      await entry('customers', 'c1', { tx: 10, changedAt: '2026-12-08T09:00:00.000Z' });
      kept.push(await entry('customers', 'c1', { tx: 11, changedAt: '2026-12-08T09:30:00.000Z' }));
      // A PC whose clock moved back: its newest by time came first
      await entry('customers', 'c1', { origin: 'pc-a', tx: 9, changedAt: '2026-12-08T08:00:00.000Z' });
      kept.push(await entry('customers', 'c1', { origin: 'pc-a', tx: 12, changedAt: '2026-12-08T09:20:00.000Z' }));
      kept.push(await entry('customers', 'c1', { origin: 'pc-a', tx: 13, changedAt: '2026-12-08T09:10:00.000Z', op: 'delete' }));
      // Another PC's only entry
      kept.push(await entry('customers', 'c1', { origin: 'pc-b', tx: 14, changedAt: '2026-12-08T09:40:00.000Z' }));
      // Each row on its own, each table on its own
      kept.push(await entry('customers', 'c2', { tx: 5, changedAt: '2026-12-08T07:00:00.000Z' }));
      kept.push(await entry('products', 'c1', { tx: 6, changedAt: '2026-12-08T07:00:00.000Z' }));
      // A branch's records: sales, and what the cloud did itself
      await entry('sales', 's1', { origin: 'pc-a', tx: 15, changedAt: '2026-12-08T09:00:00.000Z' });
      await entry('audit_logs', 'a1', { tx: 16, changedAt: '2026-12-08T09:00:00.000Z' });

      const result = await pruneOutbox(t.db);
      assert.deepEqual(result, { branchRecords: 2, superseded: 2, busy: false });
      assert.deepEqual(await left(), kept.sort((a, b) => a - b));
      assert.deepEqual(await pruneOutbox(t.db), { branchRecords: 0, superseded: 0, busy: false }, 'nothing more the second time');
    });

    it("leaves the entries of a transaction that hasn't ended: they neither go nor count as newer", async () => {
      const older = await entry('customers', 'c1', { tx: 20, changedAt: '2026-12-08T09:00:00.000Z' });
      const running = await entry('customers', 'c1', { tx: STILL_RUNNING, changedAt: '2026-12-08T09:30:00.000Z' });
      const sale = await entry('sales', 's1', { origin: 'pc-a', tx: STILL_RUNNING, changedAt: '2026-12-08T09:00:00.000Z' });

      assert.deepEqual(await pruneOutbox(t.db), { branchRecords: 0, superseded: 0, busy: false });
      assert.deepEqual(await left(), [older, running, sale]);
    });

    it('removes in batches, and stops while another pruning of the database runs', async () => {
      for (let i = 0; i < 25; i += 1) {
        await entry('customers', 'c1', { tx: 100 + i, changedAt: new Date(Date.UTC(2026, 11, 8, 9, i)).toISOString() });
        await entry('stock_movements', `m${i}`, { origin: 'pc-a', tx: 100 + i, changedAt: '2026-12-08T09:00:00.000Z' });
      }
      await t.db.transaction(async (trx) => {
        await trx.raw('SELECT pg_advisory_xact_lock(?::bigint)', [PRUNE_LOCK]);
        assert.deepEqual(await pruneOutbox(t.db, { batch: 10 }), { branchRecords: 0, superseded: 0, busy: true });
      });
      assert.equal((await left()).length, 50, 'nothing removed meanwhile');

      assert.deepEqual(await pruneOutbox(t.db, { batch: 10 }), { branchRecords: 25, superseded: 24, busy: false });
      const [last] = await t.db('sync_outbox').select('tx');
      assert.equal(Number(last.tx), 124, 'the latest entry, also the newest');
    });

    it('stops between batches when asked (the cloud server stopping)', async () => {
      for (let i = 0; i < 5; i += 1) {
        await entry('stock_movements', `m${i}`, { origin: 'pc-a', tx: 100 + i, changedAt: '2026-12-08T09:00:00.000Z' });
      }
      let batches = 0;
      const result = await pruneOutbox(t.db, { batch: 2, keepGoing: () => (batches += 1) <= 1 });
      assert.deepEqual(result, { branchRecords: 2, superseded: 0, busy: false });
      assert.equal((await left()).length, 3);
    });
  });

  describe('what the PCs still get', () => {
    const pcD = { device_id: 'pc-prune-test-000d', branch_ids: '[]' };
    const pcE = { device_id: 'pc-prune-test-000e', branch_ids: '[]' };
    const seqs = new Map();

    before(async () => {
      pcD.branch_ids = JSON.stringify([t.branch.id]);
      pcE.branch_ids = JSON.stringify([t.branch.id]);
    });

    // A batch as the PC sends it, its clock right (sent at the cloud's time)
    function push(device, changes, at = new Date()) {
      const fromSeq = (seqs.get(device.device_id) || 0) + 1;
      const toSeq = fromSeq + changes.length - 1;
      seqs.set(device.device_id, toSeq);
      const body = { fromSeq, toSeq, sentAt: at.toISOString(), schema: lastMigrationName(), licence: null, changes };
      return receivePush(t.db, { pharmacyCode: 'prune-test', organizationId: t.organization.id, device, body, at, stillLinked: async () => true });
    }

    const customerRow = (fields = {}) => ({
      id: generateId(),
      organization_id: t.organization.id,
      full_name: 'Esi Asante',
      phone: '0244000010',
      loyalty_points: 0,
      total_purchases: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
      ...fields,
    });
    const upsert = (row, changedAt) => ({ table: 'customers', key: [row.id], op: 'upsert', changedAt, row });

    // The cursor past everything there is now
    async function caughtUp(device) {
      let cursor = '';
      for (;;) {
        const answer = await changesForPc(t.db, { device, after: cursor });
        cursor = answer.cursor;
        if (!answer.full) return cursor;
      }
    }

    // Fetch from the cursor until the row comes (other tests' transactions
    // on the server can hold it back for a moment)
    async function fetchesRow(device, cursor, id) {
      const until = Date.now() + WAIT_MS;
      let at = cursor;
      for (;;) {
        const answer = await changesForPc(t.db, { device, after: at });
        if (answer.changes.some((change) => change.table === 'customers' && change.key[0] === id)) return true;
        if (answer.full) {
          at = answer.cursor;
          continue;
        }
        if (Date.now() > until) return false;
        at = cursor;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    // Prune until the row has only these many entries left (an entry of a
    // transaction the server still counts as running waits for the next go)
    async function pruneUntil(id, count) {
      const until = Date.now() + WAIT_MS;
      for (;;) {
        await pruneOutbox(t.db);
        const entries = await t.db('sync_outbox').where({ table_name: 'customers', row_key: JSON.stringify([id]) }).select('origin', 'changed_at', 'tx');
        if (entries.length <= count) return entries;
        if (Date.now() > until) assert.fail(`${entries.length} entries of the row still there`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    it('hands each PC a row another changed after its cursor, even when its own entry is the latest', async () => {
      await t.db('sync_devices').del();
      const fromD = await caughtUp(pcD);
      const fromE = await caughtUp(pcE);

      // Made and changed on the cloud's pages, then changed on PC E
      const made = await t.request('POST', '/customers', { body: { full_name: 'Yaw Boateng', phone: '0244000011' } });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const id = made.body.data.id;
      await t.db('customers').where('id', id).update({ phone: '0244000012' });
      const cloudLatest = await t.db('sync_outbox').where({ table_name: 'customers', row_key: JSON.stringify([id]) }).max('changed_at as at').first();
      const later = new Date(new Date(cloudLatest.at).getTime() + 1000);
      const row = await t.db('customers').where('id', id).first();
      const { rowid: _rowid, ...sent } = row;
      const pushed = await push(pcE, [upsert({ ...sent, phone: '0244000013' }, later.toISOString())], new Date(later.getTime() + 1000));
      assert.equal(pushed.applied, 1, JSON.stringify(pushed));

      // The cloud's first entry goes: its second, and PC E's, stay
      const entries = await pruneUntil(id, 2);
      assert.deepEqual(entries.map((entry) => entry.origin).sort(), [null, pcE.device_id].sort());

      assert.equal(await fetchesRow(pcE, fromE, id), true, "PC E gets the cloud's change, though its own came after");
      assert.equal(await fetchesRow(pcD, fromD, id), true);
    });

    it("skips a PC's change older than another PC's newest, though that PC changed the row again since", async () => {
      await t.db('sync_devices').del();
      const at = new Date();
      const ago = (minutes) => new Date(at.getTime() - minutes * MINUTE).toISOString();
      const customer = customerRow();
      // PC E made it, changed it 10 minutes ago, then (its clock moved back)
      // "20 minutes ago": its own changes aren't compared, so it is taken
      for (const [phone, minutes] of [
        ['0244000020', 30],
        ['0244000021', 10],
        ['0244000022', 20],
      ]) {
        const answer = await push(pcE, [upsert({ ...customer, phone }, ago(minutes))], at);
        assert.equal(answer.applied, 1, JSON.stringify(answer));
      }
      assert.equal((await t.db('customers').where('id', customer.id).first()).phone, '0244000022');

      // Its first entry goes; the latest (20 minutes ago) and the newest (10) stay
      const entries = await pruneUntil(customer.id, 2);
      assert.deepEqual(entries.map((entry) => entry.changed_at).sort(), [ago(20), ago(10)]);

      // PC D's change of 15 minutes ago is older than PC E's of 10 minutes ago
      const older = await push(pcD, [upsert({ ...customer, phone: '0244000023' }, ago(15))], at);
      assert.equal(older.older, 1, JSON.stringify(older));
      assert.equal((await t.db('customers').where('id', customer.id).first()).phone, '0244000022');
      const newer = await push(pcD, [upsert({ ...customer, phone: '0244000024' }, ago(5))], at);
      assert.equal(newer.applied, 1, JSON.stringify(newer));
      assert.equal((await t.db('customers').where('id', customer.id).first()).phone, '0244000024');
    });
  });
});
