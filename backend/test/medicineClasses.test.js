/**
 * Medicine classes (1.5.0, migration 041, services/medicineRules.js): POM,
 * P and OTC plus controlled drugs in the catalogue, and the till's rule
 * (owner's decisions): POM, controlled and P items need a pharmacist, and so
 * does dispensing a prescription (test/prescriptionDispensing.test.js).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, TEST_PASSWORD } from './harness.js';

describe('Medicine classes', () => {
  let t;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist'] });
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });

  async function stocked(fields) {
    const created = await as('admin', 'POST', '/products', { name: `Med ${Math.random().toString(36).slice(2, 7)}`, ...fields });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const product = created.body.data;
    const batch = await t.createBatch(product, { quantity: 20, selling_price: 10 });
    return { product, batch };
  }

  const sell = (role, items, extra = {}) =>
    as(role, 'POST', '/sales', {
      items: items.map(({ product, batch }) => ({ product_id: product.id, batch_number: batch.batch_number, quantity: 1 })),
      payment_method: 'Cash',
      ...extra,
    });

  it('keeps the class and catalogue details, with requires_prescription following POM', async () => {
    const created = await as('admin', 'POST', '/products', {
      name: 'Tramadol 50mg',
      medicine_class: 'pom',
      controlled_drug: true,
      manufacturer: 'Kinapharma',
      fda_registration_number: 'FDA/SD.123-45678',
      storage_condition: 'room',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const row = await t.db('products').where({ id: created.body.data.id }).first();
    assert.deepEqual(
      [row.medicine_class, row.controlled_drug, Number(row.requires_prescription), row.manufacturer, row.fda_registration_number, row.storage_condition],
      ['POM', 1, 1, 'Kinapharma', 'FDA/SD.123-45678', 'room']
    );

    // An older screen's requires_prescription still works, both ways
    const old = await as('admin', 'POST', '/products', { name: 'Old screen', requires_prescription: true });
    assert.equal((await t.db('products').where({ id: old.body.data.id }).first()).medicine_class, 'POM');
    await as('admin', 'PUT', `/products/${old.body.data.id}`, { requires_prescription: false });
    assert.equal((await t.db('products').where({ id: old.body.data.id }).first()).medicine_class, 'OTC');
    await as('admin', 'PUT', `/products/${old.body.data.id}`, { medicine_class: 'P' });
    const pharmacy = await t.db('products').where({ id: old.body.data.id }).first();
    assert.deepEqual([pharmacy.medicine_class, Number(pharmacy.requires_prescription)], ['P', 0]);

    assert.equal((await as('admin', 'POST', '/products', { name: 'Bad', medicine_class: 'X' })).status, 400);
    assert.equal((await as('admin', 'POST', '/products', { name: 'Bad', storage_condition: 'warm' })).status, 400);
    const list = await as('admin', 'GET', '/products?medicine_class=POM&controlled=1&search=Tramadol');
    assert.deepEqual(list.body.data.map((product) => product.name), ['Tramadol 50mg']);
  });

  it('sells over-the-counter items to anyone', async () => {
    const otc = await stocked({ medicine_class: 'OTC' });
    assert.equal((await sell('cashier', [otc])).status, 201);
  });

  it('needs a pharmacist for a POM item sold by a cashier, and records who', async () => {
    const pom = await stocked({ medicine_class: 'POM' });
    const refused = await sell('cashier', [pom]);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, 'PHARMACIST_REQUIRED');
    assert.match(refused.body.error.message, /needs a pharmacist/);

    // A cashier can't approve it; the pharmacist can
    const cashierApproves = await as('cashier', 'POST', '/approvals', { action: 'pharmacist', username: 'cashier', password: TEST_PASSWORD, amount: 10 });
    assert.equal(cashierApproves.body.error.code, 'APPROVER_NOT_ALLOWED');
    const approval = await as('cashier', 'POST', '/approvals', { action: 'pharmacist', username: 'pharmacist', password: TEST_PASSWORD, amount: 10 });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    // A discount approval doesn't do
    const sold = await sell('cashier', [pom], { pharmacist_approval_id: approval.body.data.approval_id });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    assert.equal((await t.db('sales').where({ id: sold.body.data.id }).first()).pharmacist_approved_by, t.users.pharmacist.id);
    assert.equal((await sell('cashier', [pom], { pharmacist_approval_id: approval.body.data.approval_id })).body.error.code, 'PHARMACIST_APPROVAL_INVALID', 'used once');
  });

  it('lets a pharmacist sell POM, controlled and P items, recorded as them', async () => {
    const pom = await stocked({ medicine_class: 'POM' });
    const sold = await sell('pharmacist', [pom]);
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    assert.equal((await t.db('sales').where({ id: sold.body.data.id }).first()).pharmacist_approved_by, t.users.pharmacist.id);
  });

  it('treats a controlled drug like POM, and P items as needing a pharmacist', async () => {
    const controlled = await stocked({ medicine_class: 'OTC', controlled_drug: true });
    assert.equal((await sell('cashier', [controlled])).body.error.code, 'PHARMACIST_REQUIRED');
    const pharmacy = await stocked({ medicine_class: 'P' });
    const refused = await sell('cashier', [pharmacy]);
    assert.equal(refused.body.error.code, 'PHARMACIST_REQUIRED');
    // An OTC item alongside doesn't change it, and no pharmacist means no record
    const otc = await stocked({ medicine_class: 'OTC' });
    const plain = await sell('cashier', [otc]);
    assert.equal((await t.db('sales').where({ id: plain.body.data.id }).first()).pharmacist_approved_by, null);
  });

  it('needs a pharmacist even for POM items on a prescription (dispensing, piece 3)', async () => {
    const pom = await stocked({ medicine_class: 'POM' });
    const prescription = await as('admin', 'POST', '/prescriptions', {
      prescriber_name: 'Dr Mensah',
      items: [{ product_id: pom.product.id, quantity: 1, dosage: '1 tablet', frequency: 'twice daily' }],
    });
    assert.equal(prescription.status, 201, JSON.stringify(prescription.body));
    const id = prescription.body.data.id;

    const refused = await sell('cashier', [pom], { prescription_id: id });
    assert.equal(refused.body.error.code, 'PHARMACIST_REQUIRED');
    assert.match(refused.body.error.message, /Dispensing prescription RX-.* needs a pharmacist's check/);
    assert.equal((await sell('cashier', [pom], { prescription_id: 'nope' })).body.error.code, 'PRESCRIPTION_NOT_FOUND');

    const sold = await sell('pharmacist', [pom], { prescription_id: id });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    const sale = await t.db('sales').where({ id: sold.body.data.id }).first();
    assert.deepEqual([sale.prescription_id, sale.pharmacist_approved_by], [id, t.users.pharmacist.id]);
  });

  it('gives the till each product\'s class', async () => {
    const pom = await stocked({ medicine_class: 'POM', controlled_drug: true });
    const { body } = await as('cashier', 'GET', `/sales/pos-products?ids=${pom.product.id}`);
    assert.equal(body.data[0].medicine_class, 'POM');
    assert.equal(body.data[0].controlled_drug, true);
  });
});
