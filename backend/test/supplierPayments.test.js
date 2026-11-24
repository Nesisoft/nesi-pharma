import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Supplier invoices and payments', () => {
  let t;
  let supplier;
  let product;

  before(async () => {
    t = await startTestServer();
    supplier = await t.createSupplier();
    product = await t.createProduct();
  });

  after(async () => {
    await t?.close();
  });

  // What src/services/supplierInvoicing.js sends: no subtotal or total
  async function createInvoice(fields = {}) {
    const { status, body } = await t.request('POST', '/supplier-invoices', {
      body: {
        supplier_id: supplier.id,
        tax_amount: 0,
        discount_amount: 0,
        items: [
          { product_id: product.id, quantity: 3, unit_cost: 1.1 },
          { product_id: product.id, quantity: '2', unit_cost: '10.25' },
        ],
        ...fields,
      },
    });
    assert.equal(status, 201, JSON.stringify(body));
    return body.data;
  }

  async function postInvoice(invoice) {
    const { status } = await t.request('POST', `/supplier-invoices/${invoice.id}/post`);
    assert.equal(status, 200);
  }

  async function account() {
    return t.cedisRow('supplier_accounts', await t.db('supplier_accounts').where('supplier_id', supplier.id).first());
  }

  it('computes subtotal and total from the items', async () => {
    const invoice = await createInvoice({ tax_amount: 1.5, discount_amount: 0.3 });

    assert.equal(invoice.subtotal, 23.8);
    assert.equal(invoice.total_amount, 25);
    assert.equal(invoice.balance_due, 25);
    const items = (await t.db('supplier_invoice_items').where('invoice_id', invoice.id).orderBy('line_total'))
      .map((item) => t.cedisRow('supplier_invoice_items', item));
    assert.deepEqual(items.map((i) => i.line_total), [3.3, 20.5]);
  });

  it('records a payment without a supplier_id from the client', async () => {
    const invoice = await createInvoice();
    await postInvoice(invoice);
    const before = await account();

    // What src/services/supplierInvoicing.js sends
    const { status, body } = await t.request('POST', '/supplier-payments', {
      body: { invoice_id: invoice.id, amount: '10', payment_method: 'cash' },
    });

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.supplier_id, supplier.id);
    const updated = t.cedisRow('supplier_invoices', await t.db('supplier_invoices').where('id', invoice.id).first());
    assert.equal(updated.amount_paid, 10);
    assert.equal(updated.balance_due, 13.8);
    assert.equal(updated.status, 'partial');
    const after = await account();
    assert.equal(after.total_paid - before.total_paid, 10);
  });

  it('never pays more than the balance, even with two payments at once', async () => {
    const invoice = await createInvoice();
    await postInvoice(invoice);

    const pay = () =>
      t.request('POST', '/supplier-payments', {
        body: { invoice_id: invoice.id, amount: 15, payment_method: 'cash' },
      });
    const results = await Promise.all([pay(), pay()]);

    assert.deepEqual(results.map((r) => r.status).sort(), [201, 400]);
    const updated = t.cedisRow('supplier_invoices', await t.db('supplier_invoices').where('id', invoice.id).first());
    assert.equal(updated.amount_paid, 15);
    assert.equal(await t.count('supplier_payments', { invoice_id: invoice.id }), 1);
  });

  it('rejects a payment for another supplier', async () => {
    const other = await t.createSupplier({ name: 'Other' });
    const invoice = await createInvoice();
    await postInvoice(invoice);

    const { status } = await t.request('POST', '/supplier-payments', {
      body: { invoice_id: invoice.id, supplier_id: other.id, amount: 1, payment_method: 'cash' },
    });

    assert.equal(status, 400);
  });

  it('charges the supplier account once when Post is clicked twice', async () => {
    const invoice = await createInvoice();
    const before = await account();

    const results = await Promise.all([
      t.request('POST', `/supplier-invoices/${invoice.id}/post`),
      t.request('POST', `/supplier-invoices/${invoice.id}/post`),
    ]);

    assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
    const after = await account();
    assert.equal(Math.round((after.total_invoiced - before.total_invoiced) * 100) / 100, 23.8);
  });

  it('reverses the account once when an invoice is cancelled twice', async () => {
    const invoice = await createInvoice();
    await postInvoice(invoice);
    const before = await account();

    const first = await t.request('POST', `/supplier-invoices/${invoice.id}/cancel`, { body: {} });
    const second = await t.request('POST', `/supplier-invoices/${invoice.id}/cancel`, { body: {} });

    assert.equal(first.status, 200);
    assert.equal(second.status, 400);
    const after = await account();
    assert.equal(Math.round((before.total_invoiced - after.total_invoiced) * 100) / 100, 23.8);
  });
});
