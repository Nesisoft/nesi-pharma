/**
 * List pages must read only the rows of their page, not sort or scan a whole
 * table: the backend answers one request at a time, so a slow list holds up
 * the till (migration 028). Captures the SQL the real list endpoints run and
 * checks SQLite's plan for the queries that matter.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, sqliteOnly } from './harness.js';

const LIST_INDEXES = [
  'products_organization_id_name_nocase_id_index',
  'sales_branch_id_created_by_sale_date_index',
  'sales_customer_id_sale_date_index',
  'audit_logs_organization_id_created_at_index',
];

describe('List queries use their indexes', { skip: sqliteOnly('it reads SQLite query plans') }, () => {
  let t;
  let customer;

  before(async () => {
    t = await startTestServer();
    const { generateId, now } = await import('../src/utils/helpers.js');
    customer = { id: generateId(), organization_id: t.organization.id, full_name: 'Ama Mensah', phone: '0241234567', created_at: now(), updated_at: now() };
    await t.db('customers').insert(customer);
    const product = await t.createProduct({ name: 'Paracetamol 500mg' });
    const batch = await t.createBatch(product, { quantity: 100 });
    for (const as of ['admin', 'cashier']) {
      const { status, body } = await t.request('POST', '/sales', {
        as,
        body: { payment_method: 'Cash', customer_id: customer.id, items: [{ product_id: product.id, batch_number: batch.batch_number, quantity: 1 }] },
      });
      assert.equal(status, 201, JSON.stringify(body));
    }
  });

  after(async () => {
    await t?.close();
  });

  // The plans of the SELECTs a request runs that match `pattern`
  async function plansFor(route, pattern, { as = 'admin' } = {}) {
    const captured = [];
    const listener = (query) => {
      if (/^\s*select/i.test(query.sql) && pattern.test(query.sql)) captured.push(query);
    };
    t.db.on('query', listener);
    try {
      const { status, body } = await t.request('GET', route, { as });
      assert.equal(status, 200, JSON.stringify(body));
    } finally {
      t.db.removeListener('query', listener);
    }
    assert.ok(captured.length > 0, `no query matching ${pattern} was captured for ${route}`);
    const plans = [];
    for (const { sql, bindings } of captured) {
      const rows = await t.db.raw(`EXPLAIN QUERY PLAN ${sql}`, bindings);
      plans.push({ sql, plan: rows.map((row) => row.detail).join(' | ') });
    }
    return plans;
  }

  // The queries that read a page of rows (not the count)
  const pageQueries = (plans) => plans.filter(({ sql }) => /\blimit\b/i.test(sql) && !/count\(\*\)/i.test(sql));

  it('has the list indexes after the migrations', async () => {
    const names = (await t.db.raw("SELECT name FROM sqlite_master WHERE type = 'index'")).map((row) => row.name);
    for (const name of LIST_INDEXES) assert.ok(names.includes(name), name);
  });

  it('pages products by name without sorting the whole table', async () => {
    const [page] = pageQueries(await plansFor('/products?page=2', /from `products`/i));
    assert.match(page.plan, /products_organization_id_name_nocase_id_index/, `${page.sql}\n${page.plan}`);
    assert.doesNotMatch(page.plan, /TEMP B-TREE/, `${page.sql}\n${page.plan}`);
  });

  it("pages a cashier's own sales from the branch, user and date index", async () => {
    const plans = await plansFor('/sales', /from `sales` as `s`/i, { as: 'cashier' });
    for (const { sql, plan } of plans) {
      assert.match(plan, /sales_branch_id_created_by_sale_date_index/, `${sql}\n${plan}`);
      assert.doesNotMatch(plan, /TEMP B-TREE/, `${sql}\n${plan}`);
    }
  });

  it('pages the whole branch newest first from the branch and date index', async () => {
    const [page] = pageQueries(await plansFor('/sales', /from `sales` as `s`/i));
    assert.match(page.plan, /sales_branch_id_sale_date_index/, `${page.sql}\n${page.plan}`);
    assert.doesNotMatch(page.plan, /TEMP B-TREE/, `${page.sql}\n${page.plan}`);
  });

  const year = new Date().getFullYear();
  for (const search of [`SL-${year}-0001`, `sl-${year}-1`, `SL-${year}`, '1']) {
    it(`finds receipt "${search}" through the receipt number index`, async () => {
      const [page] = pageQueries(await plansFor(`/sales?search=${encodeURIComponent(search)}`, /from `sales` as `s`/i));
      assert.match(page.plan, /sales_sale_number_index/, `${page.sql}\n${page.plan}`);
      assert.doesNotMatch(page.plan, /SCAN s\b/, `${page.sql}\n${page.plan}`);
    });
  }

  it("reads a customer's purchases from the customer index", async () => {
    const [page] = pageQueries(await plansFor(`/customers/${customer.id}/purchases`, /from `sales` as `s`/i));
    assert.match(page.plan, /sales_customer_id_sale_date_index/, `${page.sql}\n${page.plan}`);
  });

  it('finds sales by customer name through the customer index', async () => {
    const [page] = pageQueries(await plansFor('/sales?search=Mensah', /from `sales` as `s`/i));
    assert.match(page.plan, /sales_customer_id_sale_date_index/, `${page.sql}\n${page.plan}`);
    assert.doesNotMatch(page.plan, /SCAN s\b/, `${page.sql}\n${page.plan}`);
  });

  it('pages the audit trail newest first from the organization and date index', async () => {
    const [page] = pageQueries(await plansFor('/audit-logs?period=week', /from `audit_logs` as `al`/i));
    assert.match(page.plan, /audit_logs_organization_id_created_at_index/, `${page.sql}\n${page.plan}`);
    assert.doesNotMatch(page.plan, /TEMP B-TREE FOR ORDER BY/, `${page.sql}\n${page.plan}`);
  });

  it('pages stock by product name, products first, without sorting every batch', async () => {
    const [page] = pageQueries(await plansFor('/inventory', /from `products` as `p`/i));
    assert.match(page.plan, /products_organization_id_name_nocase_id_index/, `${page.sql}\n${page.plan}`);
    // Only the batches of one product are put in order
    assert.doesNotMatch(page.plan, /TEMP B-TREE FOR ORDER BY/, `${page.sql}\n${page.plan}`);
  });

  it('counts stock from the inventory table alone', async () => {
    const plans = await plansFor('/inventory', /count\(\*\)/i);
    for (const { sql } of plans) {
      assert.doesNotMatch(sql, /`products`/, sql);
    }
  });

  it("adds up a cashier's own totals from the branch, user and date index", async () => {
    const plans = await plansFor('/sales/summary?period=month', /from `sales` as `s`|join `sales` as `s`/i, { as: 'cashier' });
    for (const { sql, plan } of plans) {
      if (/from `returns` as `r`/i.test(sql)) continue;
      assert.match(plan, /sales_branch_id_created_by_sale_date_index/, `${sql}\n${plan}`);
    }
  });

  it("reads a user's sales figures (Users page) from the branch, user and date index", async () => {
    const plans = await plansFor(`/users/${t.users.cashier.id}/stats`, /from `sales`/i);
    for (const { sql, plan } of plans) {
      assert.match(plan, /sales_branch_id_created_by_sale_date_index/, `${sql}\n${plan}`);
    }
  });
});
