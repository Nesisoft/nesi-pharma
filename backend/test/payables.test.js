/**
 * Accounts payable (1.5.0, migration 040): payables aging, returns to
 * suppliers with credit applied to their invoices, and expenses.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './harness.js';

const daysAgo = (days) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

describe('Accounts payable', () => {
  let t;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'cashier', 'pharmacist', 'accountant'] });
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });

  // A posted invoice of `total` cedis, due `dueDaysAgo` days ago
  async function postedInvoice(supplier, total, { dueDaysAgo = 0, noDueDate = false } = {}) {
    const product = await t.createProduct();
    const created = await as('admin', 'POST', '/supplier-invoices', {
      supplier_id: supplier.id,
      invoice_date: daysAgo(dueDaysAgo + 30),
      due_date: noDueDate ? undefined : daysAgo(dueDaysAgo),
      items: [{ product_id: product.id, quantity: 1, unit_cost: total }],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const posted = await as('admin', 'POST', `/supplier-invoices/${created.body.data.id}/post`, {});
    assert.equal(posted.status, 200, JSON.stringify(posted.body));
    return posted.body.data;
  }

  describe('payables aging', () => {
    it('counts what each supplier is owed by how long past due', async () => {
      const big = await t.createSupplier({ name: 'Aging Big' });
      const small = await t.createSupplier({ name: 'Aging Small' });
      await postedInvoice(big, 100, { dueDaysAgo: -5 }); // not yet due
      await postedInvoice(big, 200, { dueDaysAgo: 10 });
      await postedInvoice(big, 300, { dueDaysAgo: 45 });
      await postedInvoice(big, 400, { dueDaysAgo: 75 });
      await postedInvoice(big, 500, { dueDaysAgo: 120 });
      await postedInvoice(small, 50, { dueDaysAgo: 31 });

      const { status, body } = await as('accountant', 'GET', '/supplier-invoices/aging');
      assert.equal(status, 200, JSON.stringify(body));
      const bigRow = body.data.suppliers.find((row) => row.supplier_id === big.id);
      assert.deepEqual(
        [bigRow.current, bigRow.days_1_30, bigRow.days_31_60, bigRow.days_61_90, bigRow.over_90, bigRow.total, bigRow.invoices],
        [100, 200, 300, 400, 500, 1500, 5]
      );
      assert.equal(body.data.suppliers.find((row) => row.supplier_id === small.id).days_31_60, 50);
      assert.ok(body.data.suppliers.indexOf(bigRow) < body.data.suppliers.findIndex((row) => row.supplier_id === small.id), 'owed the most first');
      assert.ok(body.data.totals.total >= 1550);

      // On another day the same invoices age differently
      const later = await as('accountant', 'GET', `/supplier-invoices/aging?as_of=${daysAgo(-40)}`);
      assert.equal(later.body.data.suppliers.find((row) => row.supplier_id === big.id).current, 0);
      assert.equal((await as('accountant', 'GET', '/supplier-invoices/aging?as_of=soon')).status, 400);
      assert.equal((await as('cashier', 'GET', '/supplier-invoices/aging')).status, 403);
    });
  });

  describe('returns to suppliers', () => {
    it('takes the stock out, gives credit at the batch cost, and pays an invoice with it', async () => {
      const supplier = await t.createSupplier({ name: 'Return Supplier' });
      const invoice = await postedInvoice(supplier, 100, { dueDaysAgo: 5 });
      const product = await t.createProduct({ name: 'Returned drug' });
      const batch = await t.createBatch(product, { quantity: 10, cost_price: 4 });
      await t.db('inventory').where({ id: batch.id }).update({ supplier_id: supplier.id });

      const { status, body } = await as('pharmacist', 'POST', '/supplier-returns', {
        supplier_id: supplier.id,
        reason: 'Short expiry',
        supplier_credit_note_number: 'CN-77',
        items: [{ inventory_id: batch.id, quantity: 3 }],
        apply_to_invoice_id: invoice.id,
      });
      assert.equal(status, 201, JSON.stringify(body));
      assert.match(body.data.return_number, /^SR-\d{4}-\d{4}$/);
      assert.equal(body.data.total_credit, 12);
      assert.equal(body.data.credit_applied, 12);
      assert.equal(body.data.credit_remaining, 0);
      assert.equal(await t.stockOf(batch), 7);

      const [movement] = await t.db('stock_movements').where({ reference_id: body.data.id });
      assert.deepEqual([movement.movement_type, movement.reference_type, movement.previous_quantity, movement.new_quantity, movement.reference_number],
        ['out', 'return', 10, 7, body.data.return_number]);
      const paid = await t.db('supplier_invoices').where({ id: invoice.id }).first();
      assert.equal(paid.status, 'partial');
      assert.equal(t.cedis(paid.balance_due), 88);
      const [payment] = await t.db('supplier_payments').where({ credit_return_id: body.data.id });
      assert.equal(payment.payment_method, 'credit_note');
      assert.equal(t.cedis(payment.amount), 12);
      const account = await t.db('supplier_accounts').where({ supplier_id: supplier.id }).first();
      assert.equal(t.cedis(account.balance_due), 88);

      const detail = await as('accountant', 'GET', `/supplier-returns/${body.data.id}`);
      assert.equal(detail.body.data.items.length, 1);
      assert.equal(detail.body.data.applications[0].invoice_number, invoice.invoice_number);
    });

    it('keeps credit for later, applies it to an invoice chosen then, and never more than is left', async () => {
      const supplier = await t.createSupplier({ name: 'Credit Later' });
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 5, cost_price: 2 });
      const made = await as('pharmacist', 'POST', '/supplier-returns', {
        supplier_id: supplier.id,
        reason: 'Damaged in delivery',
        items: [{ inventory_id: batch.id, quantity: 5, unit_cost: 3 }],
      });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal(made.body.data.total_credit, 15);
      assert.equal(made.body.data.credit_remaining, 15);
      const aging = await as('accountant', 'GET', '/supplier-invoices/aging');
      assert.equal(aging.body.data.suppliers.find((row) => row.supplier_id === supplier.id), undefined, 'nothing owed yet');

      const invoice = await postedInvoice(supplier, 10);
      const withCredit = await as('accountant', 'GET', `/supplier-returns?with_credit=1&supplier_id=${supplier.id}`);
      assert.deepEqual(withCredit.body.data.map((row) => row.id), [made.body.data.id]);
      assert.equal((await as('accountant', 'GET', '/supplier-invoices/aging')).body.data.suppliers.find((row) => row.supplier_id === supplier.id).credit_available, 15);

      // The accountant applies it (as a payment); only the invoice's 10 is used
      const applied = await as('accountant', 'POST', `/supplier-returns/${made.body.data.id}/apply`, { invoice_id: invoice.id });
      assert.equal(applied.status, 201, JSON.stringify(applied.body));
      assert.equal(applied.body.data.amount, 10);
      assert.equal((await t.db('supplier_invoices').where({ id: invoice.id }).first()).status, 'paid');
      const left = await as('accountant', 'GET', `/supplier-returns/${made.body.data.id}`);
      assert.equal(left.body.data.credit_remaining, 5);

      const second = await postedInvoice(supplier, 20);
      const tooMuch = await as('accountant', 'POST', `/supplier-returns/${made.body.data.id}/apply`, { invoice_id: second.id, amount: 6 });
      assert.equal(tooMuch.body.error.code, 'NOT_ENOUGH_CREDIT');
      const other = await postedInvoice(await t.createSupplier({ name: 'Someone else' }), 5);
      assert.equal((await as('accountant', 'POST', `/supplier-returns/${made.body.data.id}/apply`, { invoice_id: other.id })).status, 400);
    });

    it('refuses batches of another supplier, more than is in stock, and users who may not', async () => {
      const supplier = await t.createSupplier({ name: 'Strict Supplier' });
      const other = await t.createSupplier({ name: 'Other Supplier' });
      const product = await t.createProduct();
      const batch = await t.createBatch(product, { quantity: 2 });
      await t.db('inventory').where({ id: batch.id }).update({ supplier_id: other.id });
      const otherBatch = await as('pharmacist', 'POST', '/supplier-returns', { supplier_id: supplier.id, reason: 'x', items: [{ inventory_id: batch.id, quantity: 1 }] });
      assert.equal(otherBatch.body.error.code, 'OTHER_SUPPLIER');
      const tooMany = await as('pharmacist', 'POST', '/supplier-returns', { supplier_id: other.id, reason: 'x', items: [{ inventory_id: batch.id, quantity: 3 }] });
      assert.equal(tooMany.body.error.code, 'NOT_ENOUGH_STOCK');
      assert.equal(await t.stockOf(batch), 2, 'nothing changed');
      assert.equal(await t.count('supplier_returns', { supplier_id: other.id }), 0);
      assert.equal((await as('accountant', 'POST', '/supplier-returns', { supplier_id: other.id, reason: 'x', items: [{ inventory_id: batch.id, quantity: 1 }] })).status, 403);
      assert.equal((await as('cashier', 'GET', '/supplier-returns')).status, 403);
    });
  });

  describe('expenses', () => {
    it('records, lists, totals by category and voids expenses', async () => {
      const first = await as('accountant', 'POST', '/expenses', { category: 'utilities', description: 'ECG bill', amount: 120.5, payment_method: 'mobile_money', payee: 'ECG' });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.match(first.body.data.expense_number, /^EXP-\d{4}-\d{4}$/);
      assert.equal(first.body.data.amount, 120.5);
      await as('accountant', 'POST', '/expenses', { category: 'utilities', description: 'Water', amount: 30, payment_method: 'cash' });
      const rent = await as('admin', 'POST', '/expenses', { category: 'rent', description: 'Shop rent', amount: 800, payment_method: 'bank_transfer', expense_date: daysAgo(2) });
      assert.equal(rent.status, 201);

      const summary = await as('accountant', 'GET', '/expenses/summary?period=month');
      assert.equal(summary.status, 200, JSON.stringify(summary.body));
      assert.deepEqual(summary.body.data.byCategory.map((row) => [row.category, row.total, row.count]).slice(0, 2), [['rent', 800], ['utilities', 150.5]].map(([c, t2]) => [c, t2, c === 'rent' ? 1 : 2]));
      const list = await as('accountant', 'GET', '/expenses?category=utilities&search=ECG');
      assert.deepEqual(list.body.data.map((row) => row.id), [first.body.data.id]);

      assert.equal((await as('accountant', 'POST', `/expenses/${first.body.data.id}/void`, {})).status, 400);
      const voided = await as('accountant', 'POST', `/expenses/${first.body.data.id}/void`, { reason: 'Entered twice' });
      assert.equal(voided.status, 200);
      assert.equal(voided.body.data.status, 'voided');
      assert.equal((await as('accountant', 'POST', `/expenses/${first.body.data.id}/void`, { reason: 'again' })).status, 409);
      const after = await as('accountant', 'GET', '/expenses/summary?period=month');
      assert.equal(after.body.data.byCategory.find((row) => row.category === 'utilities').total, 30);

      for (const bad of [
        { category: 'parties', description: 'x', amount: 1 },
        { category: 'rent', description: '', amount: 1 },
        { category: 'rent', description: 'x', amount: 0 },
        { category: 'rent', description: 'x', amount: 1, expense_date: daysAgo(-3) },
      ]) {
        assert.equal((await as('accountant', 'POST', '/expenses', bad)).status, 400, JSON.stringify(bad));
      }
      assert.equal((await as('cashier', 'GET', '/expenses')).status, 403);
      assert.equal((await as('pharmacist', 'POST', '/expenses', { category: 'rent', description: 'x', amount: 1 })).status, 403);
    });

    it('pays a cash expense from the till as a pay-out there', async () => {
      const refusedNoTill = await as('admin', 'POST', '/expenses', { category: 'transport', description: 'Delivery fuel', amount: 20, payment_method: 'cash', paid_from_till: true });
      assert.equal(refusedNoTill.body.error.code, 'NO_OPEN_TILL');

      const till = await as('admin', 'POST', '/cash-sessions/open', { opening_balance: 100 });
      assert.equal(till.status, 201, JSON.stringify(till.body));
      assert.equal((await as('admin', 'POST', '/expenses', { category: 'transport', description: 'x', amount: 20, payment_method: 'mobile_money', paid_from_till: true })).status, 400);
      assert.equal((await as('admin', 'POST', '/expenses', { category: 'transport', description: 'x', amount: 500, payment_method: 'cash', paid_from_till: true })).body.error.code, 'NOT_ENOUGH_CASH');
      // An accountant has no pay-out permission by default
      assert.equal((await as('accountant', 'POST', '/expenses', { category: 'transport', description: 'x', amount: 5, payment_method: 'cash', paid_from_till: true })).status, 403);

      const paid = await as('admin', 'POST', '/expenses', { category: 'transport', description: 'Delivery fuel', amount: 20, payment_method: 'cash', paid_from_till: true });
      assert.equal(paid.status, 201, JSON.stringify(paid.body));
      assert.equal(paid.body.data.paid_from_till, true);
      const movement = await t.db('cash_movements').where({ id: paid.body.data.cash_movement_id }).first();
      assert.equal(movement.direction, 'out');
      assert.match(movement.reason, /^Expense EXP-\d{4}-\d{4}: Delivery fuel$/);
      const expected = await as('admin', 'GET', `/cash-sessions/${till.body.data.id}/expected`);
      assert.equal(expected.body.data.expectedBalance, 80);
      await as('admin', 'POST', `/cash-sessions/${till.body.data.id}/close`, { closing_balance: 80 });
    });
  });
});
