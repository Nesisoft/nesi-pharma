/**
 * Test harness for the API routes: a SQLite database migrated with the real
 * migrations, the real routers on an Express app listening on a free
 * loopback port, and helpers to seed an organization, stock and suppliers.
 *
 * The database is in memory unless the test passes dbFile (a path in a
 * temporary folder), which the backup and restore tests need. With
 * DB_CLIENT=postgres (npm run test:postgres) it is a PostgreSQL database of
 * this test file's own instead (test/postgresTestDatabase.js).
 *
 * Every test file runs in its own process (node --test), so each gets a fresh
 * database.
 */
import express from 'express';
import { testsRunOnPostgres, usePostgresTestDatabase, dropPostgresTestDatabase } from './postgresTestDatabase.js';
import { isSqlite } from '../src/db/dialect.js';

export { sqliteOnly } from './postgresTestDatabase.js';

// Must be set before src/config/database.js (and the logger) are loaded,
// which is why everything below is imported dynamically. In a test run the
// database is never DB_PATH or DATABASE_URL (src/config/databaseConfig.js)
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
// The shop network's listener (services/networkSharing.js) on this PC only:
// listening on every network would ask Windows' firewall
process.env.NETWORK_HOST = '127.0.0.1';

// DB_CLIENT=postgres: this test file's own PostgreSQL database, made before
// any backend module can open one (synchronously: test/postgresTestDatabase.js)
if (testsRunOnPostgres()) usePostgresTestDatabase();

// Known password for every seeded user (bcrypt cost 4 keeps tests fast)
export const TEST_PASSWORD = 'Test-password-1';

/**
 * The database refusing money that isn't a whole number of pesewas: SQLite's
 * guard triggers (MONEY_NOT_PESEWAS, migration 029), PostgreSQL's bigint
 * columns.
 */
export const NOT_WHOLE_PESEWAS = testsRunOnPostgres()
  ? /invalid input syntax for type bigint/
  : /MONEY_NOT_PESEWAS/;

/**
 * Options:
 * - dbFile: SQLite file to use instead of an in-memory database
 * - dataDir: folder for backups and backup settings (DATA_DIR)
 * - seed: create the test organization, branch and users (default true)
 * - setupFlow: also mount the setup routes and the setup guard, in the same
 *   order as src/index.js
 * - migrate: run the migrations (default true), then make sync's triggers as
 *   each start does (sync/changeCapture.js)
 * - capture: sync's change recording on (default true, as on a PC that joined
 *   the cloud), so every test's writes go through its triggers too; false: as
 *   on a PC that hasn't joined
 * - roles: the users to seed, one per role (default admin, cashier, pharmacist)
 * - plan: 'full' (default) stores a signed licence for a plan with every
 *   feature and no limits (useFullPlan), since the server refuses features
 *   outside the plan (middleware/features.js); 'free' leaves the seeded
 *   pharmacy unlicensed, on the free plan (1 user, 1 branch, 50 products,
 *   almost no features), for licence, plan and backup tests
 */
