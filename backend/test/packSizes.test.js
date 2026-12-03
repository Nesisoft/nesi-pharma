/**
 * Pack sizes (1.5.0, migration 044, services/productPacks.js,
 * constants/packSizes.js). Owner's decisions: stock is counted in a product's
 * smallest unit; a product can be sold, received and ordered in packs; a pack
 * has a price of its own for every batch, or costs size x the batch's price.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, NOT_WHOLE_PESEWAS } from './harness.js';

describe('Pack sizes', () => {
  let t;
  let supplier;

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'pharmacist', 'technician', 'cashier'] });
    supplier = await t.createSupplier();
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });
  const tag = () => Math.random().toString(36).slice(2, 7);

  // A product sold by the tablet, in Strips of 10 (worked-out price) and
  // Packs of 100 (GHS 20.00 each), with one batch of 250 tablets at 0.25
  async function tablets(fields = {}) {
    const created = await as('admin', 'POST', '/products', {
      name: `Tabs ${tag()}`,
      unit_of_measure: 'Tablet',
      packs: [
        { name: 'Pack', size: 100, selling_price: 20, barcode: `PK-${tag()}` },
        { name: 'Strip', size: 10 },
      ],
      ...fields,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const product = created.body.data;
    const batch = await t.createBatch(product, { quantity: 250, selling_price: 0.25, cost_price: 0.17 });
    const pack = (name) => product.packs.find((row) => row.name === name);
    return { product, batch, strip: pack('Strip'), pack: pack('Pack') };
  }

  const sell = (role, stock, lines, extra = {}) =>
    as(role, 'POST', '/sales', {
      items: lines.map(([quantity, pack]) => ({
        product_id: stock.product.id,
        batch_number: stock.batch.batch_number,
        quantity,
        ...(pack ? { pack_id: pack.id } : {}),
      })),
      payment_method: 'Cash',
      ...extra,
    });

  it('keeps a product\'s pack sizes, checked', async () => {
    const { product, strip, pack } = await tablets();
    assert.deepEqual(product.packs.map((row) => [row.name, row.size, row.selling_price]), [['Strip', 10, null], ['Pack', 100, 20]]);
    // Its own price is whole pesewas in the database
    assert.equal((await t.db('product_packs').where('id', pack.id).first()).selling_price, 2000);

    const read = (await as('cashier', 'GET', `/products/${product.id}`)).body.data;
    assert.deepEqual(read.packs.map((row) => row.name), ['Strip', 'Pack']);
    const listed = (await as('cashier', 'GET', `/products?search=${encodeURIComponent(product.name)}`)).body.data;
    assert.equal(listed[0].packs.length, 2);

    const put = (role, packs, extra = {}) => as(role, 'PUT', `/products/${product.id}`, { packs, ...extra });
    for (const [packs, why] of [
      [[{ name: 'Strip', size: 1 }], 'a pack holds 2 or more'],
      [[{ name: 'Strip', size: 2.5 }], 'whole units'],
      [[{ name: '', size: 10 }], 'a name'],
      [[{ name: 'tablet', size: 10 }], 'not the unit\'s name'],
      [[{ name: 'Strip', size: 10 }, { name: 'strip', size: 20 }], 'names differ'],
      [[{ name: 'Strip', size: 10 }, { name: 'Card', size: 10 }], 'sizes differ'],
      [[2, 3, 4, 5, 6, 7].map((size) => ({ name: `P${size}`, size })), 'at most 5'],
      [[{ name: 'Strip', size: 10, selling_price: 'abc' }], 'a price is a number'],
      [[{ name: 'Strip', size: 10, selling_price: 1.234 }], 'whole pesewas'],
    ]) {
      const answer = await put('admin', packs);
      assert.equal(answer.status, 400, `${why}: ${JSON.stringify(answer.body)}`);
    }

    // A technician may change packs (products.edit) but not their prices
    // (inventory.edit_prices), like a batch's selling price
    const keep = [{ ...strip, name: 'Card' }, pack];
    assert.equal((await put('technician', [{ ...strip }, { ...pack, selling_price: 18 }])).status, 403);
    assert.equal((await put('technician', [...keep, { name: 'Box', size: 500, selling_price: 90 }])).status, 403);
    const renamed = await put('technician', [...keep, { name: 'Box', size: 500 }]);
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.deepEqual(renamed.body.data.packs.map((row) => [row.name, row.size]), [['Card', 10], ['Pack', 100], ['Box', 500]]);
    // Same ids: the pack kept its identity
    assert.equal(renamed.body.data.packs[0].id, strip.id);

    // Removing one leaves the rest; null removes them all
    assert.deepEqual((await put('admin', [pack])).body.data.packs.map((row) => row.name), ['Pack']);
    assert.deepEqual((await put('admin', null)).body.data.packs, []);
    // Not sent: left as they are
    await put('admin', [{ name: 'Strip', size: 10 }]);
    assert.equal((await as('admin', 'PUT', `/products/${product.id}`, { reorder_level: 5 })).body.data.packs.length, 1);
  });

  it('refuses a pack barcode another product or pack has', async () => {
    const other = await tablets({ barcode: `OWN-${tag()}` });
    const clash = await as('admin', 'POST', '/products', { name: `Clash ${tag()}`, unit_of_measure: 'Tablet', packs: [{ name: 'Pack', size: 30, barcode: other.product.barcode }] });
    assert.equal(clash.status, 400);
    assert.equal(clash.body.error.code, 'BARCODE_IN_USE');
    const packClash = await as('admin', 'POST', '/products', { name: `Clash ${tag()}`, unit_of_measure: 'Tablet', packs: [{ name: 'Pack', size: 30, barcode: other.pack.barcode }] });
    assert.equal(packClash.body.error.code, 'BARCODE_IN_USE');
    const own = await as('admin', 'POST', '/products', { name: `Own ${tag()}`, barcode: 'SAME-1', unit_of_measure: 'Tablet', packs: [{ name: 'Pack', size: 30, barcode: 'SAME-1' }] });
    assert.equal(own.status, 400);
    // Keeping its own barcode is fine
    assert.equal((await as('admin', 'PUT', `/products/${other.product.id}`, { packs: [other.strip, other.pack] })).status, 200);
  });

  it('sells by the unit, by a pack worked out and by a pack with its own price', async () => {
    const stock = await tablets();
    // 3 tablets 0.75 + 1 strip 2.50 + 2 packs 40.00
    const sale = await sell('admin', stock, [[3], [1, stock.strip], [2, stock.pack]], { total_amount: 43.25 });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal(await t.stockOf(stock.batch), 250 - 3 - 10 - 200);

    const detail = (await as('admin', 'GET', `/sales/${sale.body.data.id}`)).body.data;
    assert.deepEqual(
      detail.items.map((item) => [item.quantity, item.pack_name, item.pack_size, item.sold_quantity, item.unit_price, item.subtotal]),
      [[3, null, 1, 3, 0.25, 0.75], [10, 'Strip', 10, 1, 2.5, 2.5], [200, 'Pack', 100, 2, 20, 40]]
    );
    // Stock movements count units
    const moved = await t.db('stock_movements').where({ reference_id: sale.body.data.id }).orderBy('quantity');
    assert.deepEqual(moved.map((row) => Number(row.quantity)), [3, 10, 200]);
    // The sales list counts a pack once
    const listed = (await as('admin', 'GET', `/sales?search=${sale.body.data.sale_number}`)).body.data;
    assert.equal(listed[0].item_count, 6);

    const other = await tablets();
    const refused = async (lines, code) => {
      const answer = await sell('admin', stock, lines);
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body.error.code, code);
    };
    await refused([[1, other.pack]], 'PACK_NOT_FOUND');
    await refused([[1.5, stock.strip]], 'VALIDATION_ERROR');
    // 37 tablets left: a pack of 100 is more than the batch has
    await refused([[1, stock.pack]], 'INSUFFICIENT_STOCK');
    assert.equal(await t.stockOf(stock.batch), 37);
  });

  it('scans a pack\'s barcode at the till and in the product list', async () => {
    const stock = await tablets();
    const found = (await as('cashier', 'GET', `/sales/pos-products?barcode=${stock.pack.barcode}`)).body.data;
    assert.equal(found.length, 1);
    assert.equal(found[0].scanned_pack_id, stock.pack.id);
    assert.deepEqual(found[0].packs.map((row) => [row.name, row.size, row.selling_price]), [['Strip', 10, null], ['Pack', 100, 20]]);
    // A search lists the packs too, with nothing scanned
    const searched = (await as('cashier', 'GET', `/sales/pos-products?search=${encodeURIComponent(stock.product.name)}`)).body.data;
    assert.equal(searched[0].packs.length, 2);
    assert.equal(searched[0].scanned_pack_id, undefined);

    const products = (await as('admin', 'GET', `/products?barcode=${stock.pack.barcode}`)).body.data;
    assert.deepEqual([products.length, products[0].scanned_pack_id], [1, stock.pack.id]);
  });

  it('refunds whole packs and puts their units back', async () => {
    const stock = await tablets();
    const sale = (await sell('admin', stock, [[2, stock.pack]])).body.data;
    const line = (await as('admin', 'GET', `/sales/${sale.id}`)).body.data.items[0];
    const refund = (quantity, path = '/returns') =>
      as('admin', 'POST', path, { sale_id: sale.id, refund_method: 'cash', items: [{ sale_item_id: line.id, quantity_returned: quantity }] });

    const preview = await refund(1, '/returns/preview');
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual([preview.body.data.items[0].quantity_returned, preview.body.data.total_refund_amount], [1, 20]);
    assert.equal((await refund(0.5)).status, 400);

    assert.equal((await refund(1)).status, 201);
    assert.equal(await t.stockOf(stock.batch), 250 - 200 + 100);
    const after = (await as('admin', 'GET', `/sales/${sale.id}`)).body.data;
    assert.deepEqual([after.items[0].quantity_refunded, after.items[0].sold_quantity_refunded, after.status], [100, 1, 'partially_refunded']);
    const tooMany = await refund(2);
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error.message, /1 Pack/);
    assert.equal((await refund(1)).status, 201);
    assert.equal((await as('admin', 'GET', `/sales/${sale.id}`)).body.data.status, 'refunded');
  });

  it('dispenses a prescription by the strip, counting tablets', async () => {
    const stock = await tablets({ medicine_class: 'POM' });
    const prescription = (await as('admin', 'POST', '/prescriptions', {
      prescriber_name: 'Dr Mensah',
      items: [{ product_id: stock.product.id, quantity: 30 }],
    })).body.data;
    const dispense = (quantity) => sell('pharmacist', stock, [[quantity, stock.strip]], { prescription_id: prescription.id });

    assert.equal((await dispense(1)).status, 201);
    const left = async () => (await as('pharmacist', 'GET', `/prescriptions/${prescription.id}`)).body.data.items[0].quantity_left;
    assert.equal(await left(), 20);
    const over = await dispense(3);
    assert.equal(over.body.error.code, 'OVER_PRESCRIBED');
    assert.equal((await dispense(2)).status, 201);
    assert.equal(await left(), 0);
  });

  it('receives in packs: units into stock at the unit cost, the invoice per pack', async () => {
    const stock = await tablets();
    const receive = (items) => as('admin', 'POST', '/goods-receipts', { supplier_id: supplier.id, items });
    const line = { product_id: stock.product.id, pack_id: stock.pack.id, batch_number: `GRN-${tag()}`, expiry_date: '2099-06-30', received_quantity: 3, unit_cost: 17.35, selling_price: 0.25 };
    assert.equal((await receive([{ ...line, received_quantity: 2.5 }])).status, 400);
    assert.equal((await receive([{ ...line, pack_id: 'not-a-pack' }])).body.error.code, 'PACK_NOT_FOUND');

    const created = await receive([line]);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.total_received_cost, 52.05);
    const receipt = (await as('admin', 'GET', `/goods-receipts/${created.body.data.id}`)).body.data;
    assert.deepEqual(
      [receipt.items[0].received_quantity, receipt.items[0].unit_cost, receipt.items[0].pack_name, receipt.items[0].pack_size, receipt.items[0].line_total],
      [3, 17.35, 'Pack', 100, 52.05]
    );

    assert.equal((await as('admin', 'PUT', `/goods-receipts/${created.body.data.id}/post`)).status, 200);
    const batch = await t.db('inventory').where({ product_id: stock.product.id, batch_number: line.batch_number }).first();
    // 17.35 / 100 = 0.1735: 0.17 to the pesewa
    assert.deepEqual([Number(batch.quantity_in_stock), t.cedis(batch.cost_price), t.cedis(batch.selling_price)], [300, 0.17, 0.25]);
    const moved = await t.db('stock_movements').where({ reference_id: created.body.data.id }).first();
    assert.equal(Number(moved.quantity), 300);

    const invoice = await as('admin', 'POST', `/goods-receipts/${created.body.data.id}/create-invoice`, {});
    assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
    assert.equal(invoice.body.data.total_amount, 52.05);
    assert.deepEqual(
      invoice.body.data.items.map((item) => [item.quantity, item.unit_cost, item.line_total, item.pack_name, item.pack_size]),
      [[3, 17.35, 52.05, 'Pack', 100]]
    );
  });

  it('orders in packs and counts what is received against it in the order\'s pack', async () => {
    const stock = await tablets();
    const order = await as('admin', 'POST', '/purchase-orders', {
      supplier_id: supplier.id,
      items: [{ product_id: stock.product.id, pack_id: stock.pack.id, expected_quantity: 2, unit_cost: 17.35 }],
    });
    assert.equal(order.status, 201, JSON.stringify(order.body));
    assert.equal(order.body.data.total_estimated_cost, 34.7);
    const items = (await as('admin', 'GET', `/purchase-orders/${order.body.data.id}/items-for-receiving`)).body.data;
    assert.deepEqual([items[0].pack_id, items[0].pack_name, items[0].pack_size, items[0].remaining_quantity], [stock.pack.id, 'Pack', 100, 2]);
    assert.equal((await as('admin', 'POST', '/purchase-orders', {
      supplier_id: supplier.id,
      items: [{ product_id: stock.product.id, pack_id: stock.pack.id, expected_quantity: 1.5, unit_cost: 1 }],
    })).status, 400);

    const receiveAndPost = async (line) => {
      const created = await as('admin', 'POST', '/goods-receipts', {
        supplier_id: supplier.id,
        po_id: order.body.data.id,
        items: [{ product_id: stock.product.id, po_item_id: items[0].id, batch_number: `PO-${tag()}`, unit_cost: 17.35, selling_price: 0.25, ...line }],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal((await as('admin', 'PUT', `/goods-receipts/${created.body.data.id}/post`)).status, 200);
      return t.db('purchase_order_items').where('id', items[0].id).first();
    };
    // One pack, then 100 tablets: the order's 2 packs are in
    const first = await receiveAndPost({ pack_id: stock.pack.id, received_quantity: 1 });
    assert.deepEqual([Number(first.received_quantity), first.status], [1, 'partial']);
    const second = await receiveAndPost({ received_quantity: 100, unit_cost: 0.18 });
    assert.deepEqual([Number(second.received_quantity), second.status], [2, 'received']);
    assert.equal((await t.db('purchase_orders').where('id', order.body.data.id).first()).status, 'received');
  });

  it('adds stock in packs at the unit cost', async () => {
    const stock = await tablets();
    const added = await as('admin', 'POST', '/inventory', {
      product_id: stock.product.id,
      batch_number: `ADD-${tag()}`,
      expiry_date: '2099-01-31',
      quantity: 2,
      pack_id: stock.strip.id,
      cost_price: 1.75,
      selling_price: 0.25,
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const batch = await t.db('inventory').where('id', added.body.data.id).first();
    // 1.75 / 10 = 0.175: 0.18 to the pesewa (half away from zero)
    assert.deepEqual([Number(batch.quantity_in_stock), t.cedis(batch.cost_price)], [20, 0.18]);
    assert.equal((await as('admin', 'POST', '/inventory', { product_id: stock.product.id, batch_number: 'X', quantity: 0.5, pack_id: stock.strip.id, selling_price: 1 })).status, 400);
  });

  it('keeps pack prices in whole pesewas in the database', async () => {
    const stock = await tablets();
    await assert.rejects(
      t.db('product_packs').where('id', stock.pack.id).update({ selling_price: 2000.5 }),
      NOT_WHOLE_PESEWAS
    );
  });

  it('lists stock and stock take lines with their product\'s packs', async () => {
    const stock = await tablets();
    const listed = (await as('technician', 'GET', `/inventory?search=${encodeURIComponent(stock.product.name)}`)).body.data;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].unit_of_measure, 'Tablet');
    assert.deepEqual(listed[0].packs.map((row) => [row.name, row.size]), [['Strip', 10], ['Pack', 100]]);

    const started = await as('admin', 'POST', '/stock-takes', {});
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const take = started.body.data;
    try {
      const lines = (await as('admin', 'GET', `/stock-takes/${take.id}/lines?search=${encodeURIComponent(stock.product.name)}`)).body.data;
      assert.equal(lines.length, 1);
      assert.equal(lines[0].unit_of_measure, 'Tablet');
      assert.deepEqual(lines[0].packs.map((row) => row.name), ['Strip', 'Pack']);
      // The count is still sent in the smallest unit (2 Packs + 3 Strips + 4 = 234)
      const counted = await as('admin', 'PUT', `/stock-takes/${take.id}/lines/${lines[0].id}`, { counted_quantity: 234 });
      assert.equal(counted.status, 200, JSON.stringify(counted.body));
      assert.equal(counted.body.data.counted_quantity, 234);
    } finally {
      assert.equal((await as('admin', 'POST', `/stock-takes/${take.id}/cancel`, { notes: 'Test over' })).status, 200);
    }
  });

  it('returns packs to a supplier: units out of stock, the credit per pack', async () => {
    const stock = await tablets();
    // A second batch: 50 tablets at 0.20
    const second = await t.createBatch(stock.product, { quantity: 50, selling_price: 0.25, cost_price: 0.2 });
    const returned = (items) => as('admin', 'POST', '/supplier-returns', { supplier_id: supplier.id, reason: 'Short expiry', items });

    // Not whole packs, a pack of another product, more than the batch holds
    const other = await tablets();
    for (const [items, code] of [
      [[{ inventory_id: stock.batch.id, quantity: 1.5, pack_id: stock.pack.id }], 'VALIDATION_ERROR'],
      [[{ inventory_id: stock.batch.id, quantity: 1, pack_id: other.pack.id }], 'PACK_NOT_FOUND'],
      [[{ inventory_id: stock.batch.id, quantity: 3, pack_id: stock.pack.id }], 'NOT_ENOUGH_STOCK'],
    ]) {
      const refused = await returned(items);
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.error.code, code);
    }
    assert.equal(Number((await t.db('inventory').where('id', stock.batch.id).first()).quantity_in_stock), 250);

    // 1 Pack at the batch's cost x 100 (17.00), 3 Strips at an agreed 1.50 each, 4 tablets at the batch's cost
    const created = await returned([
      { inventory_id: stock.batch.id, quantity: 1, pack_id: stock.pack.id },
      { inventory_id: second.id, quantity: 3, pack_id: stock.strip.id, unit_cost: 1.5 },
    ]);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.total_credit, 21.5);
    assert.equal(Number((await t.db('inventory').where('id', stock.batch.id).first()).quantity_in_stock), 150);
    assert.equal(Number((await t.db('inventory').where('id', second.id).first()).quantity_in_stock), 20);
    const movements = await t.db('stock_movements').where('reference_id', created.body.data.id).orderBy('quantity', 'desc');
    assert.deepEqual(movements.map((row) => [Number(row.quantity), Number(row.new_quantity)]), [[100, 150], [30, 20]]);

    const detail = (await as('admin', 'GET', `/supplier-returns/${created.body.data.id}`)).body.data;
    const lines = detail.items.map((item) => [item.pack_name, item.pack_size, Number(item.quantity), item.unit_cost, item.line_total]).sort((a, b) => b[1] - a[1]);
    assert.deepEqual(lines, [['Pack', 100, 1, 17, 17], ['Strip', 10, 3, 1.5, 4.5]]);

    // In the smallest unit, as before
    const units = await returned([{ inventory_id: stock.batch.id, quantity: 4 }]);
    assert.equal(units.status, 201, JSON.stringify(units.body));
    assert.equal(units.body.data.total_credit, 0.68);
    const unitLine = (await as('admin', 'GET', `/supplier-returns/${units.body.data.id}`)).body.data.items[0];
    assert.deepEqual([unitLine.pack_id, unitLine.pack_size, Number(unitLine.quantity)], [null, 1, 4]);
  });
});
