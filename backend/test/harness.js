/**
 * Test harness for the API routes: an in-memory SQLite database migrated with
 * the real migrations, the real routers on an Express app listening on a free
 * loopback port, and helpers to seed an organization, stock and suppliers.
 *
 * Every test file runs in its own process (node --test), so each gets a fresh
 * database.
 */
import express from 'express';

// Must be set before src/config/database.js (and the logger) are loaded,
// which is why everything below is imported dynamically
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

export async function startTestServer() {
  const { default: db } = await import('../src/config/database.js');
  const { generateToken } = await import('../src/middleware/auth.js');
  const { clearPermissionCache } = await import('../src/middleware/permissions.js');
  const { generateId, now } = await import('../src/utils/helpers.js');

  await db.migrate.latest();

  const routers = {
    sales: '../src/routes/sales.js',
    returns: '../src/routes/returns.js',
    'goods-receipts': '../src/routes/goodsReceipts.js',
    'supplier-invoices': '../src/routes/supplierInvoices.js',
    'supplier-payments': '../src/routes/supplierPayments.js',
    inventory: '../src/routes/inventory.js',
  };

  const app = express();
  app.use(express.json());
  for (const [path, file] of Object.entries(routers)) {
    app.use(`/api/v1/${path}`, (await import(file)).default);
  }
  // Same response shape as the error handler in src/index.js
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({
      success: false,
      error: { code: err.code || 'INTERNAL_ERROR', message: err.message },
    });
  });

  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  // One organization with one branch and a user per role used by the tests
  const organization = { id: generateId(), name: 'Test Pharmacy', created_at: now(), updated_at: now() };
  await db('organizations').insert(organization);
  const branch = {
    id: generateId(),
    organization_id: organization.id,
    name: 'Main',
    is_main: 1,
    created_at: now(),
  };
  await db('branches').insert(branch);

  const users = {};
  const tokens = {};
  for (const role of ['admin', 'cashier', 'pharmacist']) {
    const user = {
      id: generateId(),
      organization_id: organization.id,
      branch_id: branch.id,
      username: role,
      password_hash: 'not-used',
      full_name: `Test ${role}`,
      role,
      created_at: now(),
      updated_at: now(),
    };
    await db('users').insert(user);
    const token = generateToken(user.id);
    await db('sessions').insert({
      id: generateId(),
      user_id: user.id,
      token,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      created_at: now(),
    });
    users[role] = user;
    tokens[role] = token;
  }

  async function request(method, path, { body, as = 'admin' } = {}) {
    const response = await fetch(baseUrl + path, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens[as]}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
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
      cost_price: fields.cost_price ?? 5,
      selling_price: fields.selling_price ?? 10,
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

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    await db.destroy();
  }

  return {
    db,
    organization,
    branch,
    users,
    request,
    createProduct,
    createBatch,
    createSupplier,
    setPermission,
    stockOf,
    count,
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