export async function startTestServer({
  dbFile,
  dataDir,
  seed = true,
  setupFlow = false,
  migrate = true,
  capture = true,
  roles = ['admin', 'cashier', 'pharmacist'],
  plan = 'full',
  // 'off': Settings' cash-up and approval controls (services/controlSettings.js)
  // switched off, so tests of other things see every figure and need no
  // supervisor; 'default': the defaults a new pharmacy gets
  controls = 'off',
} = {}) {
  if (dbFile) process.env.TEST_DB_PATH = dbFile;
  if (dataDir) process.env.DATA_DIR = dataDir;
  // A test of an SQLite file runs on SQLite only ({ skip: sqliteOnly(...) })
  if (dbFile && testsRunOnPostgres()) {
    throw new Error('This test needs an SQLite file: give it { skip: sqliteOnly(why) }');
  }

  const { default: db } = await import('../src/config/database.js');
  const { generateToken } = await import('../src/middleware/auth.js');
  const { clearPermissionCache } = await import('../src/middleware/permissions.js');
  const { maintenanceGate } = await import('../src/middleware/maintenance.js');
  const { generateId, now } = await import('../src/utils/helpers.js');
  const { toDb, fromDb, toApi, MONEY_COLUMNS } = await import('../src/utils/moneyDb.js');
  const { toPesewas } = await import('../src/constants/money.js');
  const { default: bcrypt } = await import('bcryptjs');
  // Signed licences (1.4.0): this process's test key is the licence server's
  const { trustLicencePublicKeysForTests } = await import('../src/services/licenceToken.js');
  const { getDeviceId, resetDeviceIdCache } = await import('../src/services/deviceId.js');
  const signing = await import('./licenceSigning.js');
  trustLicencePublicKeysForTests({ [signing.TEST_KID]: signing.TEST_PUBLIC_KEY });
  resetDeviceIdCache();
  const deviceId = getDeviceId();
  // A licence token for this PC (options: see licenceSigning.licenceToken)
  const licenceToken = (options = {}) => signing.licenceToken({ deviceId, ...options });
  // The body POST /licenses/store takes after an activation
  const storeBody = ({ licenseKey, ...options }) => ({ license_key: licenseKey, licence_token: licenceToken({ licenseKey, ...options }) });

  // Money in tests is written in cedis: stored(12.5) is what the database
  // holds for 12.50 (whole pesewas), cedis(row.total_amount) reads it back
  const stored = (amount) => (amount === null || amount === undefined ? amount : toDb(toPesewas(amount)));
  const cedis = (value) => toApi(fromDb(value));
  // A row written in cedis, with its money columns as stored; and back
  const convertRow = (table, row, convert) => {
    if (!row) return row;
    const result = { ...row };
    for (const column of MONEY_COLUMNS[table] || []) {
      if (column in result) result[column] = convert(result[column]);
    }
    return result;
  };
  const storedMoney = (table, row) => convertRow(table, row, stored);
  const cedisRow = (table, row) => convertRow(table, row, cedis);

  if (migrate) {
    await db.migrate.latest();
    const { ensureChangeCapture } = await import('../src/sync/changeCapture.js');
    await ensureChangeCapture(db, { capture });
  }

  const routers = {
    auth: '../src/routes/auth.js',
    sales: '../src/routes/sales.js',
    returns: '../src/routes/returns.js',
    'goods-receipts': '../src/routes/goodsReceipts.js',
    'supplier-invoices': '../src/routes/supplierInvoices.js',
    'supplier-payments': '../src/routes/supplierPayments.js',
    'purchase-orders': '../src/routes/purchaseOrders.js',
    prescriptions: '../src/routes/prescriptions.js',
    'cash-sessions': '../src/routes/cashSessions.js',
    inventory: '../src/routes/inventory.js',
    'stock-takes': '../src/routes/stockTakes.js',
    approvals: '../src/routes/approvals.js',
    'supplier-returns': '../src/routes/supplierReturns.js',
    expenses: '../src/routes/expenses.js',
    recalls: '../src/routes/recalls.js',
    products: '../src/routes/products.js',
    licenses: '../src/routes/licenses.js',
    backups: '../src/routes/backups.js',
    attachments: '../src/routes/attachments.js',
    'system-settings': '../src/routes/systemSettings.js',
    organizations: '../src/routes/organizations.js',
    settings: '../src/routes/settings.js',
    reports: '../src/routes/reports.js',
    alerts: '../src/routes/alerts.js',
    notifications: '../src/routes/notifications.js',
    customers: '../src/routes/customers.js',
    suppliers: '../src/routes/suppliers.js',
    users: '../src/routes/users.js',
    'audit-logs': '../src/routes/auditLogs.js',
    'product-categories': '../src/routes/productCategories.js',
    'held-carts': '../src/routes/heldCarts.js',
    branches: '../src/routes/branches.js',
    feedback: '../src/routes/feedback.js',
    network: '../src/routes/network.js',
    cloud: '../src/routes/cloud.js',
  };

  const { networkGate } = await import('../src/middleware/network.js');
  const { setNetworkHandler, stopNetworkListener } = await import('../src/services/networkSharing.js');

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  // As in src/index.js: the shop network's listener serves this app too
  app.use(networkGate(db));
  app.use(maintenanceGate);
  setNetworkHandler(app);
  if (setupFlow) {
    const { setupGuard } = await import('../src/middleware/setupGuard.js');
    app.use('/api/v1/setup', (await import('../src/routes/setup.js')).default);
    app.use(setupGuard);
  }
  for (const [path, file] of Object.entries(routers)) {
    app.use(`/api/v1/${path}`, (await import(file)).default);
  }
  // Same response shapes as the error and 404 handlers in src/index.js
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({
      success: false,
      error: { code: err.code || 'INTERNAL_ERROR', message: err.message },
    });
  });
  app.use((req, res) => {
    res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` } });
  });

  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const users = {};
  const tokens = {};

  // A signed-in session for a user row (also for users that arrive in a
  // restored database)
  async function tokenFor(user) {
    const token = generateToken(user.id);
    await db('sessions').insert({
      id: generateId(),
      user_id: user.id,
      token,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      created_at: now(),
    });
    return token;
  }

  let organization = null;
  let branch = null;
  if (seed) {
    // One organization with one branch and a user per role used by the tests
    organization = { id: generateId(), name: 'Test Pharmacy', created_at: now(), updated_at: now() };
    await db('organizations').insert(organization);
    branch = {
      id: generateId(),
      organization_id: organization.id,
      name: 'Main',
      is_main: 1,
      created_at: now(),
    };
    await db('branches').insert(branch);

    const passwordHash = await bcrypt.hash(TEST_PASSWORD, 4);
    for (const role of roles) {
      const user = {
        id: generateId(),
        organization_id: organization.id,
        branch_id: branch.id,
        username: role,
        password_hash: passwordHash,
        full_name: `Test ${role}`,
        role,
        created_at: now(),
        updated_at: now(),
      };
      await db('users').insert(user);
      users[role] = user;
      tokens[role] = await tokenFor(user);
    }
  }

  // The fetch Response, for answers that aren't JSON or need headers
  async function raw(method, path, { body, as = 'admin', token } = {}) {
    const headers = { 'content-type': 'application/json' };
    const bearer = token || tokens[as];
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    return fetch(baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function request(method, path, options = {}) {
    const response = await raw(method, path, options);
    return { status: response.status, body: await response.json() };
  }

  // A pharmacy on a paid plan with everything and no limits: a signed
  // licence stored as activation stores it (the seeded pharmacy is on the
  // free plan, which allows 1 user, 1 branch and 50 products)
  async function useFullPlan() {
    const answer = await request('POST', '/licenses/store', {
      body: storeBody({ licenseKey: 'TEST-FULL-PLAN-0000-0001', features: signing.FULL_PLAN }),
    });
    if (answer.status !== 201) throw new Error(`Could not store the test licence: ${JSON.stringify(answer.body)}`);
  }

  // Another organization of the database (made by a test, or in a restored
  // database) on a plan with every feature: a licence signed for this PC
  async function fullPlanFor(organizationId) {
    const stamp = now();
    const licenseKey = `TEST-FULL-${String(organizationId).slice(0, 8).toUpperCase()}`;
    await db('licenses').where('organization_id', organizationId).delete();
    await db('licenses').insert({
      id: generateId(),
      organization_id: organizationId,
      license_key: licenseKey,
      tier: 'standard',
      plan_code: 'standard',
      status: 'active',
      activation_id: `activation-${generateId()}`,
      valid_from: stamp,
      activated_at: stamp,
      features: JSON.stringify(signing.FULL_PLAN),
      limits: JSON.stringify({ users: -1, branches: -1, products: -1 }),
      licence_token: licenceToken({ licenseKey }),
      created_at: stamp,
      updated_at: stamp,
    });
  }

  async function createProduct(fields = {}) {
    const product = {
      id: generateId(),
      organization_id: organization.id,
      name: fields.name || `Product ${Math.random().toString(36).slice(2, 8)}`,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    };
    await db('products').insert(product);
    return product;
  }

  async function createBatch(product, fields = {}) {
    const batch = {
      id: generateId(),
      branch_id: branch.id,
      product_id: product.id,
      batch_number: fields.batch_number || `B-${Math.random().toString(36).slice(2, 8)}`,
      expiry_date: fields.expiry_date === undefined ? '2099-12-31' : fields.expiry_date,
      quantity_in_stock: fields.quantity ?? 10,
      // In cedis, stored as money
      cost_price: stored(fields.cost_price ?? 5),
      selling_price: stored(fields.selling_price ?? 10),
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    };
    await db('inventory').insert(batch);
    return batch;
  }

  async function createSupplier(fields = {}) {
    const supplier = {
      id: generateId(),
      organization_id: organization.id,
      name: fields.name || 'Test Supplier',
      created_at: now(),
      updated_at: now(),
    };
    await db('suppliers').insert(supplier);
    await db('supplier_accounts').insert({
      id: generateId(),
      organization_id: organization.id,
      supplier_id: supplier.id,
      created_at: now(),
      updated_at: now(),
    });
    return supplier;
  }

  // A customer of the pharmacy (store credit goes to one)
  async function createCustomer(fields = {}) {
    const customer = {
      id: generateId(),
      organization_id: organization.id,
      full_name: fields.full_name || `Customer ${Math.random().toString(36).slice(2, 8)}`,
      phone: fields.phone || null,
      loyalty_points: 0,
      total_purchases: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    };
    await db('customers').insert(customer);
    return customer;
  }

  // The customer_id a store credit refund of a sale made without a customer
  // needs (services/storeCredit.js); nothing for other refund methods
  async function storeCreditCustomer(refundMethod) {
    if (String(refundMethod ?? '').trim().toLowerCase() !== 'store_credit') return {};
    return { customer_id: (await createCustomer()).id };
  }

  async function setPermission(role, permission, granted) {
    await db('user_permissions').where({ user_id: users[role].id, permission }).delete();
    await db('user_permissions').insert({ id: generateId(), user_id: users[role].id, permission, granted });
    clearPermissionCache(users[role].id);
  }

  async function stockOf(batch) {
    const row = await db('inventory').where('id', batch.id).first();
    return parseFloat(row.quantity_in_stock);
  }

  async function count(table, where = {}) {
    const row = await db(table).where(where).count('* as count').first();
    return Number(row.count);
  }

  // A Settings > System value (system_settings) of the test organization
  async function setSetting(key, value, organizationId = organization.id) {
    await db('system_settings').where({ organization_id: organizationId, setting_key: key }).delete();
    await db('system_settings').insert({
      id: generateId(),
      organization_id: organizationId,
      setting_key: key,
      setting_value: value,
      setting_type: 'string',
      created_at: now(),
      updated_at: now(),
    });
  }

  /**
   * A BEFORE INSERT trigger on `table` for a test, on either database:
   * `body` is its statements (NEW is the row), or `sqlite` and `postgres`
   * (PL/pgSQL) when they differ; `when` an optional condition on NEW.
   * Returns the function that removes it.
   */
  async function addInsertTrigger(name, table, { when, body, sqlite = body, postgres = body }) {
    const condition = when ? `WHEN (${when})` : '';
    if (isSqlite(db)) {
      await db.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} ${condition} BEGIN ${sqlite} END`);
      return async () => {
        await db.raw(`DROP TRIGGER ${name}`);
      };
    }
    await db.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${postgres} RETURN NEW; END $$`);
    await db.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW ${condition} EXECUTE FUNCTION ${name}()`);
    return async () => {
      await db.raw(`DROP TRIGGER ${name} ON ${table}`);
      await db.raw(`DROP FUNCTION ${name}()`);
    };
  }

  // Every insert into `table` fails with `message` (a failure late in a
  // transaction) until the returned function is called
  function failInserts(table, message) {
    return addInsertTrigger(`test_fail_${table}`, table, {
      sqlite: `SELECT RAISE(ABORT, '${message}');`,
      postgres: `RAISE EXCEPTION '${message}';`,
    });
  }

  async function close() {
    await stopNetworkListener();
    await new Promise((resolve) => server.close(resolve));
    await db.destroy();
    await dropPostgresTestDatabase();
  }

  if (seed && plan === 'full') {
    if (!users.admin) throw new Error("plan: 'full' needs the admin role among the roles (or pass plan: 'free')");
    await useFullPlan();
  } else if (plan !== 'full' && plan !== 'free') {
    throw new Error(`Unknown test plan: ${plan}`);
  }
  if (seed && controls === 'off') {
    await setSetting('blind_cash_count', 'false');
    await setSetting('cash_variance_tolerance', '1000000');
    await setSetting('discount_approval_percent', '');
    await setSetting('refund_approval_amount', '');
  } else if (controls !== 'off' && controls !== 'default') {
    throw new Error(`Unknown test controls: ${controls}`);
  }

  return {
    db,
    deviceId,
    licenceToken,
    storeBody,
    useFullPlan,
    fullPlanFor,
    stored,
    cedis,
    storedMoney,
    cedisRow,
    baseUrl,
    organization,
    branch,
    users,
    tokens,
    tokenFor,
    raw,
    request,
    createProduct,
    createBatch,
    createSupplier,
    createCustomer,
    storeCreditCustomer,
    setPermission,
    setSetting,
    stockOf,
    count,
    addInsertTrigger,
    failInserts,
    close,
  };
}

// A date relative to today, as YYYY-MM-DD
export function daysFromToday(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}
