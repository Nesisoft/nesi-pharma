// Money the server computes or adds up is rounded to the pesewa: purchase
// orders, held carts and supplier account running totals
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

describe('Rounding money to the pesewa', () => {
  let t;
  let product;

  before(async () => {
    t = await startTestServer();
    product = await t.createProduct();
  });

  after(async () => {
    await t?.close();
  });

  describe('Purchase orders', () => {
    let supplier;
    before(async () => {
      supplier = await t.createSupplier({ name: 'PO Supplier' });
    });

    function createOrder(items) {
      return t.request('POST', '/purchase-orders', { body: { supplier_id: supplier.id, items } });
    }

    it('adds up the lines to the pesewa and rounds unit costs', async () => {
      const { status, body } = await createOrder([
        // 1.15 x 30 is 34.4999... in floats: the line is 34.50
        { product_id: product.id, expected_quantity: 30, unit_cost: 1.15 },
        { product_id: product.id, expected_quantity: '3', unit_cost: '1.10' },
        // A unit cost with 3 decimals is rounded, as goods receipts do
        { product_id: product.id, expected_quantity: 1, unit_cost: 2.675 },
      ]);

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.total_estimated_cost, 40.48);
      const items = await t.db('purchase_order_items').where('po_id', body.data.id).orderBy('expected_quantity');
      assert.deepEqual(items.map((item) => item.unit_cost).sort(), [1.1, 1.15, 2.68]);
    });

    it('refuses a line with no unit cost, a bad quantity or no product, instead of a database error', async () => {
      for (const item of [
        { product_id: product.id, expected_quantity: 2 },
        { product_id: product.id, expected_quantity: 2, unit_cost: 'abc' },
        { product_id: product.id, expected_quantity: 2, unit_cost: -1 },
        { product_id: product.id, expected_quantity: 0, unit_cost: 1 },
        { expected_quantity: 2, unit_cost: 1 },
      ]) {
        const { status, body } = await createOrder([item]);
        assert.equal(status, 400, `${JSON.stringify(item)} -> ${JSON.stringify(body)}`);
        assert.equal(body.error.code, 'VALIDATION_ERROR');
      }
      assert.equal((await createOrder([])).status, 400);
    });

    it('recomputes the total when a draft is edited, and leaves it alone when the edit is refused', async () => {
      const { body } = await createOrder([{ product_id: product.id, expected_quantity: 1, unit_cost: 5 }]);
      const id = body.data.id;

      const edited = await t.request('PUT', `/purchase-orders/${id}`, {
        body: { items: [{ product_id: product.id, expected_quantity: 3, unit_cost: 1.1 }] },
      });
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      assert.equal(edited.body.data.total_estimated_cost, 3.3);

      const refused = await t.request('PUT', `/purchase-orders/${id}`, {
        body: { items: [{ product_id: product.id, expected_quantity: 3 }] },
      });
      assert.equal(refused.status, 400);
      assert.equal(await t.count('purchase_order_items', { po_id: id }), 1);
      const order = await t.db('purchase_orders').where('id', id).first();
      assert.equal(order.total_estimated_cost, 3.3);
    });
  });

  describe('Held carts', () => {
    it('computes the subtotal on the server, line by line, and ignores the one sent', async () => {
      const { status, body } = await t.request('POST', '/held-carts', {
        as: 'cashier',
        body: {
          subtotal: 0.01,
          items: [
            { product_id: product.id, quantity: 3, price: 1.1 },
            { product_id: product.id, quantity: 30, unit_price: '1.15' },
          ],
        },
      });
      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.subtotal, 37.8);
      assert.equal(body.data.item_count, 33);

      const updated = await t.request('PUT', `/held-carts/${body.data.id}`, {
        as: 'cashier',
        body: { items: [{ product_id: product.id, quantity: 3, price: 0.1 }, { product_id: product.id, quantity: 1, price: 0.2 }] },
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.equal(updated.body.data.subtotal, 0.5);
      assert.equal(updated.body.data.item_count, 4);
    });
  });

  describe('Supplier accounts', () => {
    let supplier;
    before(async () => {
      supplier = await t.createSupplier({ name: 'Drift Supplier' });
    });

    async function postedInvoice(unitCost) {
      const created = await t.request('POST', '/supplier-invoices', {
        body: { supplier_id: supplier.id, items: [{ product_id: product.id, quantity: 1, unit_cost: unitCost }] },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const posted = await t.request('POST', `/supplier-invoices/${created.body.data.id}/post`);
      assert.equal(posted.status, 200, JSON.stringify(posted.body));
      return created.body.data;
    }

    function pay(invoice, amount) {
      return t.request('POST', '/supplier-payments', { body: { invoice_id: invoice.id, amount, payment_method: 'cash' } });
    }

    it('keeps the running totals exact, so a supplier paid in full owes nothing', async () => {
      // 0.1 + 0.2 - 0.1 - 0.2 is 2.7755575615628914e-17 in floats
      const first = await postedInvoice(0.1);
      const second = await postedInvoice(0.2);
      let account = await t.db('supplier_accounts').where('supplier_id', supplier.id).first();
      assert.equal(account.total_invoiced, 0.3);
      assert.equal(account.balance_due, 0.3);

      assert.equal((await pay(first, 0.1)).status, 201);
      assert.equal((await pay(second, 0.2)).status, 201);

      account = await t.db('supplier_accounts').where('supplier_id', supplier.id).first();
      assert.equal(account.total_paid, 0.3);
      assert.equal(account.balance_due, 0);

      // ...and is not listed as owing money
      const { body } = await t.request('GET', '/suppliers/accounts');
      const row = (body.data || []).find((entry) => entry.supplier_id === supplier.id || entry.id === supplier.id);
      assert.ok(!row || Number(row.balance_due) === 0, JSON.stringify(row));
    });

    it('rounds when a posted invoice is cancelled', async () => {
      const invoice = await postedInvoice(0.7);
      const before = await t.db('supplier_accounts').where('supplier_id', supplier.id).first();
      const { status, body } = await t.request('POST', `/supplier-invoices/${invoice.id}/cancel`, { body: {} });
      assert.equal(status, 200, JSON.stringify(body));
      const after = await t.db('supplier_accounts').where('supplier_id', supplier.id).first();
      assert.equal(after.total_invoiced, Math.round((before.total_invoiced - 0.7) * 100) / 100);
      assert.equal(after.balance_due, Math.round((before.balance_due - 0.7) * 100) / 100);
    });

    it('refuses to cancel an invoice that has payments, which would leave them counted as paid', async () => {
      const invoice = await postedInvoice(10);
      assert.equal((await pay(invoice, 4)).status, 201);
      const before = await t.db('supplier_accounts').where('supplier_id', supplier.id).first();

      const { status, body } = await t.request('POST', `/supplier-invoices/${invoice.id}/cancel`, { body: {} });

      assert.equal(status, 409, JSON.stringify(body));
      assert.equal(body.error.code, 'INVOICE_HAS_PAYMENTS');
      assert.match(body.error.message, /Void it instead/);
      assert.deepEqual(await t.db('supplier_accounts').where('supplier_id', supplier.id).first(), before);
      assert.equal((await t.db('supplier_invoices').where('id', invoice.id).first()).status, 'partial');
    });
  });
});
