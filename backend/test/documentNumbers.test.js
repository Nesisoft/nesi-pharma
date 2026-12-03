import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { startTestServer, sqliteOnly } from './harness.js';
import { isUniqueViolation } from '../src/db/dialect.js';
import { DOCUMENTS, YEAR, OLD_DATE, documentRow, pad } from './documentFixtures.js';

describe('Document numbers', () => {
  let t;
  let helpers;

  before(async () => {
    t = await startTestServer();
    helpers = await import('../src/utils/helpers.js');
  });

  after(async () => {
    await t?.close();
  });

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * A pharmacy of its own (organization, branch, an admin and two cashiers),
   * so each test starts with empty sequences
   */
  async function newPharmacy() {
    const stamp = new Date().toISOString();
    const organizationId = crypto.randomUUID();
    await t.db('organizations').insert({ id: organizationId, name: 'Numbers Pharmacy', created_at: stamp, updated_at: stamp });
    // A plan with every feature: the server refuses features outside the plan
    await t.fullPlanFor(organizationId);
    const pharmacy = { organizationId, tokens: {}, users: {} };
    pharmacy.addBranch = async (name) => {
      const id = crypto.randomUUID();
      await t.db('branches').insert({ id, organization_id: organizationId, name, is_main: 0, created_at: stamp });
      return id;
    };
    pharmacy.branchId = await pharmacy.addBranch('Main');
    // A user of the pharmacy (sales and tills always go to the user's own branch)
    pharmacy.addUser = async (name, role, branchId = pharmacy.branchId) => {
      const user = {
        id: crypto.randomUUID(),
        organization_id: organizationId,
        branch_id: branchId,
        username: `${name}-${organizationId.slice(0, 8)}`,
        password_hash: 'not used',
        full_name: `Numbers ${name}`,
        role,
        created_at: stamp,
        updated_at: stamp,
      };
      await t.db('users').insert(user);
      pharmacy.users[name] = user;
      pharmacy.tokens[name] = await t.tokenFor(user);
      return user;
    };
    for (const [name, role] of [
      ['admin', 'admin'],
      ['cashier', 'cashier'],
      ['cashier2', 'cashier'],
    ]) {
      await pharmacy.addUser(name, role);
    }
    pharmacy.owner = { organizationId, branchId: pharmacy.branchId, userId: pharmacy.users.admin.id };
    pharmacy.request = (method, path, { as = 'admin', ...options } = {}) =>
      t.request(method, path, { ...options, token: pharmacy.tokens[as] });

    // A product with a batch in a branch
    pharmacy.stock = async (branchId = pharmacy.branchId, quantity = 10) => {
      const productId = crypto.randomUUID();
      await t.db('products').insert({
        id: productId,
        organization_id: organizationId,
        name: `Product ${productId.slice(0, 6)}`,
        is_active: 1,
        created_at: stamp,
        updated_at: stamp,
      });
      const batchNumber = `B-${productId.slice(0, 6)}`;
      await t.db('inventory').insert({
        id: crypto.randomUUID(),
        branch_id: branchId,
        product_id: productId,
        batch_number: batchNumber,
        expiry_date: '2099-12-31',
        quantity_in_stock: quantity,
        cost_price: 5,
        selling_price: 10,
        is_active: 1,
        created_at: stamp,
        updated_at: stamp,
      });
      return { product_id: productId, batch_number: batchNumber };
    };

    // A sale by `as`, from stock in the seller's own branch (where every sale goes)
    pharmacy.sell = async ({ quantity = 1, stock = 10, as = 'admin' } = {}) => {
      const line = await pharmacy.stock(pharmacy.users[as].branch_id, stock);
      return pharmacy.request('POST', '/sales', {
        as,
        body: { payment_method: 'Cash', items: [{ ...line, quantity }] },
      });
    };

    pharmacy.supplier = async () => {
      const supplierId = crypto.randomUUID();
      await t.db('suppliers').insert({ id: supplierId, organization_id: organizationId, name: 'Supplier', created_at: stamp, updated_at: stamp });
      await t.db('supplier_accounts').insert({
        id: crypto.randomUUID(),
        organization_id: organizationId,
        supplier_id: supplierId,
        created_at: stamp,
        updated_at: stamp,
      });
      return supplierId;
    };

    // What each screen sends to create one document of a type (a function
    // returning the request, so prerequisites are made beforehand)
    pharmacy.creator = async (type, as = 'admin') => {
      const supplierId = await pharmacy.supplier();
      const productId = (await pharmacy.stock()).product_id;
      const grnBody = {
        supplier_id: supplierId,
        items: [{ product_id: productId, batch_number: `G-${crypto.randomUUID().slice(0, 6)}`, received_quantity: 1, unit_cost: 1, selling_price: 2 }],
      };
      switch (type) {
        case 'sale': {
          const line = await pharmacy.stock();
          return () => pharmacy.request('POST', '/sales', { as, body: { payment_method: 'Cash', items: [{ ...line, quantity: 1 }] } });
        }
        case 'return': {
          const sale = (await pharmacy.sell()).body.data;
          const item = await t.db('sale_items').where('sale_id', sale.id).first();
          return () =>
            pharmacy.request('POST', '/returns', { as, body: { sale_id: sale.id, items: [{ sale_item_id: item.id, quantity_returned: 1 }] } });
        }
        case 'prescription':
          return () => pharmacy.request('POST', '/prescriptions', { as, body: { items: [{ product_id: productId, quantity: 1 }] } });
        case 'purchase_order':
          return () =>
            pharmacy.request('POST', '/purchase-orders', {
              as,
              body: { supplier_id: supplierId, items: [{ product_id: productId, expected_quantity: 1, unit_cost: 1 }] },
            });
        case 'goods_receipt':
          return () => pharmacy.request('POST', '/goods-receipts', { as, body: grnBody });
        case 'supplier_invoice':
          return () =>
            pharmacy.request('POST', '/supplier-invoices', {
              as,
              body: { supplier_id: supplierId, items: [{ product_id: productId, quantity: 1, unit_cost: 5 }] },
            });
        case 'supplier_invoice_from_grn': {
          const grn = (await pharmacy.request('POST', '/goods-receipts', { body: grnBody })).body.data;
          assert.equal((await pharmacy.request('PUT', `/goods-receipts/${grn.id}/post`)).status, 200);
          return () => pharmacy.request('POST', `/goods-receipts/${grn.id}/create-invoice`, { as, body: {} });
        }
        case 'supplier_payment': {
          const invoice = (
            await pharmacy.request('POST', '/supplier-invoices', {
              body: { supplier_id: supplierId, items: [{ product_id: productId, quantity: 1, unit_cost: 5 }] },
            })
          ).body.data;
          assert.equal((await pharmacy.request('POST', `/supplier-invoices/${invoice.id}/post`)).status, 200);
          return () =>
            pharmacy.request('POST', '/supplier-payments', { as, body: { invoice_id: invoice.id, amount: 1, payment_method: 'cash' } });
        }
        default:
          throw new Error(type);
      }
    };
    return pharmacy;
  }

  async function counter(type, scopeId, year = YEAR) {
    const row = await t.db('document_counters').where({ document_type: type, scope_id: scopeId, year }).first();
    return row ? row.last_number : null;
  }

  async function insertDocument(type, owner, number, options) {
    await t.db(DOCUMENTS[type].table).insert(documentRow(type, owner, number, options));
  }

  // Hold the only pooled connection (as a backup snapshot or a long sale
  // does) while requests arrive, so they queue up and run back to back
  async function whileConnectionBusy(send) {
    const connection = await t.db.client.acquireConnection();
    let pending;
    try {
      pending = send();
      await sleep(300);
    } finally {
      await t.db.client.releaseConnection(connection);
    }
    return Promise.all(pending);
  }

  describe('the sequence', () => {
    it('carries on past 9999, comparing numbers as numbers', async () => {
      const pharmacy = await newPharmacy();
      await insertDocument('sale', pharmacy.owner, `SL-${YEAR}-9998`);
      await insertDocument('sale', pharmacy.owner, `SL-${YEAR}-9999`);

      const numbers = [];
      for (let i = 0; i < 3; i += 1) {
        const { status, body } = await pharmacy.sell();
        assert.equal(status, 201, JSON.stringify(body));
        numbers.push(body.data.sale_number);
      }

      assert.deepEqual(numbers, [`SL-${YEAR}-10000`, `SL-${YEAR}-10001`, `SL-${YEAR}-10002`]);
      assert.equal(await counter('sale', pharmacy.branchId), 10002);
    });

    it('carries on past 9999 for documents numbered per organization', async () => {
      const pharmacy = await newPharmacy();
      await t.db('document_counters').insert({
        document_type: 'purchase_order',
        scope_id: pharmacy.organizationId,
        year: YEAR,
        last_number: 9999,
        updated_at: OLD_DATE,
      });
      const create = await pharmacy.creator('purchase_order');

      const first = await create();
      const second = await create();

      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.deepEqual([first.body.data.po_number, second.body.data.po_number], [`PO-${YEAR}-10000`, `PO-${YEAR}-10001`]);
    });

    it('starts from the highest well-formed number, ignoring malformed, lowercase and absurdly long ones', async () => {
      const pharmacy = await newPharmacy();
      for (const number of [
        `RX-${YEAR}-0041`,
        `RX-${YEAR}-0042-COPY`,
        `rx-${YEAR}-0099`,
        `RX-${YEAR}-`,
        `RX-${YEAR}-00007`,
        `RX-${YEAR}-x500`,
        `RX-${YEAR}-${'9'.repeat(23)}`,
        `RX-${YEAR - 1}-0500`,
        `RX-1731234567890`,
      ]) {
        await insertDocument('prescription', pharmacy.owner, number);
      }

      const { status, body } = await (await pharmacy.creator('prescription'))();

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.prescription_number, `RX-${YEAR}-0042`);
      assert.equal(await counter('prescription', pharmacy.organizationId), 42);
    });

    it('skips numbers already used by documents saved without the counter', async () => {
      const pharmacy = await newPharmacy();
      await t.db('document_counters').insert({
        document_type: 'sale',
        scope_id: pharmacy.branchId,
        year: YEAR,
        last_number: 5,
        updated_at: OLD_DATE,
      });
      // e.g. written by an import after the update
      await insertDocument('sale', pharmacy.owner, `SL-${YEAR}-0006`, { createdAt: new Date().toISOString() });

      const { status, body } = await pharmacy.sell();

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.sale_number, `SL-${YEAR}-0007`);
      assert.equal(await counter('sale', pharmacy.branchId), 7);
    });

    it('catches up when the counter is far behind the documents', async () => {
      const pharmacy = await newPharmacy();
      const count = helpers.DOCUMENT_NUMBER_SKIP_LIMIT + 500;
      const rows = [];
      for (let n = 1; n <= count; n += 1) {
        rows.push(documentRow('goods_receipt', pharmacy.owner, `GRN-${YEAR}-${pad(n)}`));
      }
      for (let i = 0; i < rows.length; i += 200) {
        await t.db('goods_receipts').insert(rows.slice(i, i + 200));
      }
      await t.db('document_counters').insert({
        document_type: 'goods_receipt',
        scope_id: pharmacy.organizationId,
        year: YEAR,
        last_number: 0,
        updated_at: OLD_DATE,
      });

      const { status, body } = await (await pharmacy.creator('goods_receipt'))();

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.grn_number, `GRN-${YEAR}-${count + 1}`);
    });

    it('gives a failed sale\'s number to the next sale', async () => {
      const pharmacy = await newPharmacy();
      assert.equal((await pharmacy.sell()).body.data.sale_number, `SL-${YEAR}-0001`);

      // Not enough stock: found only after the sale was numbered and saved
      const short = await pharmacy.sell({ quantity: 5, stock: 2 });
      assert.equal(short.status, 400);
      assert.equal(short.body.error.code, 'INSUFFICIENT_STOCK');

      // Any other failure later in the transaction
      const undo = await t.failInserts('sale_payments', 'Simulated failure');
      try {
        assert.equal((await pharmacy.sell()).status, 500);
      } finally {
        await undo();
      }

      const next = await pharmacy.sell();
      assert.equal(next.body.data.sale_number, `SL-${YEAR}-0002`);
      assert.equal(await counter('sale', pharmacy.branchId), 2);
      assert.equal(await t.count('sales', { branch_id: pharmacy.branchId }), 2);
    });

    it('starts again at 0001 in a new year and keeps the old year\'s counter', async () => {
      const pharmacy = await newPharmacy();
      const next = (date) =>
        t.db.transaction((trx) => helpers.nextDocumentNumber(trx, 'purchase_order', pharmacy.organizationId, date));

      assert.equal(await next(new Date(YEAR, 11, 31, 23, 59)), `PO-${YEAR}-0001`);
      assert.equal(await next(new Date(YEAR + 1, 0, 1, 0, 1)), `PO-${YEAR + 1}-0001`);
      assert.equal(await next(new Date(YEAR + 1, 0, 2)), `PO-${YEAR + 1}-0002`);
      // A PC whose clock goes back carries on in its own year
      assert.equal(await next(new Date(YEAR, 11, 31)), `PO-${YEAR}-0002`);
      assert.equal(await counter('purchase_order', pharmacy.organizationId, YEAR), 2);
      assert.equal(await counter('purchase_order', pharmacy.organizationId, YEAR + 1), 2);
    });

    it('takes the year from this computer\'s clock', async (context) => {
      const pharmacy = await newPharmacy();
      context.mock.timers.enable({ apis: ['Date'], now: new Date(YEAR + 2, 0, 1, 0, 0, 30) });
      try {
        const number = await t.db.transaction((trx) => helpers.nextDocumentNumber(trx, 'prescription', pharmacy.organizationId));
        assert.equal(number, `RX-${YEAR + 2}-0001`);
      } finally {
        context.mock.timers.reset();
      }
    });

    it('must run in a transaction, with a branch or organization', async () => {
      await assert.rejects(helpers.nextDocumentNumber(t.db, 'sale', t.branch.id), /transaction/);
      await assert.rejects(
        t.db.transaction((trx) => helpers.nextDocumentNumber(trx, 'sale', null)),
        (error) => error instanceof helpers.ApiError && error.status === 400 && /branch/.test(error.message)
      );
      await assert.rejects(
        t.db.transaction((trx) => helpers.nextDocumentNumber(trx, 'invoice', t.organization.id)),
        /Unknown document type/
      );
    });
  });

  describe('branches', () => {
    it('number sales, returns and cash sessions per branch', async () => {
      const pharmacy = await newPharmacy();
      const other = await pharmacy.addBranch('Second');
      // Sales and tills go to the seller's own branch: a user of each branch
      await pharmacy.addUser('otherAdmin', 'admin', other);

      const sales = [];
      for (const as of ['admin', 'admin', 'otherAdmin', 'admin', 'otherAdmin']) {
        const { status, body } = await pharmacy.sell({ as });
        assert.equal(status, 201, JSON.stringify(body));
        sales.push(body.data);
      }
      assert.deepEqual(
        sales.map((sale) => sale.branch_id),
        [pharmacy.branchId, pharmacy.branchId, other, pharmacy.branchId, other]
      );
      assert.deepEqual(
        sales.map((sale) => sale.sale_number),
        [`SL-${YEAR}-0001`, `SL-${YEAR}-0002`, `SL-${YEAR}-0001`, `SL-${YEAR}-0003`, `SL-${YEAR}-0002`]
      );

      // An admin may refund another branch's sale; it is numbered there
      for (const sale of [sales[0], sales[2]]) {
        const item = await t.db('sale_items').where('sale_id', sale.id).first();
        const { status, body } = await pharmacy.request('POST', '/returns', {
          body: { sale_id: sale.id, items: [{ sale_item_id: item.id, quantity_returned: 1 }] },
        });
        assert.equal(status, 201, JSON.stringify(body));
        assert.equal(body.data.return_number, `RET-${YEAR}-0001`);
      }

      const tills = [
        await pharmacy.request('POST', '/cash-sessions/open', { as: 'otherAdmin', body: { opening_balance: 0 } }),
        await pharmacy.request('POST', '/cash-sessions/open', { as: 'cashier', body: { opening_balance: 0 } }),
      ];
      assert.deepEqual(tills.map((till) => till.status), [201, 201]);
      assert.deepEqual(tills.map((till) => till.body.data.session_number), [`CS-${YEAR}-0001`, `CS-${YEAR}-0001`]);
    });

    it('refuse a new duplicate in one branch, but not in another branch', async () => {
      const pharmacy = await newPharmacy();
      const other = await pharmacy.addBranch('Second');
      const owner = pharmacy.owner;
      const created = (await pharmacy.sell()).body.data.sale_number;
      const createdAt = new Date().toISOString();

      await assert.rejects(insertDocument('sale', owner, created, { createdAt }), (error) => isUniqueViolation(error));
      await insertDocument('sale', { ...owner, branchId: other }, created, { createdAt });
    });

    it('keep the duplicates of documents from before the counters', {
      skip: sqliteOnly('a PostgreSQL database never had documents from before migration 023'),
    }, async () => {
      const pharmacy = await newPharmacy();
      const owner = pharmacy.owner;
      // Documents from before the update keep their numbers, duplicates too
      await insertDocument('sale', owner, `SL-${YEAR - 1}-0100`);
      await insertDocument('sale', owner, `SL-${YEAR - 1}-0100`);
      assert.equal(await t.count('sales', { branch_id: pharmacy.branchId, sale_number: `SL-${YEAR - 1}-0100` }), 2);
    });
  });

  describe('requests queued behind a busy connection', () => {
    for (const type of [
      'sale',
      'return',
      'prescription',
      'purchase_order',
      'goods_receipt',
      'supplier_invoice',
      'supplier_invoice_from_grn',
      'supplier_payment',
    ]) {
      it(`get different numbers: ${type.replaceAll('_', ' ')}`, async () => {
        const pharmacy = await newPharmacy();
        // Both from the same user: different users run different queries
        // first, which can hide the race
        const first = await pharmacy.creator(type);
        const second = await pharmacy.creator(type);

        const results = await whileConnectionBusy(() => [first(), second()]);

        for (const { status, body } of results) {
          assert.equal(status, 201, JSON.stringify(body));
        }
        // The pharmacy had no document of this type yet
        const { column, prefix } = DOCUMENTS[type === 'supplier_invoice_from_grn' ? 'supplier_invoice' : type];
        const numbers = results.map(({ body }) => body.data[column]);
        assert.deepEqual(numbers.sort(), [`${prefix}-${YEAR}-0001`, `${prefix}-${YEAR}-0002`]);
      });
    }

    it('get different numbers: cash sessions of two cashiers of one branch', async () => {
      const pharmacy = await newPharmacy();

      // Two users with the same role: an admin skips the permission queries,
      // which would put the requests out of step and hide the race
      const results = await whileConnectionBusy(() => [
        pharmacy.request('POST', '/cash-sessions/open', { as: 'cashier', body: { opening_balance: 10 } }),
        pharmacy.request('POST', '/cash-sessions/open', { as: 'cashier2', body: { opening_balance: 10 } }),
      ]);

      assert.deepEqual(results.map(({ status }) => status), [201, 201]);
      assert.deepEqual(results.map(({ body }) => body.data.session_number).sort(), [`CS-${YEAR}-0001`, `CS-${YEAR}-0002`]);
    });

    it('open one cash session when one user opens the till twice', async () => {
      const pharmacy = await newPharmacy();

      const results = await whileConnectionBusy(() => [
        pharmacy.request('POST', '/cash-sessions/open', { as: 'cashier', body: { opening_balance: 10 } }),
        pharmacy.request('POST', '/cash-sessions/open', { as: 'cashier', body: { opening_balance: 10 } }),
      ]);

      assert.deepEqual(results.map(({ status }) => status).sort(), [201, 400]);
      assert.equal(results.find(({ status }) => status === 400).body.error.code, 'SESSION_EXISTS');
      assert.equal(await t.count('cash_sessions', { user_id: pharmacy.users.cashier.id, status: 'open' }), 1);
    });
  });

  describe('cash sessions', () => {
    it('take the newest open session as the current one (older versions could open two)', async () => {
      const pharmacy = await newPharmacy();
      const owner = { ...pharmacy.owner, userId: pharmacy.users.cashier.id };
      await insertDocument('cash_session', owner, `CS-${YEAR}-0001`, {
        status: 'open',
        opened_at: '2026-01-05T08:00:00.000Z',
        createdAt: '2026-01-05T08:00:00.000Z',
      });
      await insertDocument('cash_session', owner, `CS-${YEAR}-0002`, {
        status: 'open',
        opened_at: '2026-01-05T08:00:01.000Z',
        createdAt: '2026-01-05T08:00:01.000Z',
        id: '00000000-newest',
      });

      for (let i = 0; i < 3; i += 1) {
        const { body } = await pharmacy.request('GET', '/cash-sessions/current', { as: 'cashier' });
        assert.equal(body.data.id, '00000000-newest');
      }
      const open = await pharmacy.request('POST', '/cash-sessions/open', { as: 'cashier', body: { opening_balance: 0 } });
      assert.equal(open.status, 400);
      assert.equal(open.body.error.code, 'SESSION_EXISTS');
    });
  });

  describe('a number taken at the last moment', () => {
    it('is refused with a plain 409 and nothing is saved', async () => {
      const pharmacy = await newPharmacy();
      const create = await pharmacy.creator('purchase_order');
      assert.equal((await create()).status, 201);
      // Something else saves the same number just before the order
      const undo = await t.addInsertTrigger('test_take_po_number', 'purchase_orders', {
        when: "NEW.id NOT LIKE '%-copy'",
        body: `
          INSERT INTO purchase_orders (id, organization_id, branch_id, po_number, supplier_id, status,
                                       total_estimated_cost, created_by, created_at, updated_at)
          VALUES (NEW.id || '-copy', NEW.organization_id, NEW.branch_id, NEW.po_number, NEW.supplier_id, 'draft',
                  0, NEW.created_by, NEW.created_at, NEW.updated_at);`,
      });
      let refused;
      try {
        refused = await create();
      } finally {
        await undo();
      }

      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.body.error.code, 'DOCUMENT_NUMBER_CONFLICT');
      assert.match(refused.body.error.message, /^This purchase order wasn't saved because its number is already used by another purchase order/);
      assert.doesNotMatch(refused.body.error.message, /SQLITE|constraint/i);
      assert.equal(await t.count('purchase_orders', { organization_id: pharmacy.organizationId }), 1);
      assert.equal(await counter('purchase_order', pharmacy.organizationId), 1);

      const next = await create();
      assert.equal(next.body.data.po_number, `PO-${YEAR}-0002`);
    });

    it('is told apart from other unique errors', () => {
      const error = (message) => Object.assign(new Error(message), { code: 'SQLITE_CONSTRAINT_UNIQUE' });

      assert.equal(helpers.documentNumberConflict(error('UNIQUE constraint failed: sales.idempotency_key')), null);
      assert.equal(helpers.documentNumberConflict(new Error('no such table: sales')), null);
      assert.equal(
        helpers.documentNumberConflict(error('UNIQUE constraint failed: sales.branch_id, sales.sale_number')).status,
        409
      );
      assert.equal(
        helpers.documentNumberConflict(
          error("UNIQUE constraint failed: index 'cash_sessions_branch_id_session_number_unique'")
        ).code,
        'DOCUMENT_NUMBER_CONFLICT'
      );

      // PostgreSQL names the index
      const postgres = (constraint) => Object.assign(
        new Error(`insert into "x" - duplicate key value violates unique constraint "${constraint}"`),
        { code: '23505', constraint }
      );
      assert.equal(helpers.documentNumberConflict(postgres('sales_idempotency_key_unique')), null);
      assert.equal(helpers.documentNumberConflict(postgres('sales_branch_id_sale_number_unique')).status, 409);
      assert.equal(helpers.documentNumberConflict(postgres('purchase_orders_organization_id_po_number_unique')).code, 'DOCUMENT_NUMBER_CONFLICT');
    });
  });

  it('has no next-number previews any more (they never reserved the number)', async () => {
    for (const path of [
      '/sales/next-number',
      '/purchase-orders/next-number',
      '/goods-receipts/next-number',
      '/supplier-invoices/next-number',
      '/supplier-payments/next-reference',
    ]) {
      const { status, body } = await t.request('GET', path);
      assert.equal(status, 404, `${path}: ${JSON.stringify(body)}`);
    }
  });

  it('every document table has created_at, which the unique indexes rely on', async () => {
    for (const { table } of Object.values(DOCUMENTS)) {
      const createdAt = await t.db(table).columnInfo('created_at');
      assert.ok(createdAt?.type, table);
      assert.equal(createdAt.nullable, false, table);
    }
  });
});
