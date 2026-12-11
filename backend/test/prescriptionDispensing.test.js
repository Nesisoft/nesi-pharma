/**
 * Dispensing prescriptions (1.5.0, migration 043,
 * services/prescriptionDispensing.js). Owner's decisions: a pharmacist checks
 * every dispensing, no repeats (each item up to its prescribed quantity, in
 * parts), an optional valid-until date after which the till refuses it, and
 * dispensing only at the branch that recorded it (2026-12-11).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, TEST_PASSWORD } from './harness.js';

describe('Dispensing prescriptions', () => {
  let t;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist'] });
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });
  const localDay = (offsetDays) => {
    const day = new Date();
    day.setDate(day.getDate() + offsetDays);
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  };

  async function stocked(fields = {}) {
    const created = await as('admin', 'POST', '/products', { name: `Med ${Math.random().toString(36).slice(2, 7)}`, medicine_class: 'POM', ...fields });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const product = created.body.data;
    const batch = await t.createBatch(product, { quantity: 50, selling_price: 10 });
    return { product, batch };
  }

  async function prescribe(items, extra = {}) {
    const created = await as('admin', 'POST', '/prescriptions', {
      prescriber_name: 'Dr Owusu',
      items: items.map(([stock, quantity]) => ({ product_id: stock.product.id, quantity, dosage: '1 tablet' })),
      ...extra,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.data;
  }

  const sell = (role, lines, extra = {}) =>
    as(role, 'POST', '/sales', {
      items: lines.map(([stock, quantity]) => ({ product_id: stock.product.id, batch_number: stock.batch.batch_number, quantity })),
      payment_method: 'Cash',
      ...extra,
    });

  const detail = async (id) => (await as('pharmacist', 'GET', `/prescriptions/${id}`)).body.data;
  const leftOf = (prescription, stock) => prescription.items.find((item) => item.product_id === stock.product.id).quantity_left;

  it('checks a new prescription\'s items and valid-until date', async () => {
    const pom = await stocked();
    const post = (body) => as('admin', 'POST', '/prescriptions', { prescriber_name: 'Dr Owusu', ...body });
    assert.equal((await post({ items: [] })).status, 400);
    assert.equal((await post({ items: [{ product_id: pom.product.id, quantity: 0 }] })).status, 400);
    assert.equal((await post({ items: [{ product_id: 'not-a-product', quantity: 1 }] })).status, 400);
    assert.equal((await post({ items: [{ product_id: pom.product.id, quantity: 1 }], valid_until: localDay(-1) })).status, 400);
    assert.equal((await post({ items: [{ product_id: pom.product.id, quantity: 1 }], valid_until: '31/12/2099' })).status, 400);

    assert.equal((await post({ items: [{ product_id: pom.product.id, quantity: 1 }], prescription_date: localDay(1) })).status, 400);

    const created = await prescribe([[pom, 2]], {
      valid_until: localDay(0),
      prescription_date: localDay(-2),
      hospital_clinic: ' Korle Bu ',
      patient_name: 'Ama Walk-in',
      patient_phone: '0240000000',
    });
    assert.deepEqual(
      [created.status, created.valid_until, created.prescription_date, created.hospital_clinic, created.patient_name],
      ['pending', localDay(0), localDay(-2), 'Korle Bu', 'Ama Walk-in']
    );
    const read = await detail(created.id);
    assert.deepEqual(read.items.map((item) => [item.quantity, item.quantity_dispensed, item.quantity_left]), [[2, 0, 2]]);
    assert.deepEqual([read.is_expired, read.dispensings], [false, []]);

    // The list counts its items and finds a walk-in patient by name
    const found = await as('pharmacist', 'GET', '/prescriptions?search=Ama%20Walk');
    assert.deepEqual(found.body.data.map((row) => [row.id, Number(row.item_count)]), [[created.id, 1]]);
  });

  it('dispenses in parts, then fully, recording who checked each time', async () => {
    const pom = await stocked();
    const otc = await stocked({ medicine_class: 'OTC' });
    const extra = await stocked({ medicine_class: 'OTC' });
    const prescription = await prescribe([[pom, 3], [otc, 2]]);

    const first = await sell('pharmacist', [[pom, 2]], { prescription_id: prescription.id });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    let read = await detail(prescription.id);
    assert.equal(read.status, 'partial');
    assert.deepEqual([leftOf(read, pom), leftOf(read, otc)], [1, 2]);
    assert.equal(read.dispensings.length, 1);
    assert.equal(read.dispensings[0].checked_by, t.users.pharmacist.full_name);

    const open = await as('pharmacist', 'GET', '/prescriptions?status=open');
    assert.ok(open.body.data.some((row) => row.id === prescription.id));
    const dispensedOnly = await as('pharmacist', 'GET', '/prescriptions?status=dispensed');
    assert.ok(!dispensedOnly.body.data.some((row) => row.id === prescription.id));

    // A product the prescription doesn't list is an ordinary line beside it
    const second = await sell('pharmacist', [[pom, 1], [otc, 2], [extra, 1]], { prescription_id: prescription.id });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    read = await detail(prescription.id);
    assert.equal(read.status, 'dispensed');
    assert.deepEqual([leftOf(read, pom), leftOf(read, otc)], [0, 0]);
    assert.equal(read.dispensings.length, 2);

    const again = await sell('pharmacist', [[pom, 1]], { prescription_id: prescription.id });
    assert.deepEqual([again.status, again.body.error.code], [409, 'PRESCRIPTION_DISPENSED']);
    const audit = await t.db('audit_logs').where({ entity_type: 'prescription', entity_id: prescription.id, action: 'dispense' });
    assert.equal(audit.length, 2);
  });

  it('never dispenses more than is left, nor a sale with nothing on the prescription', async () => {
    const pom = await stocked();
    const other = await stocked({ medicine_class: 'OTC' });
    const prescription = await prescribe([[pom, 2]]);

    const over = await sell('pharmacist', [[pom, 3]], { prescription_id: prescription.id });
    assert.deepEqual([over.status, over.body.error.code], [400, 'OVER_PRESCRIBED']);
    assert.match(over.body.error.message, /Only 2 of .* are left/);
    const none = await sell('pharmacist', [[other, 1]], { prescription_id: prescription.id });
    assert.deepEqual([none.status, none.body.error.code], [400, 'NOT_ON_PRESCRIPTION']);

    // Nothing was sold or dispensed
    assert.equal((await t.db('sales').where({ prescription_id: prescription.id })).length, 0);
    assert.equal((await detail(prescription.id)).status, 'pending');
  });

  it('needs a pharmacist\'s approval when a cashier dispenses', async () => {
    const otc = await stocked({ medicine_class: 'OTC' });
    const prescription = await prescribe([[otc, 1]]);
    const refused = await sell('cashier', [[otc, 1]], { prescription_id: prescription.id });
    assert.deepEqual([refused.status, refused.body.error.code], [403, 'PHARMACIST_REQUIRED']);
    assert.equal((await detail(prescription.id)).status, 'pending');

    const approval = await as('cashier', 'POST', '/approvals', { action: 'pharmacist', username: 'pharmacist', password: TEST_PASSWORD, amount: 10 });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const sold = await sell('cashier', [[otc, 1]], { prescription_id: prescription.id, pharmacist_approval_id: approval.body.data.approval_id });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    const sale = await t.db('sales').where({ id: sold.body.data.id }).first();
    assert.deepEqual([sale.created_by, sale.pharmacist_approved_by], [t.users.cashier.id, t.users.pharmacist.id]);
    assert.equal((await detail(prescription.id)).status, 'dispensed');
  });

  it('refuses a prescription past its valid-until date', async () => {
    const pom = await stocked();
    const prescription = await prescribe([[pom, 1]], { valid_until: localDay(0) });
    await t.db('prescriptions').where({ id: prescription.id }).update({ valid_until: localDay(-1) });

    const refused = await sell('pharmacist', [[pom, 1]], { prescription_id: prescription.id });
    assert.deepEqual([refused.status, refused.body.error.code], [400, 'PRESCRIPTION_EXPIRED']);
    const list = await as('pharmacist', 'GET', '/prescriptions?status=open');
    assert.equal(list.body.data.find((row) => row.id === prescription.id).is_expired, true);

    // Extending it lets it be dispensed again
    const extended = await as('pharmacist', 'PUT', `/prescriptions/${prescription.id}`, { valid_until: localDay(7) });
    assert.equal(extended.status, 200, JSON.stringify(extended.body));
    assert.equal((await sell('pharmacist', [[pom, 1]], { prescription_id: prescription.id })).status, 201);
  });

  it('cancels an open prescription with a reason, and the till refuses it afterwards', async () => {
    const pom = await stocked();
    const prescription = await prescribe([[pom, 2]]);
    assert.equal((await sell('pharmacist', [[pom, 1]], { prescription_id: prescription.id })).status, 201);

    assert.equal((await as('cashier', 'POST', `/prescriptions/${prescription.id}/cancel`, { reason: 'Doctor changed it' })).status, 403);
    assert.equal((await as('pharmacist', 'POST', `/prescriptions/${prescription.id}/cancel`, {})).status, 400);
    const cancelled = await as('pharmacist', 'POST', `/prescriptions/${prescription.id}/cancel`, { reason: 'Doctor changed it' });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.deepEqual([cancelled.body.data.status, cancelled.body.data.cancel_reason, cancelled.body.data.cancelled_by], ['cancelled', 'Doctor changed it', t.users.pharmacist.id]);

    const refused = await sell('pharmacist', [[pom, 1]], { prescription_id: prescription.id });
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'PRESCRIPTION_CANCELLED']);
    const twice = await as('pharmacist', 'POST', `/prescriptions/${prescription.id}/cancel`, { reason: 'Again' });
    assert.deepEqual([twice.status, twice.body.error.code], [409, 'PRESCRIPTION_CLOSED']);
    // What was dispensed stays recorded
    assert.equal(leftOf(await detail(prescription.id), pom), 1);
  });

  it('keeps the items fixed once something is dispensed', async () => {
    const pom = await stocked();
    const other = await stocked();
    const prescription = await prescribe([[pom, 2]]);
    const edited = await as('pharmacist', 'PUT', `/prescriptions/${prescription.id}`, { items: [{ product_id: other.product.id, quantity: 1 }] });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal((await detail(prescription.id)).items[0].product_id, other.product.id);

    assert.equal((await sell('pharmacist', [[other, 1]], { prescription_id: prescription.id })).status, 201);
    const refused = await as('pharmacist', 'PUT', `/prescriptions/${prescription.id}`, { items: [{ product_id: pom.product.id, quantity: 5 }] });
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'PRESCRIPTION_DISPENSED']);
    // Other details can still change
    assert.equal((await as('pharmacist', 'PUT', `/prescriptions/${prescription.id}`, { notes: 'Take with food' })).status, 200);
  });

  it('gives refunded quantities back to the prescription', async () => {
    const pom = await stocked();
    const prescription = await prescribe([[pom, 2]]);
    const sold = await sell('pharmacist', [[pom, 2]], { prescription_id: prescription.id });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    assert.equal((await detail(prescription.id)).status, 'dispensed');

    const [line] = await t.db('sale_items').where('sale_id', sold.body.data.id);
    const refund = await as('pharmacist', 'POST', '/returns', {
      sale_id: sold.body.data.id,
      refund_method: 'cash',
      items: [{ sale_item_id: line.id, quantity_returned: 1 }],
    });
    assert.equal(refund.status, 201, JSON.stringify(refund.body));
    const read = await detail(prescription.id);
    assert.deepEqual([read.status, leftOf(read, pom)], ['partial', 1]);

    // The refunded unit can be dispensed again, and no more
    assert.equal((await sell('pharmacist', [[pom, 2]], { prescription_id: prescription.id })).body.error.code, 'OVER_PRESCRIBED');
    assert.equal((await sell('pharmacist', [[pom, 1]], { prescription_id: prescription.id })).status, 201);
    assert.equal((await detail(prescription.id)).status, 'dispensed');
  });

  it('counts the branch\'s prescriptions by status for the page\'s cards', async () => {
    const pom = await stocked();
    const late = await prescribe([[pom, 1]], { valid_until: localDay(0) });
    await t.db('prescriptions').where({ id: late.id }).update({ valid_until: localDay(-1) });

    const { body } = await as('pharmacist', 'GET', '/prescriptions/stats');
    const rows = await t.db('prescriptions').where({ organization_id: t.organization.id }).select('status');
    const count = (status) => rows.filter((row) => row.status === status).length;
    assert.deepEqual(
      [body.data.total, body.data.pending, body.data.partial, body.data.dispensed, body.data.cancelled, body.data.todayCount],
      [rows.length, count('pending'), count('partial'), count('dispensed'), count('cancelled'), rows.length]
    );
    assert.equal(body.data.open, count('pending') + count('partial'));
    assert.ok(body.data.expired >= 1);
  });

  // Last: it adds a branch with prescriptions of its own, which the cards above don't count
  it('dispenses a prescription only at the branch that recorded it', async () => {
    // Owner's decision (2026-12-11): another branch's till is refused, an
    // admin's too, and nothing changes; that branch records the paper
    // prescription itself
    const { generateId, now } = await import('../src/utils/helpers.js');
    const kumasi = { id: generateId(), organization_id: t.organization.id, name: 'Kumasi', is_main: 0, created_at: now() };
    await t.db('branches').insert(kumasi);
    const tokens = {};
    for (const role of ['pharmacist', 'admin']) {
      const user = {
        id: generateId(),
        organization_id: t.organization.id,
        branch_id: kumasi.id,
        username: `${role}-kumasi`,
        password_hash: 'not used',
        full_name: `Kumasi ${role}`,
        role,
        created_at: now(),
        updated_at: now(),
      };
      await t.db('users').insert(user);
      tokens[role] = await t.tokenFor(user);
    }
    const atKumasi = (role, method, path, body) => t.request(method, path, { body, token: tokens[role] });

    const pom = await stocked();
    const there = await t.createBatch(pom.product, { quantity: 20, selling_price: 10 });
    await t.db('inventory').where('id', there.id).update({ branch_id: kumasi.id });
    const sellThere = (role, prescriptionId, quantity) =>
      atKumasi(role, 'POST', '/sales', {
        prescription_id: prescriptionId,
        payment_method: 'Cash',
        items: [{ product_id: pom.product.id, batch_number: there.batch_number, quantity }],
      });

    // Recorded at the main branch
    const prescription = await prescribe([[pom, 4]]);
    const home = (await t.db('branches').where('id', t.branch.id).first('name')).name;
    for (const role of ['pharmacist', 'admin']) {
      const refused = await sellThere(role, prescription.id, 2);
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.body.error.code, 'PRESCRIPTION_OTHER_BRANCH');
      assert.equal(
        refused.body.error.message,
        `Prescription ${prescription.prescription_number} was recorded at ${home}: dispense it there, or record the paper prescription at this branch.`
      );
    }
    // Nothing changed: no sale, Kumasi's stock and the prescription as they were
    assert.equal(Number((await t.db('sales').where('prescription_id', prescription.id).count('* as n').first()).n), 0);
    assert.equal(Number((await t.db('inventory').where('id', there.id).first('quantity_in_stock')).quantity_in_stock), 20);
    const unchanged = await detail(prescription.id);
    assert.equal(unchanged.status, 'pending');
    assert.equal(leftOf(unchanged, pom), 4);
    assert.equal(unchanged.branch_name, home, 'the till names the branch that recorded it');

    // Kumasi records the paper prescription itself and dispenses it there
    const recorded = await atKumasi('pharmacist', 'POST', '/prescriptions', {
      prescriber_name: 'Dr Owusu',
      items: [{ product_id: pom.product.id, quantity: 4, dosage: '1 tablet' }],
    });
    assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
    assert.equal(recorded.body.data.branch_id, kumasi.id);
    const dispensedThere = await sellThere('pharmacist', recorded.body.data.id, 2);
    assert.equal(dispensedThere.status, 201, JSON.stringify(dispensedThere.body));

    // The main branch still dispenses its own, all of it
    const dispensedHome = await sell('pharmacist', [[pom, 4]], { prescription_id: prescription.id });
    assert.equal(dispensedHome.status, 201, JSON.stringify(dispensedHome.body));
    assert.equal((await detail(prescription.id)).status, 'dispensed');
  });
});
