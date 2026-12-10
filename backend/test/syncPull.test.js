// The cloud handing a PC the changes made elsewhere, and leaving the sales,
// stock and cash of a branch with a PC to that PC (cloud phase 3 step 4;
// services/syncPull.js, the guards in sync/changeCapture.js). The test
// pharmacy's database stands for the pharmacy's database on the cloud.
// PostgreSQL only: the cloud runs on it.
//
// The cloud hands out only changes of transactions that have all ended, and
// that is the whole server's, so another test file's open transaction can
// hold changes back for a moment: the tests fetch until what they wait for
// comes (pullUntil), and a row written last marks how far to look.
import { startTestServer } from './harness.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { postgresOnly } from './postgresTestDatabase.js';
import { changesForPc, parseCursor } from '../src/services/syncPull.js';
import { keepDeviceBranches, branchesWithPc } from '../src/sync/branchPcs.js';
import { withOrigin, guardTriggers, guardedTables } from '../src/sync/changeCapture.js';
import { generateId, now } from '../src/utils/helpers.js';

const WAIT_MS = 15000;

describe('The cloud handing a PC the changes made elsewhere', { skip: postgresOnly('the cloud runs on PostgreSQL') }, () => {
  let t;
  let device;
  let otherBranch;
  let n = 0;
  const tag = () => `${Date.now().toString(36)}-${(n += 1)}`;

  before(async () => {
    t = await startTestServer();
    device = { device_id: 'pc-pull-test-0001', branch_ids: JSON.stringify([t.branch.id]) };
    otherBranch = { ...t.branch, id: generateId(), name: 'Other Branch', code: 'OTH', is_main: 0 };
    await t.db('branches').insert(otherBranch);
  });

  after(async () => {
    await t?.close();
  });

  // Each test starts with no PC writing for any branch
  beforeEach(async () => {
    await t.db('sync_devices').del();
  });

  const pull = (after, limit) => changesForPc(t.db, { device, after, limit });

  // The cursor past everything there is now
  async function caughtUp() {
    let cursor = '';
    for (;;) {
      const answer = await pull(cursor);
      cursor = answer.cursor;
      if (!answer.full) return cursor;
    }
  }

  /**
   * Fetch from cursor until done(changes so far) holds: every change handed
   * out on the way, and the cursor after them
   */
  async function pullUntil(cursor, done, { limit } = {}) {
    const changes = [];
    let at = cursor;
    const until = Date.now() + WAIT_MS;
    for (;;) {
      const answer = await pull(at, limit);
      changes.push(...answer.changes);
      at = answer.cursor;
      if (done(changes)) return { changes, cursor: at };
      if (Date.now() > until) assert.fail(`not handed out in time: ${JSON.stringify(changes.map((c) => [c.table, c.key, c.op]))}`);
      if (!answer.full) await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  const customerRow = (fields = {}) => ({
    id: generateId(),
    organization_id: t.organization.id,
    full_name: 'Ama Owusu',
    phone: '0244000001',
    loyalty_points: 0,
    total_purchases: 0,
    is_active: 1,
    created_at: now(),
    updated_at: now(),
    ...fields,
  });
  // A customer added on the cloud last: everything written before it is handed out first
  async function marker() {
    const row = customerRow({ full_name: `Marker ${tag()}` });
    await t.db('customers').insert(row);
    return row.id;
  }
  const has = (id) => (changes) => changes.some((change) => change.key[0] === id);
  const of = (changes, table, id) => changes.filter((change) => change.table === table && change.key[0] === id);

  it('hands out the shared rows changed on the cloud, each once as it is now; never the PC\'s own, a branch\'s, or what each PC keeps', async () => {
    const start = await caughtUp();

    const made = await t.request('POST', '/customers', { body: { full_name: 'Kofi Boateng', phone: '0244000100' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const customerId = made.body.data.id;
    await t.db('customers').where('id', customerId).update({ phone: '0244000101' });
    await t.db('customers').where('id', customerId).update({ phone: '0244000102' });
    const supplier = await t.createSupplier({ name: `Gone ${tag()}` });
    await t.db('suppliers').where('id', supplier.id).delete();
    // The PC's own change, saved for it: not sent back
    const fromPc = customerRow({ full_name: 'From the PC' });
    await withOrigin(t.db, device.device_id, (trx) => trx('customers').insert(fromPc));
    // A branch's record (a branch without a PC, changed on the cloud): stays there
    const product = await t.createProduct();
    const batchId = generateId();
    await t.db('inventory').insert({ id: batchId, branch_id: otherBranch.id, product_id: product.id, batch_number: `OB-${tag()}`, expiry_date: '2099-12-31', quantity_in_stock: 4, cost_price: 500, selling_price: 1000, is_active: 1, created_at: now(), updated_at: now() });
    // A setting each PC keeps for itself, and one that is shared
    await t.setSetting('licence_notice', { features: [] });
    await t.setSetting('receipt_footer', `Thank you ${tag()}`);
    // A staff account: its name, never its sign-in counters
    await t.db('users').where('id', t.users.admin.id).update({ full_name: 'Owner Renamed', failed_sign_ins: 2 });
    const last = await marker();

    // Fetches on the way may each hand a row out (its changes can end either side of
    // another transaction on the server). Once the last change is handed out, everything
    // before it is too, so one answer from the start holds it all, each row once.
    const { cursor } = await pullUntil(start, has(last));
    const whole = await pull(start);
    assert.equal(whole.full, false);
    const { changes } = whole;
    const customer = of(changes, 'customers', customerId);
    assert.equal(customer.length, 1, 'the customer once');
    assert.equal(customer[0].op, 'upsert');
    assert.equal(customer[0].row.phone, '0244000102', 'as it is now');
    assert.ok(Number.isFinite(Date.parse(customer[0].changedAt)));
    assert.equal(customer[0].row.rowid, undefined, "PostgreSQL's rowid stays");
    assert.deepEqual(of(changes, 'suppliers', supplier.id).map((change) => change.op), ['delete']);
    assert.deepEqual(of(changes, 'customers', fromPc.id), [], "the PC's own change isn't sent back");
    assert.deepEqual(of(changes, 'inventory', batchId), [], "a branch's records don't come down");
    assert.ok(of(changes, 'products', product.id).length, 'products come down');
    const settings = changes.filter((change) => change.table === 'system_settings').map((change) => change.row?.setting_key);
    assert.ok(settings.includes('receipt_footer'));
    assert.ok(!settings.includes('licence_notice'), 'what each PC keeps stays');
    const [owner] = of(changes, 'users', t.users.admin.id);
    assert.equal(owner.row.full_name, 'Owner Renamed');
    for (const column of ['failed_sign_ins', 'locked_until', 'last_login_at']) assert.equal(column in owner.row, false, column);

    // Nothing more after it
    const again = await pull(cursor);
    assert.deepEqual(again.changes, []);
    assert.equal(again.full, false);
  });

  it('pages: a full answer ends at its last row, and the next carries on; the PC\'s own rows are passed over', async () => {
    const start = await caughtUp();
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      const row = customerRow({ full_name: `Paged ${i}` });
      await t.db('customers').insert(row);
      ids.push(row.id);
    }
    const first = await pullUntil(start, (changes) => changes.length >= 2, { limit: 2 });
    assert.equal(first.changes.length, 2);
    const rest = await pullUntil(first.cursor, (changes) => ids.slice(2).every((id) => has(id)(changes)), { limit: 2 });
    assert.deepEqual([...first.changes, ...rest.changes].map((change) => change.key[0]), ids, 'in order, each once');

    // The PC's own changes only: nothing to hand out, but the cursor moves past them
    const before = await caughtUp();
    for (let i = 0; i < 3; i += 1) {
      await withOrigin(t.db, device.device_id, (trx) => trx('customers').insert(customerRow({ full_name: `Own ${i}` })));
    }
    const until = Date.now() + WAIT_MS;
    let answer = await pull(before);
    while (answer.cursor === before && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      answer = await pull(before);
    }
    assert.deepEqual(answer.changes, []);
    assert.notEqual(answer.cursor, before);
    const moved = parseCursor(answer.cursor);
    const was = parseCursor(before);
    assert.ok(moved.tx > was.tx || (moved.tx === was.tx && moved.seq > was.seq));
  });

  it('never skips a change whose transaction ends after a later one was saved', async () => {
    const start = await caughtUp();
    const slow = customerRow({ full_name: 'Saved slowly' });
    const quick = customerRow({ full_name: 'Saved quickly' });
    const trx = await t.db.transaction();
    try {
      // The slow one is recorded first (the lower seq), but ends last
      await trx('customers').insert(slow);
      await t.db('customers').insert(quick);
      const meanwhile = await pull(start);
      assert.deepEqual(of(meanwhile.changes, 'customers', slow.id), []);
      assert.deepEqual(of(meanwhile.changes, 'customers', quick.id), [], 'nothing after a transaction still open');
      await trx.commit();
    } catch (error) {
      await trx.rollback().catch(() => {});
      throw error;
    }
    const { changes } = await pullUntil(start, (list) => has(slow.id)(list) && has(quick.id)(list));
    assert.deepEqual(changes.filter((change) => [slow.id, quick.id].includes(change.key[0])).map((change) => change.key[0]), [slow.id, quick.id]);
  });

  it('refuses web changes to the sales, stock and cash of a branch with a PC; the PC\'s own, another branch\'s and shared records go in', async () => {
    assert.equal((await guardTriggers(t.db)).length, guardedTables().length, 'a guard on each');
    assert.ok(!guardedTables().includes('audit_logs'));
    // Made before the branch had a PC
    const product = await t.createProduct();
    const batch = await t.createBatch(product, { quantity: 20, selling_price: 10 });
    const sale = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }] },
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));

    await keepDeviceBranches(t.db, { deviceId: device.device_id, branchIds: [t.branch.id] });
    assert.deepEqual(await branchesWithPc(t.db), [t.branch.id]);

    // Through the app: 409, nothing saved
    const held = await t.request('POST', `/inventory/${batch.id}/hold`, { body: { reason: 'Damaged box' } });
    assert.equal(held.status, 409, JSON.stringify(held.body));
    assert.equal(held.body.error.code, 'BRANCH_HAS_PC');
    assert.equal((await t.db('inventory').where('id', batch.id).first()).hold_status, null);
    const sold = await t.request('POST', '/sales', {
      body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }] },
    });
    assert.equal(sold.status, 409, JSON.stringify(sold.body));
    assert.equal(sold.body.error.code, 'BRANCH_HAS_PC');
    // A line, by its sale's branch; a new batch of the branch
    await assert.rejects(t.db('sale_items').where('sale_id', sale.body.data.id).update({ quantity: 3 }), /BRANCH_HAS_PC/);
    await assert.rejects(t.createBatch(product), /BRANCH_HAS_PC/);

    // The PC's own change, saved for it
    await withOrigin(t.db, device.device_id, (trx) => trx('inventory').where('id', batch.id).update({ quantity_in_stock: 18 }));
    assert.equal(Number((await t.db('inventory').where('id', batch.id).first()).quantity_in_stock), 18);
    // Another branch's, and shared records with their audit entries
    await t.db('inventory').insert({ id: generateId(), branch_id: otherBranch.id, product_id: product.id, batch_number: `OB-${tag()}`, expiry_date: '2099-12-31', quantity_in_stock: 2, cost_price: 500, selling_price: 1000, is_active: 1, created_at: now(), updated_at: now() });
    const customer = await t.request('POST', '/customers', { body: { full_name: 'Esi Mensah' } });
    assert.equal(customer.status, 201, JSON.stringify(customer.body));
  });

  it('records a recall on the cloud holding only the batches of branches without a PC; closing with release tells the PCs', async () => {
    const product = await t.createProduct();
    const number = `RC-${tag()}`;
    const here = await t.createBatch(product, { batch_number: number });
    const elsewhere = { id: generateId(), branch_id: otherBranch.id, product_id: product.id, batch_number: number, expiry_date: '2099-12-31', quantity_in_stock: 5, cost_price: 500, selling_price: 1000, is_active: 1, created_at: now(), updated_at: now() };
    await t.db('inventory').insert(elsewhere);
    await keepDeviceBranches(t.db, { deviceId: device.device_id, branchIds: [t.branch.id] });

    const recorded = await t.request('POST', '/recalls', { body: { product_id: product.id, batch_number: number, reason: 'FDA alert', source: 'fda' } });
    assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
    assert.equal((await t.db('inventory').where('id', elsewhere.id).first()).hold_status, 'quarantined');
    assert.equal((await t.db('inventory').where('id', here.id).first()).hold_status, null, "the branch's PC holds its own");

    const closed = await t.request('POST', `/recalls/${recorded.body.data.id}/close`, { body: { notes: 'Withdrawn', release: true } });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(Number(closed.body.data.release_on_close), 1);
    assert.equal((await t.db('inventory').where('id', elsewhere.id).first()).hold_status, null);
  });

  it("removes a pack's branch prices on the cloud, except those of branches with a PC (their PCs remove their own)", async () => {
    const made = await t.request('POST', '/products', {
      body: { name: `Packed ${tag()}`, unit_of_measure: 'Tablet', packs: [{ name: 'Strip', size: 10, branch_price: 12 }] },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const [pack] = await t.db('product_packs').where('product_id', made.body.data.id);
    await t.db('branch_pack_prices').insert({ pack_id: pack.id, branch_id: otherBranch.id, selling_price: 1300, created_at: now(), updated_at: now() });
    await keepDeviceBranches(t.db, { deviceId: device.device_id, branchIds: [t.branch.id] });

    const removed = await t.request('PUT', `/products/${made.body.data.id}`, { body: { packs: null } });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(await t.db('product_packs').where('id', pack.id).first(), undefined);
    assert.deepEqual(await t.db('branch_pack_prices').where('pack_id', pack.id).pluck('branch_id'), [t.branch.id]);
  });
});
