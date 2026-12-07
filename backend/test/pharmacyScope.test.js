/**
 * Two pharmacies in one database (the cloud edition's shared database,
 * roadmap section 8, phase 2): nothing one pharmacy's users do reaches the
 * other pharmacy's records. Pharmacy A is the seeded one, signed in as its
 * admin (who may do anything in A). Pharmacy B, made here through the API, has
 * a record of every kind, each named "Bravo".
 *
 * - Every route that takes a record's id is tried with B's record (the routes
 *   are read from the routers, so a new route must say here which record it
 *   takes).
 * - Every list is read, as it is and with B's branch asked for.
 * - The writes that name other records are tried with B's.
 *
 * Each must refuse or find nothing, say nothing of B, and leave the database
 * exactly as it was.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { startTestServer, daysFromToday, TEST_PASSWORD } from './harness.js';
import { testsRunOnPostgres } from './postgresTestDatabase.js';
import { makeTempDir, removeDir } from './backupFixtures.js';

const MARK = 'Bravo';

// The routers as src/index.js mounts them (the harness mounts the same)
const ROUTERS = {
  auth: 'auth',
  sales: 'sales',
  returns: 'returns',
  'goods-receipts': 'goodsReceipts',
  'supplier-invoices': 'supplierInvoices',
  'supplier-payments': 'supplierPayments',
  'purchase-orders': 'purchaseOrders',
  prescriptions: 'prescriptions',
  'cash-sessions': 'cashSessions',
  inventory: 'inventory',
  'stock-takes': 'stockTakes',
  approvals: 'approvals',
  'supplier-returns': 'supplierReturns',
  expenses: 'expenses',
  recalls: 'recalls',
  products: 'products',
  licenses: 'licenses',
  backups: 'backups',
  attachments: 'attachments',
  'system-settings': 'systemSettings',
  organizations: 'organizations',
  settings: 'settings',
  reports: 'reports',
  alerts: 'alerts',
  notifications: 'notifications',
  customers: 'customers',
  suppliers: 'suppliers',
  users: 'users',
  'audit-logs': 'auditLogs',
  'product-categories': 'productCategories',
  'held-carts': 'heldCarts',
  branches: 'branches',
  feedback: 'feedback',
  network: 'network',
};

// Which of B's records a route's `:id` is, by the router it is in
const RECORD_OF_ROUTER = {
  attachments: 'attachment',
  branches: 'branch',
  'cash-sessions': 'cashSession',
  customers: 'customer',
  expenses: 'expense',
  feedback: 'feedback',
  'goods-receipts': 'goodsReceipt',
  'held-carts': 'heldCart',
  inventory: 'batch',
  network: 'device',
  notifications: 'notification',
  organizations: 'organization',
  prescriptions: 'prescription',
  'product-categories': 'category',
  products: 'product',
  'purchase-orders': 'purchaseOrder',
  recalls: 'recall',
  returns: 'return',
  sales: 'sale',
  'stock-takes': 'stockTake',
  'supplier-invoices': 'invoice',
  'supplier-returns': 'supplierReturn',
  suppliers: 'supplier',
  users: 'cashier',
};

// Rows that change on every request (a sign-in's last use), never a record
const NOT_COMPARED = new Set(['sessions', 'knex_migrations', 'knex_migrations_lock']);

const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(200)]).toString('base64');

describe('Two pharmacies in one database', () => {
  let t;
  let dataDir;
  const b = {}; // pharmacy B's records' ids
  const a = {}; // pharmacy A's own records, for writes that name one of B's beside them
  let bIds = [];
  let routes = [];
  let baseline;

  const asB = async (method, path, body) => {
    const answer = await t.request(method, path, { token: b.token, body });
    assert.ok(answer.status < 300, `${method} ${path} as pharmacy B: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body.data;
  };

  async function tableNames() {
    if (testsRunOnPostgres()) {
      const rows = await t.db.raw("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'");
      return rows.map((row) => row.name);
    }
    const rows = await t.db.raw("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
    return rows.map((row) => row.name);
  }

  async function snapshot() {
    const tables = {};
    for (const table of (await tableNames()).sort()) {
      if (NOT_COMPARED.has(table)) continue;
      tables[table] = (await t.db(table).select()).map((row) => JSON.stringify(row)).sort();
    }
    return tables;
  }

  // What changed in the database since the last look (then the next look
  // starts from what is there now, so one write is reported once)
  async function changesSince(what) {
    const now = await snapshot();
    const changed = Object.keys(now).filter((table) => JSON.stringify(now[table]) !== JSON.stringify(baseline[table]));
    baseline = now;
    return changed.length ? [`${what} changed ${changed.join(', ')}`] : [];
  }

  // Whether an answer gave away any of B's data
  function leaksOfB(what, body) {
    // A route that doesn't exist says the address asked for, nothing more
    if (body?.error?.code === 'NOT_FOUND' && /^Route /.test(body.error.message || '')) return [];
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    if (text.includes(MARK)) return [`${what} answered with pharmacy B's data: ${text.slice(0, 300)}`];
    const id = bIds.find((value) => text.includes(value));
    return id ? [`${what} answered with one of pharmacy B's ids: ${text.slice(0, 300)}`] : [];
  }

  before(async () => {
    dataDir = makeTempDir('pharmacy-scope-');
    t = await startTestServer({ dataDir, roles: ['admin', 'cashier', 'pharmacist'] });
    const { generateId, now } = await import('../src/utils/helpers.js');
    const { default: bcrypt } = await import('bcryptjs');

    // Pharmacy B: its own organization, branch, admin and plan
    b.organization = generateId();
    await t.db('organizations').insert({ id: b.organization, name: `${MARK} Pharmacy`, created_at: now(), updated_at: now() });
    b.branch = generateId();
    await t.db('branches').insert({ id: b.branch, organization_id: b.organization, name: `${MARK} Main`, is_main: 1, created_at: now() });
    const admin = {
      id: generateId(),
      organization_id: b.organization,
      branch_id: b.branch,
      username: 'bravoadmin',
      password_hash: await bcrypt.hash(TEST_PASSWORD, 4),
      full_name: `${MARK} Admin`,
      role: 'admin',
      created_at: now(),
      updated_at: now(),
    };
    await t.db('users').insert(admin);
    b.admin = admin.id;
    b.token = await t.tokenFor(admin);
    await t.fullPlanFor(b.organization);
    await t.useFullPlan();

    // B's records, made as B's admin
    b.category = (await asB('POST', '/product-categories', { name: `${MARK} Category` })).id;
    const product = await asB('POST', '/products', {
      name: `${MARK} Paracetamol`,
      category_id: b.category,
      unit_of_measure: 'Tablet',
      barcode: 'BRAVO-0001',
      packs: [{ name: 'Strip', size: 10, barcode: 'BRAVO-PACK-1', selling_price: 2.5 }],
    });
    b.product = product.id;
    b.supplier = (await asB('POST', '/suppliers', { name: `${MARK} Supplier` })).id;
    b.customer = (await asB('POST', '/customers', { full_name: `${MARK} Customer`, phone: '0200000001' })).id;
    b.batch = (await asB('POST', '/inventory', {
      product_id: b.product,
      batch_number: 'BRAVO-LOT',
      quantity: 50,
      cost_price: 1,
      selling_price: 2,
      expiry_date: daysFromToday(365),
    })).id;
    b.cashSession = (await asB('POST', '/cash-sessions/open', { opening_balance: 0 })).id;
    b.sale = (await asB('POST', '/sales', {
      payment_method: 'Cash',
      customer_id: b.customer,
      items: [{ product_id: b.product, batch_number: 'BRAVO-LOT', quantity: 2 }],
      total_amount: 4,
      amount_tendered: 4,
    })).id;
    b.saleItem = (await asB('GET', `/sales/${b.sale}`)).items[0].id;
    b.return = (await asB('POST', '/returns', {
      sale_id: b.sale,
      refund_method: 'cash',
      reason: `${MARK} refund`,
      items: [{ sale_item_id: b.saleItem, quantity_returned: 1 }],
    })).id;
    b.heldCart = (await asB('POST', '/held-carts', { label: `${MARK} cart`, items: [{ product_id: b.product, quantity: 1, price: 2 }] })).id;
    b.prescription = (await asB('POST', '/prescriptions', {
      customer_id: b.customer,
      notes: `${MARK} prescription`,
      items: [{ product_id: b.product, quantity: 1 }],
    })).id;
    b.purchaseOrder = (await asB('POST', '/purchase-orders', {
      supplier_id: b.supplier,
      notes: `${MARK} order`,
      items: [{ product_id: b.product, expected_quantity: 1, unit_cost: 1 }],
    })).id;
    b.goodsReceipt = (await asB('POST', '/goods-receipts', {
      supplier_id: b.supplier,
      notes: `${MARK} receipt`,
      items: [{ product_id: b.product, batch_number: 'BRAVO-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }],
    })).id;
    b.purchaseOrderLine = (await t.db('purchase_order_items').where('po_id', b.purchaseOrder).first('id')).id;
    b.goodsReceiptLine = (await t.db('goods_receipt_items').where('grn_id', b.goodsReceipt).first('id')).id;
    b.invoice = (await asB('POST', '/supplier-invoices', {
      supplier_id: b.supplier,
      notes: `${MARK} invoice`,
      items: [{ product_id: b.product, quantity: 1, unit_cost: 5 }],
    })).id;
    await asB('POST', `/supplier-invoices/${b.invoice}/post`, {});
    b.payment = (await asB('POST', '/supplier-payments', { invoice_id: b.invoice, amount: 1, payment_method: 'cash', notes: `${MARK} payment` })).id;
    b.supplierReturn = (await asB('POST', '/supplier-returns', {
      supplier_id: b.supplier,
      reason: `${MARK} return`,
      items: [{ inventory_id: b.batch, quantity: 1 }],
    })).id;
    b.expense = (await asB('POST', '/expenses', { category: 'utilities', description: `${MARK} bill`, amount: 10, payment_method: 'cash' })).id;
    b.stockTake = (await asB('POST', '/stock-takes', { notes: `${MARK} count` })).id;
    b.stockTakeLine = (await asB('GET', `/stock-takes/${b.stockTake}/lines`))[0].id;
    b.recall = (await asB('POST', '/recalls', { product_id: b.product, batch_number: 'BRAVO-GRN', reason: `${MARK} recall` })).id;
    b.attachment = (await asB('POST', '/attachments', { entity_type: 'product', entity_id: b.product, data: png() })).id;
    b.cashier = (await asB('POST', '/users', {
      username: 'bravocashier',
      password: 'Bravo-cashier-pass-1',
      full_name: `${MARK} Cashier`,
      role: 'cashier',
      branch_id: b.branch,
    })).id;
    b.feedback = (await asB('POST', '/feedback', { email: 'bravo@example.test', subject: `${MARK} subject`, message: `${MARK} message` })).id;
    await asB('POST', '/system-settings', { setting_key: 'bravo_only', setting_value: `${MARK} setting` });
    b.notification = generateId();
    await t.db('notifications').insert({
      id: b.notification,
      organization_id: b.organization,
      user_id: b.admin,
      type: 'stock',
      title: `${MARK} notice`,
      message: `${MARK} notice`,
      created_at: now(),
    });
    b.device = generateId();
    await t.db('paired_devices').insert({
      id: b.device,
      organization_id: b.organization,
      name: `${MARK} till`,
      token_hash: crypto.randomBytes(32).toString('hex'),
      certificate_fingerprint: 'AA',
      paired_at: now(),
    });

    // A's own records, for writes that name one of B's beside one of A's
    const aProduct = await t.createProduct({ name: 'Alpha Ibuprofen' });
    a.product = aProduct.id;
    a.batch = (await t.createBatch(aProduct, { batch_number: 'ALPHA-LOT', quantity: 20, selling_price: 2 })).id;
    a.supplier = (await t.createSupplier({ name: 'Alpha Supplier' })).id;
    a.purchaseOrder = (await t.request('POST', '/purchase-orders', {
      body: { supplier_id: a.supplier, items: [{ product_id: a.product, expected_quantity: 1, unit_cost: 1 }] },
    })).body.data.id;
    a.prescription = (await t.request('POST', '/prescriptions', { body: { items: [{ product_id: a.product, quantity: 1 }] } })).body.data.id;
    a.goodsReceipt = (await t.request('POST', '/goods-receipts', {
      body: { supplier_id: a.supplier, items: [{ product_id: a.product, batch_number: 'ALPHA-GRN-1', received_quantity: 1, unit_cost: 1, selling_price: 2 }] },
    })).body.data.id;
    assert.ok(a.prescription && a.goodsReceipt, "pharmacy A's own records were made");

    // Every id of B's records, and the routes to try
    bIds = Object.entries(b).filter(([key]) => key !== 'token').map(([, value]) => value);
    for (const [mount, file] of Object.entries(ROUTERS)) {
      const router = (await import(`../src/routes/${file}.js`)).default;
      for (const layer of router.stack) {
        if (!layer.route) continue;
        for (const method of Object.keys(layer.route.methods)) {
          routes.push({ mount, method: method.toUpperCase(), path: layer.route.path });
        }
      }
    }
    baseline = await snapshot();
  });

  after(async () => {
    await t?.close();
    if (dataDir) removeDir(dataDir);
  });

  // B's record a route's parameter names
  function recordFor(route, name) {
    if (name === 'productId') return b.product;
    if (name === 'lineId') return b.stockTakeLine;
    if (name === 'key') return 'bravo_only';
    if (name === 'id') return b[RECORD_OF_ROUTER[route.mount]];
    return undefined;
  }

  // One body for every write: enough for each route to get as far as
  // finding the record
  const writeBody = () => ({
    name: 'Taken over',
    full_name: 'Taken over',
    label: 'Taken over',
    notes: 'Taken over',
    description: 'Taken over',
    reason: 'Taken over',
    status: 'resolved',
    read: true,
    closing_balance: 0,
    counted_quantity: 0,
    quantity: 1,
    amount: 1,
    direction: 'in',
    selling_price: 9,
    permissions: ['pos.access'],
    invoice_id: b.invoice,
    setting_value: 'Taken over',
  });

  it("refuses every route that takes a record's id when the record is pharmacy B's", async () => {
    const withId = routes.filter((route) => route.path.includes(':'));
    assert.ok(withId.length > 90, `the routers were read (${withId.length} routes with an id)`);
    const problems = [];
    for (const route of withId) {
      const names = [...route.path.matchAll(/:(\w+)/g)].map((match) => match[1]);
      const values = names.map((name) => recordFor(route, name));
      assert.ok(values.every(Boolean), `say which of B's records ${route.method} /${route.mount}${route.path} takes`);
      let path = `/${route.mount}${route.path}`;
      names.forEach((name, i) => {
        path = path.replace(`:${name}`, values[i]);
      });
      const what = `${route.method} /${route.mount}${route.path}`;
      const answer = await t.request(route.method, path, route.method === 'GET' ? {} : { body: writeBody() });
      // Refused, not found, or (a read of a list or a setting) nothing at all
      const nothing = route.method === 'GET' && answer.status === 200 && (answer.body.data === null || (Array.isArray(answer.body.data) && answer.body.data.length === 0));
      if (![403, 404].includes(answer.status) && !nothing) problems.push(`${what}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
      problems.push(...leaksOfB(what, answer.body), ...(await changesSince(what)));
    }
    assert.deepEqual(problems, [], 'each refused (403) or found nothing (404 or no data), said nothing of B and changed nothing');
  });

  it("lists none of pharmacy B's records, also when B's branch is asked for", async () => {
    const lists = routes.filter((route) => route.method === 'GET' && !route.path.includes(':'));
    const problems = [];
    for (const route of lists) {
      for (const query of ['', `?branch_id=${b.branch}`]) {
        const what = `GET /${route.mount}${route.path}${query}`;
        const answer = await t.raw('GET', `/${route.mount}${route.path}${query}`);
        const type = answer.headers.get('content-type') || '';
        const body = type.includes('json') ? await answer.json() : await answer.text();
        problems.push(...leaksOfB(what, body));
      }
    }
    problems.push(...(await changesSince('reading the lists')));
    assert.deepEqual(problems, []);
  });

  it("finds none of pharmacy B's records by id, barcode or filter", async () => {
    const reads = [
      `/sales/pos-products?ids=${b.product}`,
      '/sales/pos-products?barcode=BRAVO-0001',
      '/sales/pos-products?barcode=BRAVO-PACK-1',
      '/products?barcode=BRAVO-0001',
      '/products?barcode=BRAVO-PACK-1',
      `/attachments?entity_type=product&entity_id=${b.product}`,
      `/attachments?entity_type=prescription&entity_id=${b.prescription}`,
      `/inventory?product_id=${b.product}`,
      `/inventory/movements?inventory_id=${b.batch}`,
      `/inventory/movements?product_id=${b.product}`,
      `/purchase-orders?supplier_id=${b.supplier}`,
      `/goods-receipts?supplier_id=${b.supplier}`,
      `/goods-receipts?purchase_order_id=${b.purchaseOrder}`,
      `/supplier-invoices?supplier_id=${b.supplier}`,
      `/supplier-payments?supplier_id=${b.supplier}`,
      `/supplier-payments?invoice_id=${b.invoice}`,
      `/supplier-returns?supplier_id=${b.supplier}`,
      `/sales?customer_id=${b.customer}`,
      `/prescriptions?customer_id=${b.customer}`,
      `/products?category_id=${b.category}`,
      `/recalls?product_id=${b.product}`,
      `/returns?sale_id=${b.sale}`,
      `/cash-sessions?user_id=${b.admin}`,
      `/audit-logs?user_id=${b.admin}`,
      `/stock-takes?branch_id=${b.branch}`,
    ];
    const problems = [];
    for (const path of reads) {
      const answer = await t.request('GET', path);
      problems.push(...leaksOfB(`GET ${path}`, answer.body));
    }
    problems.push(...(await changesSince('the reads')));
    assert.deepEqual(problems, []);
  });

  it("refuses writes that name one of pharmacy B's records, and saves nothing", async () => {
    const sale = { payment_method: 'Cash', items: [{ product_id: a.product, batch_number: 'ALPHA-LOT', quantity: 1 }], total_amount: 2, amount_tendered: 2 };
    const refund = { sale_id: b.sale, refund_method: 'cash', reason: 'x', items: [{ sale_item_id: b.saleItem, quantity_returned: 1 }] };
    const writes = [
      ["a sale of B's batch", 'POST', '/sales', { ...sale, items: [{ product_id: b.product, batch_number: 'BRAVO-LOT', quantity: 1 }] }],
      ["a sale to B's customer", 'POST', '/sales', { ...sale, customer_id: b.customer }],
      ["a sale dispensing B's prescription", 'POST', '/sales', { ...sale, prescription_id: b.prescription }],
      ["a refund of B's sale", 'POST', '/returns', refund],
      ["a refund preview of B's sale", 'POST', '/returns/preview', refund],
      ["stock added to B's product", 'POST', '/inventory', { product_id: b.product, batch_number: 'ALPHA-NEW', quantity: 5, cost_price: 1, selling_price: 2, expiry_date: daysFromToday(300) }],
      ["an adjustment of B's batch", 'POST', '/inventory/adjust', { product_id: b.product, batch_number: 'BRAVO-LOT', adjustment_quantity: -1, reason: 'x' }],
      ["a purchase order to B's supplier", 'POST', '/purchase-orders', { supplier_id: b.supplier, items: [{ product_id: a.product, expected_quantity: 1, unit_cost: 1 }] }],
      ["a purchase order for B's product", 'POST', '/purchase-orders', { supplier_id: a.supplier, items: [{ product_id: b.product, expected_quantity: 1, unit_cost: 1 }] }],
      ["a purchase order changed to B's product", 'PUT', `/purchase-orders/${a.purchaseOrder}`, { items: [{ product_id: b.product, expected_quantity: 1, unit_cost: 1 }] }],
      ["a goods receipt from B's supplier", 'POST', '/goods-receipts', { supplier_id: b.supplier, items: [{ product_id: a.product, batch_number: 'ALPHA-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }] }],
      ["a goods receipt of B's product", 'POST', '/goods-receipts', { supplier_id: a.supplier, items: [{ product_id: b.product, batch_number: 'ALPHA-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }] }],
      ["a goods receipt against B's purchase order", 'POST', '/goods-receipts', { supplier_id: a.supplier, po_id: b.purchaseOrder, items: [{ product_id: a.product, batch_number: 'ALPHA-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }] }],
      ["a goods receipt of B's order line", 'POST', '/goods-receipts', { supplier_id: a.supplier, po_id: a.purchaseOrder, items: [{ product_id: a.product, po_item_id: b.purchaseOrderLine, batch_number: 'ALPHA-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }] }],
      ["a goods receipt of an order line without its order", 'POST', '/goods-receipts', { supplier_id: a.supplier, items: [{ product_id: a.product, po_item_id: b.purchaseOrderLine, batch_number: 'ALPHA-GRN', received_quantity: 1, unit_cost: 1, selling_price: 2 }] }],
      ["a supplier invoice to B's supplier", 'POST', '/supplier-invoices', { supplier_id: b.supplier, items: [{ product_id: a.product, quantity: 1, unit_cost: 5 }] }],
      ["a supplier invoice for B's product", 'POST', '/supplier-invoices', { supplier_id: a.supplier, items: [{ product_id: b.product, quantity: 1, unit_cost: 5 }] }],
      ["a supplier invoice for B's goods receipt", 'POST', '/supplier-invoices', { supplier_id: a.supplier, grn_id: b.goodsReceipt, items: [{ product_id: a.product, quantity: 1, unit_cost: 5 }] }],
      ["a supplier invoice of B's receipt line", 'POST', '/supplier-invoices', { supplier_id: a.supplier, grn_id: a.goodsReceipt, items: [{ product_id: a.product, grn_item_id: b.goodsReceiptLine, quantity: 1, unit_cost: 5 }] }],
      ["a payment of B's invoice", 'POST', '/supplier-payments', { invoice_id: b.invoice, amount: 1, payment_method: 'cash' }],
      ["a return of B's batch", 'POST', '/supplier-returns', { supplier_id: a.supplier, reason: 'x', items: [{ inventory_id: b.batch, quantity: 1 }] }],
      ["a return to B's supplier", 'POST', '/supplier-returns', { supplier_id: b.supplier, reason: 'x', items: [{ inventory_id: a.batch, quantity: 1 }] }],
      ["a prescription for B's customer", 'POST', '/prescriptions', { customer_id: b.customer, items: [{ product_id: a.product, quantity: 1 }] }],
      ["a prescription of B's product", 'POST', '/prescriptions', { items: [{ product_id: b.product, quantity: 1 }] }],
      ["a prescription moved to B's customer", 'PUT', `/prescriptions/${a.prescription}`, { customer_id: b.customer }],
      ["a prescription changed to B's product", 'PUT', `/prescriptions/${a.prescription}`, { items: [{ product_id: b.product, quantity: 1 }] }],
      ["a recall of B's product", 'POST', '/recalls', { product_id: b.product, batch_number: 'BRAVO-LOT', reason: 'x' }],
      ["a photo of B's product", 'POST', '/attachments', { entity_type: 'product', entity_id: b.product, data: png() }],
      ["a scan of B's prescription", 'POST', '/attachments', { entity_type: 'prescription', entity_id: b.prescription, data: png() }],
      ["a product in B's category", 'POST', '/products', { name: 'Alpha Amoxicillin', category_id: b.category }],
      ["a product moved to B's category", 'PUT', `/products/${a.product}`, { category_id: b.category }],
      ["a user in B's branch", 'POST', '/users', { username: 'alphacashier', password: 'Alpha-cashier-pass-1', full_name: 'Alpha Cashier', role: 'cashier', branch_id: b.branch }],
      ["a stock take of B's category", 'POST', '/stock-takes', { category_id: b.category }],
      ["an approval by B's admin", 'POST', '/approvals', { action: 'discount', username: 'bravoadmin', password: TEST_PASSWORD, amount: 1 }],
    ];
    const problems = [];
    for (const [what, method, path, body] of writes) {
      const answer = await t.request(method, path, { body });
      if (answer.status < 400 || answer.status >= 500) problems.push(`${what}: ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
      problems.push(...leaksOfB(what, answer.body), ...(await changesSince(what)));
    }
    assert.deepEqual(problems, [], 'each was refused, said nothing of B and saved nothing');
  });
});
