/**
 * Store credit (migration 035, services/storeCredit.js): a refund given as
 * store credit adds to the customer's balance; a sale can be paid with it,
 * never past the balance; it is never paid out in cash, so a sale paid with
 * it is refunded to the original method, its store credit part going back
 * to the customer's credit.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, NOT_WHOLE_PESEWAS } from './harness.js';

let t;

before(async () => {
  t = await startTestServer();
  await t.useFullPlan();
});

after(async () => {
  await t?.close();
});

beforeEach(async () => {
  for (const table of ['customer_credits', 'cash_sessions', 'audit_logs']) await t.db(table).delete();
});

let phone = 0;
async function createCustomer(full_name) {
  phone += 1;
  const answer = await t.request('POST', '/customers', { body: { full_name, phone: `02400000${String(phone).padStart(2, '0')}` } });
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  return answer.body.data;
}

// A sale of `quantity` units at 10.00 each; fields: customer_id, payments...
async function sell(quantity, fields = {}) {
  const product = await t.createProduct();
  const batch = await t.createBatch(product, { quantity: 20, selling_price: 10 });
  const answer = await t.request('POST', '/sales', {
    as: fields.as || 'admin',
    body: { payment_method: 'Cash', items: [{ product_id: product.id, batch_number: batch.batch_number, quantity }], ...fields, as: undefined },
  });
  return { ...answer, batch };
}

async function sold(quantity, fields) {
  const answer = await sell(quantity, fields);
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  const item = await t.db('sale_items').where('sale_id', answer.body.data.id).first();
  return { sale: answer.body.data, item, batch: answer.batch };
}

const refund = (sale, item, quantity, body = {}) =>
  t.request('POST', '/returns', {
    body: { sale_id: sale.id, return_reason: 'Customer request', items: [{ sale_item_id: item.id, quantity_returned: quantity }], ...body },
  });

const credit = async (customer) => (await t.request('GET', `/customers/${customer.id}/credit`)).body.data;

describe('Store credit from refunds', () => {
  it('a store credit refund adds to the sale\'s customer\'s balance', async () => {
    const ama = await createCustomer('Ama Mensah');
    const { sale, item } = await sold(3, { customer_id: ama.id });

    const answer = await refund(sale, item, 2, { refund_method: 'store_credit' });
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    assert.deepEqual(answer.body.data.store_credit, { customer_id: ama.id, customer_name: 'Ama Mensah', amount: 20, balance: 20 });

    const { balance, entries } = await credit(ama);
    assert.equal(balance, 20);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'refund');
    assert.equal(entries[0].amount, 20);
    assert.equal(entries[0].return_number, answer.body.data.return_number);
    assert.equal(entries[0].user_name, 'Test admin');

    // In the customer list and the customer, and in the audit trail
    const list = await t.request('GET', '/customers?search=Ama');
    assert.equal(list.body.data[0].store_credit, 20);
    assert.equal((await t.request('GET', `/customers/${ama.id}`)).body.data.store_credit, 20);
    const audit = await t.db('audit_logs').where('action', 'store_credit_added').first();
    assert.match(audit.description, /^Store credit of 20\.00 added for Ama Mensah by return RET-.* \(balance 20\.00\)$/);
  });

  it('for a sale made without a customer, the customer is chosen at the refund', async () => {
    const kofi = await createCustomer('Kofi Boateng');
    const { sale, item } = await sold(2);

    const noCustomer = await refund(sale, item, 1, { refund_method: 'store_credit' });
    assert.equal(noCustomer.status, 400);
    assert.equal(noCustomer.body.error.code, 'CUSTOMER_REQUIRED');
    assert.equal(await t.count('returns', { sale_id: sale.id }), 0);

    const unknown = await refund(sale, item, 1, { refund_method: 'store_credit', customer_id: 'no-such-customer' });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error.message, /Customer not found/);

    const answer = await refund(sale, item, 1, { refund_method: 'store_credit', customer_id: kofi.id });
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    assert.equal((await credit(kofi)).balance, 10);
  });

  it('a sale\'s store credit can\'t go to another customer than the sale\'s', async () => {
    const ama = await createCustomer('Ama Owusu');
    const kofi = await createCustomer('Kofi Owusu');
    const { sale, item } = await sold(1, { customer_id: ama.id });
    const answer = await refund(sale, item, 1, { refund_method: 'store_credit', customer_id: kofi.id });
    assert.equal(answer.status, 400);
    assert.match(answer.body.error.message, /Ama Owusu's: the store credit goes to them/);
    assert.equal(await t.count('customer_credits'), 0);
  });

  it('cash and original-method refunds of a sale paid without store credit add no credit', async () => {
    const ama = await createCustomer('Ama Asante');
    const { sale, item } = await sold(2, { customer_id: ama.id });
    assert.equal((await refund(sale, item, 1, { refund_method: 'cash' })).status, 201);
    const second = await refund(sale, item, 1, { refund_method: 'original_method' });
    assert.equal(second.status, 201);
    assert.equal(second.body.data.store_credit, null);
    assert.equal(await t.count('customer_credits'), 0);
  });
});

describe('Paying with store credit', () => {
  // A customer with `amount` of store credit (refunded from an earlier sale)
  async function customerWithCredit(name, units) {
    const customer = await createCustomer(name);
    const { sale, item } = await sold(units, { customer_id: customer.id });
    assert.equal((await refund(sale, item, units, { refund_method: 'store_credit' })).status, 201);
    return customer;
  }

  it('pays all or part of a sale, never more than the balance', async () => {
    const yaw = await customerWithCredit('Yaw Darko', 3); // 30.00

    // Not without the customer
    const noCustomer = await sell(1, { payments: [{ method: 'Store Credit', amount: 10 }] });
    assert.equal(noCustomer.status, 400);
    assert.equal(noCustomer.body.error.code, 'CUSTOMER_REQUIRED');

    // Not past the balance: nothing is saved
    const salesBefore = await t.count('sales');
    const tooMuch = await sell(4, { customer_id: yaw.id, payments: [{ method: 'Store Credit', amount: 40 }] });
    assert.equal(tooMuch.status, 400);
    assert.equal(tooMuch.body.error.code, 'NOT_ENOUGH_CREDIT');
    assert.match(tooMuch.body.error.message, /Yaw Darko has 30\.00 of store credit, less than the 40\.00 asked for/);
    assert.equal(await t.count('sales'), salesBefore);
    assert.equal(await t.stockOf(tooMuch.batch), 20);

    // All of a sale, sent as 'store_credit': stored as 'Store Credit'
    const whole = await sold(1, { customer_id: yaw.id, payment_method: 'store_credit' });
    assert.equal(whole.sale.payment_method, 'Store Credit');
    assert.equal((await credit(yaw)).balance, 20);

    // Part of a sale, the rest in cash
    const split = await sold(3, {
      customer_id: yaw.id,
      payments: [{ method: 'Store Credit', amount: 20 }, { method: 'Cash', amount: 10 }],
    });
    assert.equal(split.sale.payment_method, 'Mixed (Store Credit, Cash)');
    const { balance, entries } = await credit(yaw);
    assert.equal(balance, 0);
    assert.deepEqual(entries.map((entry) => [entry.kind, entry.amount, entry.sale_number ?? null]), [
      ['sale', -20, split.sale.sale_number],
      ['sale', -10, whole.sale.sale_number],
      ['refund', 30, entries[2].sale_number],
    ]);
    const audit = await t.db('audit_logs').where('action', 'store_credit_used').orderBy('created_at').pluck('description');
    assert.match(audit.at(-1), /^Store credit of 20\.00 used by Yaw Darko on sale .* \(balance 0\.00\)$/);
  });

  it('counts only the cash part at cash-up, and shows as Store Credit in the takings', async () => {
    const esi = await customerWithCredit('Esi Quaye', 2); // 20.00
    const till = await t.request('POST', '/cash-sessions/open', { body: { opening_balance: 50 } });
    assert.equal(till.status, 201, JSON.stringify(till.body));

    // Earlier tests sold with store credit today too
    const takings = async () => (await t.request('GET', '/sales/summary?period=today')).body.data.payments['Store Credit']?.amount ?? 0;
    const takingsBefore = await takings();

    const { sale } = await sold(3, { customer_id: esi.id, payments: [{ method: 'Store Credit', amount: 20 }, { method: 'Cash', amount: 10 }] });
    const figures = (await t.request('GET', `/cash-sessions/${till.body.data.id}/expected`)).body.data;
    assert.equal(figures.cashSales, 10);
    assert.equal(figures.expectedBalance, 60);

    assert.equal(await takings(), takingsBefore + 20);
    const filtered = (await t.request('GET', '/sales?payment_method=store_credit&period=today&limit=100')).body.data;
    assert.ok(filtered.some((row) => row.id === sale.id));
    assert.ok(filtered.every((row) => /store credit/i.test(row.payment_method)));
  });

  it('a sale paid with it is never refunded in cash: original method gives the credit part back', async () => {
    const abena = await customerWithCredit('Abena Ofori', 1); // 10.00
    // 30.00: 10.00 store credit, 20.00 cash
    const { sale, item } = await sold(3, {
      customer_id: abena.id,
      payments: [{ method: 'Store Credit', amount: 10 }, { method: 'Cash', amount: 20 }],
    });
    assert.equal((await credit(abena)).balance, 0);

    const inCash = await refund(sale, item, 1, { refund_method: 'cash' });
    assert.equal(inCash.status, 400);
    assert.equal(inCash.body.error.code, 'STORE_CREDIT_NOT_CASH');

    // 10.00 back: a third of each tender, 3.33 to store credit
    const first = await refund(sale, item, 1, { refund_method: 'original_method' });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.store_credit.amount, 3.33);
    assert.equal((await credit(abena)).balance, 3.33);

    // The rest: the store credit part adds up to the 10.00 paid with it
    const rest = await refund(sale, item, 2, { refund_method: 'original_method' });
    assert.equal(rest.status, 201, JSON.stringify(rest.body));
    assert.equal(rest.body.data.store_credit.amount, 6.67);
    assert.equal((await credit(abena)).balance, 10);
  });

  it('is stored as whole pesewas', async () => {
    const ama = await createCustomer('Ama Pesewa');
    await assert.rejects(
      t.db('customer_credits').insert({
        id: 'c1', organization_id: t.organization.id, customer_id: ama.id, branch_id: t.branch.id,
        amount: 12.5, kind: 'refund', user_id: t.users.admin.id, created_at: new Date().toISOString(),
      }),
      NOT_WHOLE_PESEWAS
    );
  });

  it('GET /customers/:id/credit is only for the organization\'s customers', async () => {
    const missing = await t.request('GET', '/customers/no-such-customer/credit');
    assert.equal(missing.status, 404);
  });
});
