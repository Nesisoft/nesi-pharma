/**
 * A pack's price per branch (migration 049, services/productPacks.js,
 * constants/packSizes.js packPrice). Owner's decisions of 2026-12-04: a pack
 * keeps one price for the whole pharmacy; a branch can set its own, which
 * replaces it at that branch only; it is set on the product form for the
 * user's own branch; the product import keeps setting the pharmacy's price.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, NOT_WHOLE_PESEWAS } from './harness.js';
import { packPrice } from '../src/constants/packSizes.js';

describe('Pack prices per branch: the rule', () => {
  it('takes the branch\'s price, else the pharmacy\'s, else size x the batch\'s price', () => {
    const pack = { size: 10, selling_price: null, branch_price: null };
    assert.equal(packPrice(25, pack), 250);
    assert.equal(packPrice(25, { ...pack, selling_price: 220 }), 220);
    assert.equal(packPrice(25, { ...pack, selling_price: 220, branch_price: 240 }), 240);
    assert.equal(packPrice(25, { ...pack, branch_price: 240 }), 240);
    // No pack: the batch's price; rows without the field: as before
    assert.equal(packPrice(25, null), 25);
    assert.equal(packPrice(25, { size: 10, selling_price: 220 }), 220);
  });
});

describe('Pack prices per branch', () => {
  let t;
  let helpers;
  let second;
  const secondTokens = {};

  before(async () => {
    t = await startTestServer({ roles: ['admin', 'pharmacist', 'technician', 'cashier'] });
    await t.useFullPlan();
    helpers = await import('../src/utils/helpers.js');
    const { generateId, now } = helpers;
    // A second branch of the pharmacy, with an admin, a technician and a cashier
    second = { id: generateId(), organization_id: t.organization.id, name: 'Tema', is_main: 0, created_at: now() };
    await t.db('branches').insert(second);
    for (const role of ['admin', 'technician', 'cashier']) {
      const user = {
        id: generateId(),
        organization_id: t.organization.id,
        branch_id: second.id,
        username: `${role}-tema`,
        password_hash: 'not used',
        full_name: `Tema ${role}`,
        role,
        created_at: now(),
        updated_at: now(),
      };
      await t.db('users').insert(user);
      secondTokens[role] = await t.tokenFor(user);
    }
  });

  after(async () => {
    await t?.close();
  });

  const as = (role, method, path, body) => t.request(method, path, { body, as: role });
  const atTema = (role, method, path, body) => t.request(method, path, { body, token: secondTokens[role] });
  const tag = () => Math.random().toString(36).slice(2, 7);

  // Tablets at 0.25 each in both branches, in Strips of 10 (worked out) and
  // Packs of 100 (GHS 20.00 for the whole pharmacy)
  async function tablets() {
    const created = await as('admin', 'POST', '/products', {
      name: `Tabs ${tag()}`,
      unit_of_measure: 'Tablet',
      packs: [
        { name: 'Pack', size: 100, selling_price: 20 },
        { name: 'Strip', size: 10 },
      ],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const product = created.body.data;
    const batch = await t.createBatch(product, { quantity: 500, selling_price: 0.25 });
    const temaBatch = await t.createBatch(product, { quantity: 500, selling_price: 0.25 });
    await t.db('inventory').where('id', temaBatch.id).update({ branch_id: second.id });
    const packOf = (rows, name) => rows.find((row) => row.name === name);
    return { product, batch, temaBatch, pack: packOf(product.packs, 'Pack'), strip: packOf(product.packs, 'Strip'), packOf };
  }

  // The packs sent back as the product form does, with changes by name
  const packsWith = (packs, changes = {}) => packs.map((pack) => ({ ...pack, ...(changes[pack.name] || {}) }));

  const sellPack = (send, stock, batch, pack, quantity = 1) =>
    send('cashier', 'POST', '/sales', {
      payment_method: 'Cash',
      items: [{ product_id: stock.product.id, batch_number: batch.batch_number, quantity, pack_id: pack.id }],
    });

  const tillPacks = async (send, product) => {
    const { status, body } = await send('cashier', 'GET', `/sales/pos-products?ids=${product.id}`);
    assert.equal(status, 200, JSON.stringify(body));
    return body.data[0].packs;
  };

  it('let a branch set its own price, which only that branch sells at', async () => {
    const stock = await tablets();
    // Everyone starts at the pharmacy's price
    assert.equal(stock.pack.branch_price, null);

    const saved = await atTema('admin', 'PUT', `/products/${stock.product.id}`, {
      packs: packsWith(stock.product.packs, { Pack: { branch_price: 22.5 }, Strip: { branch_price: 2.6 } }),
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const temaPack = stock.packOf(saved.body.data.packs, 'Pack');
    assert.equal(temaPack.selling_price, 20);
    assert.equal(temaPack.branch_price, 22.5);
    // Whole pesewas, one row per pack and branch
    assert.deepEqual(
      (await t.db('branch_pack_prices').where('pack_id', stock.pack.id)).map((row) => [row.branch_id, Number(row.selling_price)]),
      [[second.id, 2250]]
    );

    // Each branch reads its own (the product form and the till)
    const mainRead = (await as('cashier', 'GET', `/products/${stock.product.id}`)).body.data;
    assert.equal(stock.packOf(mainRead.packs, 'Pack').branch_price, null);
    const temaRead = (await atTema('cashier', 'GET', `/products/${stock.product.id}`)).body.data;
    assert.equal(stock.packOf(temaRead.packs, 'Pack').branch_price, 22.5);
    assert.equal(stock.packOf(await tillPacks(atTema, stock.product), 'Strip').branch_price, 2.6);
    assert.equal(stock.packOf(await tillPacks(as, stock.product), 'Strip').branch_price, null);

    // ...and sells at it: the server prices the line
    const temaSale = await sellPack(atTema, stock, stock.temaBatch, stock.pack, 2);
    assert.equal(temaSale.status, 201, JSON.stringify(temaSale.body));
    assert.equal(temaSale.body.data.total_amount, 45);
    const temaStrip = await sellPack(atTema, stock, stock.temaBatch, stock.strip, 1);
    assert.equal(temaStrip.body.data.total_amount, 2.6);

    const mainSale = await sellPack(as, stock, stock.batch, stock.pack, 1);
    assert.equal(mainSale.status, 201, JSON.stringify(mainSale.body));
    assert.equal(mainSale.body.data.total_amount, 20);
    const mainStrip = await sellPack(as, stock, stock.batch, stock.strip, 1);
    assert.equal(mainStrip.body.data.total_amount, 2.5);
  });

  it('go back to the pharmacy\'s price when cleared, and follow it when it changes', async () => {
    const stock = await tablets();
    await atTema('admin', 'PUT', `/products/${stock.product.id}`, { packs: packsWith(stock.product.packs, { Pack: { branch_price: 22 } }) });

    // The pharmacy's price changed at the main branch leaves Tema's own price
    const changed = await as('admin', 'PUT', `/products/${stock.product.id}`, { packs: packsWith(stock.product.packs, { Pack: { selling_price: 21 } }) });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(stock.packOf(await tillPacks(atTema, stock.product), 'Pack').branch_price, 22);
    assert.equal(stock.packOf(await tillPacks(atTema, stock.product), 'Pack').selling_price, 21);

    // Saving without branch_price (an older screen) keeps it
    const plain = changed.body.data.packs.map(({ branch_price: _ignored, ...pack }) => pack);
    assert.equal((await atTema('admin', 'PUT', `/products/${stock.product.id}`, { packs: plain })).status, 200);
    assert.equal(await t.count('branch_pack_prices', { pack_id: stock.pack.id }), 1);

    // Blank: back to the pharmacy's price
    const cleared = await atTema('admin', 'PUT', `/products/${stock.product.id}`, {
      packs: packsWith(stock.product.packs, { Pack: { selling_price: 21, branch_price: '' } }),
    });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(stock.packOf(cleared.body.data.packs, 'Pack').branch_price, null);
    assert.equal(await t.count('branch_pack_prices', { pack_id: stock.pack.id }), 0);
    const sale = await sellPack(atTema, stock, stock.temaBatch, stock.pack, 1);
    assert.equal(sale.body.data.total_amount, 21);
  });

  it('need the Change Selling Prices permission, and a price that is one', async () => {
    const stock = await tablets();
    const put = (send, role, changes) => send(role, 'PUT', `/products/${stock.product.id}`, { packs: packsWith(stock.product.packs, changes) });

    assert.equal((await put(atTema, 'technician', { Pack: { branch_price: 22 } })).status, 403);
    // Sending the packs back unchanged is fine for a technician
    assert.equal((await put(atTema, 'technician', { Strip: { name: 'Card' } })).status, 200);
    for (const bad of ['abc', 0, -1, 1.234]) {
      const { status, body } = await put(atTema, 'admin', { Pack: { branch_price: bad } });
      assert.equal(status, 400, `${bad}: ${JSON.stringify(body)}`);
    }
    // The database refuses anything but whole pesewas too
    await assert.rejects(
      t.db('branch_pack_prices').insert({ pack_id: stock.pack.id, branch_id: second.id, selling_price: 12.5, created_at: 'x', updated_at: 'x' }),
      NOT_WHOLE_PESEWAS
    );
  });

  it('set a new pack\'s branch price with it, and leave with a removed pack', async () => {
    const stock = await tablets();
    const added = await atTema('admin', 'PUT', `/products/${stock.product.id}`, {
      packs: [...stock.product.packs, { name: 'Box', size: 500, branch_price: 95 }],
    });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const box = stock.packOf(added.body.data.packs, 'Box');
    assert.equal(box.selling_price, null);
    assert.equal(box.branch_price, 95);
    await atTema('admin', 'PUT', `/products/${stock.product.id}`, { packs: packsWith(stock.product.packs, { Pack: { branch_price: 22 } }) });
    assert.equal(await t.count('branch_pack_prices', { pack_id: box.id }), 0, 'the Box was removed');
    assert.equal(await t.count('branch_pack_prices', { pack_id: stock.pack.id }), 1);

    // Every pack removed: no branch price left behind
    assert.equal((await atTema('admin', 'PUT', `/products/${stock.product.id}`, { packs: null })).status, 200);
    assert.equal(await t.count('branch_pack_prices', { pack_id: stock.pack.id }), 0);
  });

  it('are written into the product\'s audit entry', async () => {
    const stock = await tablets();
    await atTema('admin', 'PUT', `/products/${stock.product.id}`, { packs: packsWith(stock.product.packs, { Pack: { branch_price: 22 } }) });
    const entry = await t.db('audit_logs').where({ entity_type: 'product', entity_id: stock.product.id, action: 'update' }).orderBy('created_at', 'desc').first();
    const after = JSON.parse(entry.new_values).packs.find((pack) => pack.name === 'Pack');
    const before = JSON.parse(entry.old_values).packs.find((pack) => pack.name === 'Pack');
    assert.equal(before.branch_price, null);
    assert.equal(after.branch_price, 22);
  });
});
