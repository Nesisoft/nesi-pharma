import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, daysFromToday } from './harness.js';

// A future expiry in the formats the import accepts
const FUTURE = daysFromToday(400); // YYYY-MM-DD
const [FY, FM, FD] = FUTURE.split('-');

describe('Product import (POST /products/bulk)', () => {
  let t;
  let clearPermissionCache;

  before(async () => {
    t = await startTestServer();
    // Thousands of products: a paid plan without limits (planLimits.test.js
    // checks an import against a limit)
    await t.useFullPlan();
    ({ clearPermissionCache } = await import('../src/middleware/permissions.js'));
  });

  after(async () => {
    await t?.close();
  });

  // Each test starts without products, stock or categories
  beforeEach(async () => {
    for (const table of ['stock_movements', 'inventory', 'product_packs', 'product_barcodes', 'products', 'product_categories', 'audit_logs']) {
      await t.db(table).delete();
    }
    for (const role of ['admin', 'pharmacist', 'cashier']) {
      await t.db('user_permissions').where('user_id', t.users[role].id).delete();
      clearPermissionCache(t.users[role].id);
    }
  });

  const importRows = (products, { dryRun = false, as = 'admin' } = {}) =>
    t.request('POST', '/products/bulk', { body: { products, dryRun, fileName: 'stock.csv' }, as });

  const stockRow = (fields = {}) => ({
    name: 'Paracetamol 500mg',
    generic_name: 'Acetaminophen',
    category: 'Analgesics',
    dosage_form: 'Tablet',
    strength: '500mg',
    barcode: '6001234567890',
    quantity: '100',
    batch_number: 'PCM-001',
    expiry_date: FUTURE,
    cost_price: '3.00',
    selling_price: '5.50',
    ...fields,
  });

  const counts = async () => ({
    products: await t.count('products'),
    inventory: await t.count('inventory'),
    movements: await t.count('stock_movements'),
    categories: await t.count('product_categories'),
  });

  it('checks a file without changing anything (dry run)', async () => {
    const { status, body } = await importRows([stockRow(), stockRow({ name: 'Ibuprofen 400mg', barcode: '6001234567891', batch_number: 'IBU-1' })], { dryRun: true });

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.imported, false);
    assert.deepEqual(body.data.errors, []);
    assert.equal(body.data.summary.productsToCreate, 2);
    assert.equal(body.data.summary.batchesToAdd, 2);
    assert.deepEqual(body.data.summary.categoriesToCreate, ['Analgesics']);
    assert.equal(body.data.summary.unitsToAdd, 200);
    assert.equal(body.data.summary.stockValueAtCost, 600);
    assert.deepEqual(await counts(), { products: 0, inventory: 0, movements: 0, categories: 0 });
  });

  it('imports products, categories and opening stock the till can sell at once', async () => {
    const { status, body } = await importRows([stockRow()]);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.imported, true);
    const product = await t.db('products').first();
    assert.equal(product.name, 'Paracetamol 500mg');
    assert.equal(product.organization_id, t.organization.id);
    assert.equal(product.barcode, '6001234567890');
    const category = await t.db('product_categories').where('id', product.category_id).first();
    assert.equal(category.name, 'Analgesics');
    assert.equal(await t.count('product_barcodes', { product_id: product.id, barcode: '6001234567890', is_primary: 1 }), 1);

    const batch = await t.db('inventory').where('product_id', product.id).first();
    assert.equal(batch.branch_id, t.branch.id);
    assert.equal(batch.batch_number, 'PCM-001');
    assert.equal(batch.expiry_date, FUTURE);
    assert.equal(Number(batch.quantity_in_stock), 100);
    assert.equal(t.cedis(batch.cost_price), 3);
    assert.equal(t.cedis(batch.selling_price), 5.5);

    const [movement] = await t.db('stock_movements').where('product_id', product.id);
    assert.equal(movement.movement_type, 'in');
    assert.equal(movement.reference_type, 'opening_stock');
    assert.equal(Number(movement.new_quantity), 100);
    assert.equal(movement.created_by, t.users.admin.id);

    const audit = await t.db('audit_logs').where({ entity_type: 'product', action: 'import' }).first();
    assert.ok(audit, 'one audit entry for the import');
    assert.match(audit.description, /stock\.csv/);

    // The till sells it straight away, at the imported price
    const pos = await t.request('GET', '/sales/pos-products', { as: 'cashier' });
    assert.equal(pos.status, 200, JSON.stringify(pos.body));
    const onSale = pos.body.data.find((p) => p.id === product.id);
    assert.ok(onSale, 'imported product is on sale');
    assert.equal(Number(onSale.price), 5.5);
  });

  it('treats several rows for one product as one product with several batches', async () => {
    const { status, body } = await importRows([
      stockRow({ batch_number: 'PCM-001', quantity: '40' }),
      stockRow({ batch_number: 'PCM-002', quantity: '60', expiry_date: daysFromToday(700) }),
    ]);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(await t.count('products'), 1);
    assert.equal(await t.count('inventory'), 2);
    assert.equal(body.data.summary.productsToCreate, 1);
    assert.equal(body.data.summary.unitsToAdd, 100);
  });

  it('imports nothing when any row has a problem, and says which rows', async () => {
    const { status, body } = await importRows([
      stockRow(),
      stockRow({ name: '', row: 3 }),
      stockRow({ name: 'Amoxicillin 250mg', barcode: '6001234567892', batch_number: 'AMX-1', expiry_date: '31/02/2030', row: 4 }),
    ]);

    assert.equal(status, 422, JSON.stringify(body));
    assert.equal(body.error.code, 'IMPORT_INVALID');
    assert.match(body.error.message, /2 row\(s\)/);
    const rows = body.error.details.errors.map((e) => e.row);
    assert.deepEqual([...new Set(rows)].sort(), [3, 4]);
    assert.ok(body.error.details.errors.some((e) => e.row === 3 && /name is required/.test(e.message)));
    assert.ok(body.error.details.errors.some((e) => e.row === 4 && /Expiry date/.test(e.message)));
    assert.deepEqual(await counts(), { products: 0, inventory: 0, movements: 0, categories: 0 });
  });

  it('never doubles the stock when the same file is imported twice', async () => {
    const file = [stockRow(), stockRow({ name: 'Ibuprofen 400mg', barcode: '6001234567891', batch_number: 'IBU-1' })];
    assert.equal((await importRows(file)).status, 201);

    const { status, body } = await importRows(file);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.summary.productsToCreate, 0);
    assert.equal(body.data.summary.productsExisting, 2);
    assert.equal(body.data.summary.batchesToAdd, 0);
    assert.equal(body.data.summary.batchesSkipped, 2);
    assert.ok(body.data.warnings.every((w) => /already in stock/.test(w.message)));
    assert.deepEqual(await counts(), { products: 2, inventory: 2, movements: 2, categories: 1 });
    const total = await t.db('inventory').sum('quantity_in_stock as total').first();
    assert.equal(Number(total.total), 200);
  });

  it('adds a new batch to a product that already exists, matched by barcode', async () => {
    const existing = await t.createProduct({ name: 'Paracetamol 500 mg Tabs' });
    await t.db('products').where('id', existing.id).update({ barcode: '6001234567890' });

    const { status, body } = await importRows([stockRow({ batch_number: 'NEW-9' })]);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(await t.count('products'), 1);
    const batch = await t.db('inventory').where('product_id', existing.id).first();
    assert.equal(batch.batch_number, 'NEW-9');
    assert.ok(body.data.warnings.some((w) => /belongs to "Paracetamol 500 mg Tabs"/.test(w.message)));
  });

  it('matches an existing product by name, strength and dosage form when there is no barcode', async () => {
    const existing = await t.createProduct({ name: 'Cough Syrup' });
    await t.db('products').where('id', existing.id).update({ strength: '100ml', dosage_form: 'Syrup' });

    const { status } = await importRows([
      stockRow({ name: 'cough  syrup', strength: '100ML', dosage_form: 'syrup', barcode: '', batch_number: 'CS-1' }),
    ]);

    assert.equal(status, 201);
    assert.equal(await t.count('products'), 1);
    assert.equal(await t.count('inventory', { product_id: existing.id }), 1);
  });

  it('imports a product without stock when the row has no quantity, and says the prices are not kept', async () => {
    const { status, body } = await importRows([stockRow({ quantity: '' })]);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(await t.count('products'), 1);
    assert.equal(await t.count('inventory'), 0);
    assert.ok(body.data.warnings.some((w) => /No quantity/.test(w.message)));
  });

  it('reads the dates, prices and yes/no values people type in spreadsheets', async () => {
    const rows = [
      stockRow({ name: 'A', barcode: '1001', expiry_date: `${FD}/${FM}/${FY}`, selling_price: 'GH₵ 1,250.50', cost_price: '1000', requires_prescription: 'Yes' }),
      stockRow({ name: 'B', barcode: '1002', expiry_date: `12/${Number(FY) + 1}`, selling_price: 'GHS12', requires_prescription: 'no' }),
      stockRow({ name: 'C', barcode: '1003', expiry_date: `${Number(FY) + 1}-02`, quantity: '2.5' }),
    ];

    const { status, body } = await importRows(rows);

    assert.equal(status, 201, JSON.stringify(body));
    const byName = Object.fromEntries(
      (await t.db('products as p').join('inventory as i', 'i.product_id', 'p.id').select('p.name', 'p.requires_prescription', 'i.*')).map((r) => [r.name, r])
    );
    assert.equal(byName.A.expiry_date, FUTURE);
    assert.equal(t.cedis(byName.A.selling_price), 1250.5);
    assert.equal(Number(byName.A.requires_prescription), 1);
    assert.equal(byName.B.expiry_date, `${Number(FY) + 1}-12-31`);
    assert.equal(t.cedis(byName.B.selling_price), 12);
    assert.equal(Number(byName.B.requires_prescription), 0);
    const year = Number(FY) + 1;
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    assert.equal(byName.C.expiry_date, `${year}-02-${leap ? 29 : 28}`);
    assert.equal(Number(byName.C.quantity_in_stock), 2.5);
  });

  it('explains values it cannot read', async () => {
    const { status, body } = await importRows([
      stockRow({ name: 'A', barcode: '6.00123E+12', row: 2 }),
      stockRow({ name: 'B', barcode: '2001', selling_price: '5,50', row: 3 }),
      stockRow({ name: 'C', barcode: '2002', expiry_date: daysFromToday(-1), row: 4 }),
      stockRow({ name: 'D', barcode: '2003', batch_number: '', row: 5 }),
      stockRow({ name: 'E', barcode: '2004', quantity: '-3', row: 6 }),
      stockRow({ name: 'F', barcode: '2005', requires_prescription: 'maybe', row: 7 }),
    ], { dryRun: true });

    assert.equal(status, 200, JSON.stringify(body));
    const message = (row) => body.data.errors.filter((e) => e.row === row).map((e) => e.message).join(' ');
    assert.match(message(2), /changed by Excel/);
    assert.match(message(3), /dot for decimals/);
    assert.match(message(4), /expired/);
    assert.match(message(5), /Batch number is required/);
    assert.match(message(6), /Quantity/);
    assert.match(message(7), /yes or no/);
  });

  it('rejects a batch that appears twice and a barcode used by two different products', async () => {
    const { body } = await importRows([
      stockRow({ row: 2 }),
      stockRow({ quantity: '5', row: 3 }),
      stockRow({ name: 'Something else', batch_number: 'X-1', row: 4 }),
    ], { dryRun: true });

    assert.ok(body.data.errors.some((e) => e.row === 3 && /also in row 2/.test(e.message)), JSON.stringify(body.data.errors));
    assert.ok(body.data.errors.some((e) => e.row === 4 && /already used by "Paracetamol 500mg"/.test(e.message)));
  });

  it('never matches or changes another pharmacy\'s products', async () => {
    const otherOrg = { id: 'other-org', name: 'Other Pharmacy', created_at: '2026-01-01', updated_at: '2026-01-01' };
    await t.db('organizations').insert(otherOrg);
    await t.db('products').insert({
      id: 'other-product', organization_id: otherOrg.id, name: 'Paracetamol 500mg', barcode: '6001234567890',
      is_active: 1, created_at: '2026-01-01', updated_at: '2026-01-01',
    });
    await t.db('product_categories').insert({
      id: 'other-category', organization_id: otherOrg.id, name: 'Analgesics', is_active: 1, created_at: '2026-01-01', updated_at: '2026-01-01',
    });

    const { status, body } = await importRows([stockRow()]);

    assert.equal(status, 201, JSON.stringify(body));
    const mine = await t.db('products').where('organization_id', t.organization.id).first();
    assert.notEqual(mine.id, 'other-product');
    assert.notEqual(mine.category_id, 'other-category');
    assert.equal(await t.count('inventory', { product_id: 'other-product' }), 0);
    await t.db('products').where('id', 'other-product').delete();
    await t.db('product_categories').where('id', 'other-category').delete();
    await t.db('organizations').where('id', otherOrg.id).delete();
  });

  describe('permissions', () => {
    it('refuses users who may not create products', async () => {
      const { status } = await importRows([stockRow()], { as: 'cashier' });
      assert.equal(status, 403);
      assert.equal(await t.count('products'), 0);
    });

    it('lets a user without the add-stock permission import products, but not stock', async () => {
      await t.setPermission('pharmacist', 'inventory.add_stock', 0);
      await t.db('product_categories').insert({
        id: 'cat-1', organization_id: t.organization.id, name: 'Analgesics', is_active: 1, created_at: '2026-01-01', updated_at: '2026-01-01',
      });

      const withStock = await importRows([stockRow()], { as: 'pharmacist' });
      assert.equal(withStock.status, 403);
      assert.match(withStock.body.error.message, /not stock/);

      const productsOnly = await importRows([stockRow({ quantity: '' })], { as: 'pharmacist' });
      assert.equal(productsOnly.status, 201, JSON.stringify(productsOnly.body));
      assert.equal(await t.count('inventory'), 0);
    });

    it('creates missing categories only for users who may manage categories', async () => {
      // Pharmacists can't manage categories by default
      const { status, body } = await importRows([stockRow({ category: 'Brand New Category', row: 2 })], { as: 'pharmacist' });

      assert.equal(status, 422, JSON.stringify(body));
      assert.match(body.error.details.errors[0].message, /can't create categories/);
      assert.equal(await t.count('product_categories'), 0);

      const existing = await importRows([stockRow({ category: '' })], { as: 'pharmacist' });
      assert.equal(existing.status, 201, JSON.stringify(existing.body));
    });
  });

  describe('pack sizes (pack1_name ... pack5_barcode)', () => {
    const withPacks = (fields = {}) =>
      stockRow({
        unit_of_measure: 'Tablet',
        pack1_name: 'Strip',
        pack1_size: '10',
        pack2_name: 'Pack',
        pack2_size: '100',
        pack2_price: '40.00',
        pack2_barcode: '600 1234 000017',
        ...fields,
      });
    const errorsOf = async (rows) => {
      const { status, body } = await importRows(rows, { dryRun: true });
      assert.equal(status, 200, JSON.stringify(body));
      return body.data.errors.map((error) => error.message);
    };

    it('saves a new product\'s packs, priced and scannable like the product form\'s', async () => {
      const check = await importRows([withPacks()], { dryRun: true });
      assert.deepEqual(check.body.data.errors, []);
      assert.equal(check.body.data.summary.packsToCreate, 2);
      assert.equal(check.body.data.summary.packPricesToSet, 1);

      const { status, body } = await importRows([withPacks()]);
      assert.equal(status, 201, JSON.stringify(body));
      const product = await t.db('products').where('name', 'Paracetamol 500mg').first();
      const read = (await t.request('GET', `/products/${product.id}`, { as: 'admin' })).body.data;
      assert.deepEqual(read.packs.map((pack) => [pack.name, pack.size, pack.selling_price, pack.barcode]), [
        ['Strip', 10, null, null],
        ['Pack', 100, 40, '6001234000017'],
      ]);
      // Whole pesewas in the database
      assert.equal((await t.db('product_packs').where('name', 'Pack').first()).selling_price, 4000);
      // The pack's barcode sells or receives one pack
      const scanned = (await t.request('GET', '/products?barcode=6001234000017', { as: 'admin' })).body.data;
      assert.equal(scanned[0].scanned_pack_id, read.packs[1].id);
      // Stock is still counted in tablets
      assert.equal(Number((await t.db('inventory').where('product_id', product.id).first()).quantity_in_stock), 100);
      const audit = await t.db('audit_logs').where('action', 'import').first();
      assert.equal(JSON.parse(audit.new_values).packsCreated, 2);
    });

    it('explains pack mistakes, and imports nothing', async () => {
      for (const [fields, message] of [
        [{ pack1_size: '' }, /Pack 1 needs a size/],
        [{ pack1_name: '' }, /Pack 1 needs a name/],
        [{ pack1_size: '2.5' }, /Pack 1 size "2.5" must be a whole number/],
        [{ pack1_size: '1' }, /from 2/],
        [{ pack1_name: 'tablet' }, /same name as the product's unit/],
        [{ pack1_size: '100' }, /each pack size must be different/],
        [{ pack2_price: '0' }, /Pack 2 price must be above 0/],
        [{ pack2_price: 'forty' }, /Pack 2 price "forty" is not a number/],
        [{ pack2_barcode: '6.00123E+12' }, /Pack 2 barcode 6.00123E\+12 was changed by Excel/],
        [{ pack2_barcode: '6001234567890' }, /barcode 6001234567890 of the Pack is already used by "Paracetamol 500mg" in row 2/],
      ]) {
        const errors = await errorsOf([{ ...withPacks(fields), row: 2 }]);
        assert.ok(errors.some((error) => message.test(error)), `${JSON.stringify(fields)}: ${JSON.stringify(errors)}`);
      }
      assert.equal(await t.count('product_packs'), 0);
    });

    it('refuses a pack barcode another product or pack has, in Products or in the file', async () => {
      await importRows([withPacks()]);
      const other = (fields) => ({ ...withPacks({ name: 'Ibuprofen 400mg', barcode: '6009999999999', batch_number: 'IBU-1', ...fields }), row: 3 });
      // The existing product's own barcode, and its Pack's barcode
      assert.match((await errorsOf([other({ pack2_barcode: '6001234567890' })])).join(' '), /already used by "Paracetamol 500mg" in Products/);
      assert.match((await errorsOf([other({})])).join(' '), /already used by the Pack of "Paracetamol 500mg" in Products/);
      // A new product whose own barcode is an existing pack's
      assert.match((await errorsOf([other({ barcode: '6001234000017', pack2_barcode: '' })])).join(' '), /already used by the Pack of "Paracetamol 500mg"/);
      // Two new products' packs in one file
      const twice = await errorsOf([
        { ...withPacks({ name: 'Aspirin 75mg', barcode: '', batch_number: 'ASP-1', pack2_barcode: 'SAME-1' }), row: 2 },
        { ...withPacks({ name: 'Zinc 20mg', barcode: '', batch_number: 'ZN-1', pack2_barcode: 'SAME-1' }), row: 3 },
      ]);
      assert.match(twice.join(' '), /SAME-1 of the Pack is already used by the Pack of "Aspirin 75mg" in row 2/);
    });

    it('leaves an existing product\'s packs as they are, and says so', async () => {
      await importRows([withPacks()]);
      const { status, body } = await importRows([{ ...withPacks({ batch_number: 'PCM-002', pack1_name: 'Card' }), row: 2 }]);
      assert.equal(status, 201, JSON.stringify(body));
      assert.match(body.data.warnings.map((warning) => warning.message).join(' '), /pack sizes in this row are not saved for "Paracetamol 500mg"/);
      assert.deepEqual((await t.db('product_packs').orderBy('size')).map((pack) => pack.name), ['Strip', 'Pack']);
      assert.equal(await t.count('inventory'), 2);
    });

    it('uses the first row\'s packs when rows of one new product differ', async () => {
      const { body } = await importRows([
        { ...withPacks(), row: 2 },
        { ...withPacks({ batch_number: 'PCM-002', pack1_name: 'Card' }), row: 3 },
        // The same packs again, or none: nothing to say
        { ...withPacks({ batch_number: 'PCM-003' }), row: 4 },
        { ...stockRow({ batch_number: 'PCM-004' }), row: 5 },
      ]);
      const warnings = body.data.warnings.filter((warning) => /pack sizes/.test(warning.message));
      assert.deepEqual(warnings.map((warning) => warning.row), [3]);
      assert.match(warnings[0].message, /the pack sizes from row 2 are used/);
      assert.deepEqual((await t.db('product_packs').orderBy('size')).map((pack) => pack.name), ['Strip', 'Pack']);
    });

    it('needs the Change Selling Prices permission to give a pack its own price', async () => {
      await t.setPermission('pharmacist', 'inventory.edit_prices', 0);
      // (Pharmacists can't create categories: no category)
      const priced = await importRows([withPacks({ category: '' })], { as: 'pharmacist', dryRun: true });
      assert.equal(priced.status, 403, JSON.stringify(priced.body));
      assert.match(priced.body.error.message, /Change Selling Prices/);
      const unpriced = await importRows([withPacks({ category: '', pack2_price: '' })], { as: 'pharmacist' });
      assert.equal(unpriced.status, 201, JSON.stringify(unpriced.body));
      assert.equal(await t.count('product_packs'), 2);
    });
  });

  it('turns away empty and oversized files', async () => {
    assert.equal((await importRows([])).status, 400);
    const tooMany = Array.from({ length: 5001 }, (_, i) => ({ name: `P${i}` }));
    const { status, body } = await importRows(tooMany, { dryRun: true });
    assert.equal(status, 400);
    assert.equal(body.error.code, 'TOO_MANY_ROWS');
  });

  describe('rows that reach the same existing product by different routes', () => {
    async function existingWithBarcodes() {
      const product = await t.createProduct({ name: 'Paracetamol 500mg' });
      await t.db('products').where('id', product.id).update({ barcode: '111', strength: '500mg', dosage_form: 'Tablet' });
      await t.db('product_barcodes').insert({ id: 'pb-extra', product_id: product.id, barcode: '222', is_primary: 0, created_at: '2026-01-01' });
      return product;
    }

    it('finds a batch listed twice through two barcodes of one product, in the check', async () => {
      await existingWithBarcodes();
      const { status, body } = await importRows([
        stockRow({ barcode: '111', batch_number: 'B1', row: 2 }),
        stockRow({ barcode: '222', batch_number: 'b1', row: 3 }),
      ], { dryRun: true });

      assert.equal(status, 200);
      assert.ok(body.data.errors.some((e) => e.row === 3 && /also in row 2/.test(e.message)), JSON.stringify(body.data));
      assert.equal(body.data.summary.productsExisting, 1);
    });

    it('treats a barcode row and a name-only row of the same existing product as one product', async () => {
      const product = await existingWithBarcodes();
      const { status, body } = await importRows([
        stockRow({ name: 'Panadol', barcode: '111', batch_number: 'B1', row: 2 }),
        stockRow({ barcode: '', batch_number: 'B2', row: 3 }),
      ]);

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(body.data.summary.productsExisting, 1);
      assert.equal(await t.count('inventory', { product_id: product.id }), 2);
      assert.equal(await t.count('products'), 1);
    });
  });

  it('keeps a barcode first given on a later row of a new product', async () => {
    const { status, body } = await importRows([
      stockRow({ barcode: '', batch_number: 'B1', row: 2 }),
      stockRow({ barcode: '6001234567890', batch_number: 'B2', row: 3 }),
    ]);

    assert.equal(status, 201, JSON.stringify(body));
    const product = await t.db('products').first();
    assert.equal(product.barcode, '6001234567890');
    assert.equal(await t.count('product_barcodes', { product_id: product.id, barcode: '6001234567890' }), 1);
    const scan = await t.request('GET', '/products?barcode=6001234567890&is_active=1');
    assert.equal(scan.body.data.length, 1);
  });

  it('says when a barcode in the file is not saved for an existing product', async () => {
    const existing = await t.createProduct({ name: 'Paracetamol 500mg' });
    await t.db('products').where('id', existing.id).update({ strength: '500mg', dosage_form: 'Tablet' });

    const { body } = await importRows([stockRow({ barcode: '6001234567890' })], { dryRun: true });

    assert.ok(body.data.warnings.some((w) => /is not saved for "Paracetamol 500mg"/.test(w.message)), JSON.stringify(body.data));
  });

  it('ignores deleted categories: they are created again, or refused without the category permission', async () => {
    await t.db('product_categories').insert({
      id: 'deleted-cat', organization_id: t.organization.id, name: 'Analgesics', is_active: 0, created_at: '2026-01-01', updated_at: '2026-01-01',
    });

    const pharmacist = await importRows([stockRow({ row: 2 })], { as: 'pharmacist', dryRun: true });
    assert.match(pharmacist.body.data.errors[0].message, /doesn't exist/);

    const { status, body } = await importRows([stockRow()]);
    assert.equal(status, 201, JSON.stringify(body));
    const product = await t.db('products').first();
    assert.notEqual(product.category_id, 'deleted-cat');
    assert.deepEqual(body.data.summary.categoriesToCreate, ['Analgesics']);
  });

  it('re-imports a file whose batch has since expired, because that batch is already in stock', async () => {
    const product = await t.createProduct({ name: 'Paracetamol 500mg' });
    await t.db('products').where('id', product.id).update({ barcode: '6001234567890' });
    await t.createBatch(product, { batch_number: 'OLD-1', expiry_date: daysFromToday(-10) });

    const { status, body } = await importRows([
      stockRow({ batch_number: 'OLD-1', expiry_date: daysFromToday(-10) }),
      stockRow({ name: 'New thing', barcode: '7001', batch_number: 'N1' }),
    ]);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.summary.batchesSkipped, 1);
    assert.equal(body.data.summary.batchesToAdd, 1);
  });

  describe('dates', () => {
    const year = Number(FY) + 1;

    it('refuses numeric dates in a file that is month first, instead of swapping day and month', async () => {
      const { body } = await importRows([
        stockRow({ name: 'A', barcode: '3001', expiry_date: `6/30/${year}`, row: 2 }),
        stockRow({ name: 'B', barcode: '3002', expiry_date: `1/5/${year}`, row: 3 }),
        stockRow({ name: 'C', barcode: '3003', expiry_date: `Mar-${String(year).slice(2)}`, row: 4 }),
      ], { dryRun: true });

      const rowsWithErrors = [...new Set(body.data.errors.map((e) => e.row))];
      assert.deepEqual(rowsWithErrors, [2, 3], JSON.stringify(body.data.errors));
      assert.ok(body.data.errors.every((e) => /month first/.test(e.message)));
    });

    it('warns about dates like 01/05 when this PC writes dates month first', async () => {
      const rows = [stockRow({ expiry_date: `01/05/${year}` })];
      const plain = await t.request('POST', '/products/bulk', { body: { products: rows, dryRun: true } });
      const usPc = await t.request('POST', '/products/bulk', { body: { products: rows, dryRun: true, pcMonthFirst: true } });

      assert.ok(!plain.body.data.warnings.some((w) => /US date settings/.test(w.message)));
      assert.ok(usPc.body.data.warnings.some((w) => /1 row\(s\).*US date settings/.test(w.message)), JSON.stringify(usPc.body.data));
      assert.deepEqual(usPc.body.data.errors, []);
    });

    it('reads the date formats Excel saves', async () => {
      const yy = String(year).slice(2);
      const { status, body } = await importRows([
        stockRow({ name: 'A', barcode: '4001', expiry_date: `Mar-${yy}` }),
        stockRow({ name: 'B', barcode: '4002', expiry_date: `5-Mar-${yy}` }),
        stockRow({ name: 'C', barcode: '4003', expiry_date: `September ${year}` }),
        stockRow({ name: 'D', barcode: '4004', expiry_date: `30 Sept ${year}` }),
      ]);

      assert.equal(status, 201, JSON.stringify(body));
      const expiries = Object.fromEntries(
        (await t.db('products as p').join('inventory as i', 'i.product_id', 'p.id').select('p.name', 'i.expiry_date')).map((r) => [r.name, r.expiry_date])
      );
      assert.deepEqual(expiries, { A: `${year}-03-31`, B: `${year}-03-05`, C: `${year}-09-30`, D: `${year}-09-30` });
    });
  });

  it('never reads a decimal comma as thousands, and reads cedi signs from Windows CSV files', async () => {
    const { body } = await importRows([
      stockRow({ name: 'A', barcode: '5001', cost_price: '0,125', row: 2 }),
      stockRow({ name: 'B', barcode: '5002', quantity: '0,500', row: 3 }),
      stockRow({ name: 'C', barcode: '5003', selling_price: 'GH¢ 12.50', cost_price: 'GH? 10', reorder_level: '1,000', row: 4 }),
      stockRow({ name: 'D', barcode: '5004', selling_price: '¢7', cost_price: '1,250', row: 5 }),
    ], { dryRun: true });

    const rowErrors = (row) => body.data.errors.filter((e) => e.row === row).map((e) => e.message).join(' ');
    assert.match(rowErrors(2), /Cost price "0,125" uses a comma/);
    assert.match(rowErrors(3), /Quantity "0,500"/);
    assert.equal(rowErrors(4), '');
    assert.equal(rowErrors(5), '');
  });

  it('removes spaces from printed barcodes and warns about a lost leading 0', async () => {
    const { status, body } = await importRows([
      stockRow({ name: 'A', barcode: '600 1234 567890', batch_number: 'A1', row: 2 }),
      stockRow({ name: 'B', barcode: '36000291452', batch_number: 'B1', row: 3 }),
    ]);

    assert.equal(status, 201, JSON.stringify(body));
    assert.equal((await t.db('products').where('name', 'A').first()).barcode, '6001234567890');
    assert.ok(body.data.warnings.some((w) => w.row === 3 && /leading 0/.test(w.message)));
  });

  it('answers odd rows with row errors, never a server error', async () => {
    const { status, body } = await importRows([null, 'text', { name: { nested: true } }, { name: ['x'] }], { dryRun: true });

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.summary.errorRows, 4);
  });

  it('imports a few thousand rows in one go', async () => {
    const rows = Array.from({ length: 3000 }, (_, i) =>
      stockRow({ name: `Product ${i}`, barcode: `9${String(i).padStart(12, '0')}`, batch_number: `B${i}`, category: `Category ${i % 20}` })
    );

    const started = Date.now();
    const { status, body } = await importRows(rows);

    assert.equal(status, 201, JSON.stringify(body).slice(0, 500));
    assert.equal(await t.count('products'), 3000);
    assert.equal(await t.count('inventory'), 3000);
    assert.equal(await t.count('product_categories'), 20);
    assert.ok(Date.now() - started < 20000, `took ${Date.now() - started} ms`);
  });
});
