import { describe, it, expect } from 'vitest';
import {
  cartLineKey,
  addCartLine,
  addCartBatches,
  setCartLineQuantity,
  removeCartLine,
  mergeCartLines,
  getCartTotals,
  fefoBatchesFor,
} from '../cart';

const batchA = { inventory_id: 'inv-a', batch_number: 'A1', expiry_date: '2027-01-31', stock: 5, price: 1.1, cost_price: 0.8 };
const batchB = { inventory_id: 'inv-b', batch_number: 'B1', expiry_date: '2027-06-30', stock: 2, price: 1.2, cost_price: 0.9 };
const paracetamol = { id: 'prod-1', name: 'Paracetamol 500mg', barcode: '6001', stock: 7, price: 1.1, batches: [batchA, batchB] };

// Apply updaters the way React does with setCartItems(prev => ...): each one sees the
// result of the previous one, even when they were queued from the same stale render
const applyUpdates = (initial, updaters) => updaters.reduce((cart, update) => update(cart), initial);

describe('addCartLine', () => {
  it('adds a new line with the batch price and stock', () => {
    const { items, status } = addCartLine([], paracetamol, batchA, 1);
    expect(status).toBe('added');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'prod-1',
      quantity: 1,
      inventory_id: 'inv-a',
      batch_number: 'A1',
      price: 1.1,
      cost_price: 0.8,
      stock: 5,
    });
  });

  it('increases the quantity when the same batch is added again', () => {
    const first = addCartLine([], paracetamol, batchA, 1).items;
    const { items, status } = addCartLine(first, paracetamol, batchA, 1);
    expect(status).toBe('increased');
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(2);
  });

  it('keeps different batches of a product on separate lines', () => {
    const first = addCartLine([], paracetamol, batchA, 1).items;
    const { items } = addCartLine(first, paracetamol, batchB, 1);
    expect(items.map((i) => i.inventory_id)).toEqual(['inv-a', 'inv-b']);
  });

  it('refuses more than the batch has in stock and leaves the cart unchanged', () => {
    const cart = addCartLine([], paracetamol, batchB, 2).items;
    const result = addCartLine(cart, paracetamol, batchB, 1);
    expect(result.status).toBe('insufficient_stock');
    expect(result.items).toBe(cart);
    expect(addCartLine([], paracetamol, batchB, 3).status).toBe('insufficient_stock');
  });

  it('never mutates the previous cart', () => {
    const cart = addCartLine([], paracetamol, batchA, 1).items;
    const snapshot = JSON.parse(JSON.stringify(cart));
    addCartLine(cart, paracetamol, batchA, 1);
    expect(cart).toEqual(snapshot);
  });

  it('falls back to the product when there is no batch', () => {
    const product = { id: 'prod-2', name: 'Plaster', stock: 1, price: 2 };
    const first = addCartLine([], product, null, 1);
    expect(first.status).toBe('added');
    expect(first.items[0]).toMatchObject({ id: 'prod-2', quantity: 1 });
    expect(addCartLine(first.items, product, null, 1).status).toBe('insufficient_stock');
  });

  it('keeps every scan when several are queued from the same stale render', () => {
    // Before the fix each scan rebuilt the cart from the render-time copy, so the second
    // scan replaced the first and repeat scans never increased the quantity
    const otherProduct = { id: 'prod-3', name: 'Amoxicillin', stock: 3, batches: [] };
    const otherBatch = { inventory_id: 'inv-c', batch_number: 'C1', stock: 3, price: 4.5 };
    const cart = applyUpdates([], [
      (prev) => addCartLine(prev, paracetamol, batchA, 1).items,
      (prev) => addCartLine(prev, otherProduct, otherBatch, 1).items,
      (prev) => addCartLine(prev, paracetamol, batchA, 1).items,
    ]);
    expect(cart).toHaveLength(2);
    expect(cart[0]).toMatchObject({ inventory_id: 'inv-a', quantity: 2 });
    expect(cart[1]).toMatchObject({ inventory_id: 'inv-c', quantity: 1 });
  });
});

describe('addCartBatches', () => {
  it('adds every selected batch in one update', () => {
    const selected = [{ ...batchA, quantity: 3 }, { ...batchB, quantity: 2 }];
    const { items, added, rejected } = addCartBatches([], paracetamol, selected);
    expect(items).toHaveLength(2);
    expect(items.map((i) => [i.batch_number, i.quantity])).toEqual([['A1', 3], ['B1', 2]]);
    expect(added).toHaveLength(2);
    expect(rejected).toHaveLength(0);
  });

  it('adds to existing lines and reports batches without enough stock', () => {
    const cart = addCartLine([], paracetamol, batchB, 1).items;
    const selected = [{ ...batchA, quantity: 1 }, { ...batchB, quantity: 2 }];
    const { items, added, rejected } = addCartBatches(cart, paracetamol, selected);
    expect(items.map((i) => [i.batch_number, i.quantity])).toEqual([['B1', 1], ['A1', 1]]);
    expect(added.map((b) => b.batch_number)).toEqual(['A1']);
    expect(rejected.map((b) => b.batch_number)).toEqual(['B1']);
  });
});

describe('setCartLineQuantity / removeCartLine', () => {
  const cart = addCartLine([], paracetamol, batchA, 2).items;

  it('sets a quantity within the batch stock', () => {
    const { items, status } = setCartLineQuantity(cart, 0, 5);
    expect(status).toBe('updated');
    expect(items[0].quantity).toBe(5);
    expect(cart[0].quantity).toBe(2);
  });

  it('refuses a quantity above the batch stock', () => {
    const { items, status } = setCartLineQuantity(cart, 0, 6);
    expect(status).toBe('insufficient_stock');
    expect(items).toBe(cart);
  });

  it('removes the line when the quantity drops below 1', () => {
    expect(setCartLineQuantity(cart, 0, 0)).toEqual({ items: [], status: 'removed' });
    expect(removeCartLine(cart, 0)).toEqual([]);
  });
});

describe('mergeCartLines', () => {
  it('adds quantities of matching batch lines and appends the rest', () => {
    const cart = addCartLine([], paracetamol, batchA, 1).items;
    const held = [
      { ...paracetamol, inventory_id: 'inv-a', batch_number: 'A1', quantity: 2 },
      { ...paracetamol, inventory_id: 'inv-b', batch_number: 'B1', quantity: 1 },
    ];
    const merged = mergeCartLines(cart, held);
    expect(merged.map((i) => [i.inventory_id, i.quantity])).toEqual([['inv-a', 3], ['inv-b', 1]]);
    expect(cart[0].quantity).toBe(1);
  });
});

describe('cartLineKey', () => {
  it('uses the inventory batch, else product and batch number', () => {
    expect(cartLineKey('p', { inventory_id: 'inv' })).toBe('inv');
    expect(cartLineKey('p', { batch_number: 'B' })).toBe('p:B');
    expect(cartLineKey('p', null)).toBe('p:');
  });
});

describe('getCartTotals', () => {
  const cart = [{ quantity: 3, price: 1.1 }];

  it('rounds totals to the pesewa (1.10 x 3 = 3.30)', () => {
    expect(getCartTotals(cart)).toEqual({ subtotal: 3.3, discountAmount: 0, total: 3.3 });
  });

  it('applies amount and percentage discounts', () => {
    expect(getCartTotals(cart, '0.30', 'amount')).toEqual({ subtotal: 3.3, discountAmount: 0.3, total: 3 });
    expect(getCartTotals(cart, '10', 'percentage')).toEqual({ subtotal: 3.3, discountAmount: 0.33, total: 2.97 });
  });

  it('ignores negative discounts and caps a discount at the subtotal', () => {
    expect(getCartTotals(cart, '-5', 'amount').total).toBe(3.3);
    expect(getCartTotals(cart, '50', 'amount')).toEqual({ subtotal: 3.3, discountAmount: 3.3, total: 0 });
    expect(getCartTotals(cart, '150', 'percentage').total).toBe(0);
  });

  it('handles an empty cart and blank discount input', () => {
    expect(getCartTotals([], '')).toEqual({ subtotal: 0, discountAmount: 0, total: 0 });
  });
});

describe('fefoBatchesFor (dispensing what is left of a prescription)', () => {
  const product = {
    id: 'p1',
    batches: [
      { inventory_id: 'inv-1', batch_number: 'EARLY', stock: 3 },
      { inventory_id: 'inv-2', batch_number: 'EMPTY', stock: 0 },
      { inventory_id: 'inv-3', batch_number: 'LATE', stock: 10 },
    ],
  };

  it('takes the earliest batches first, each up to its stock', () => {
    const { batches, short } = fefoBatchesFor(product, 5);
    expect(batches.map((b) => [b.batch_number, b.quantity])).toEqual([['EARLY', 3], ['LATE', 2]]);
    expect(short).toBe(0);
  });

  it('says how much the batches cannot cover', () => {
    expect(fefoBatchesFor(product, 20).short).toBe(7);
    expect(fefoBatchesFor({ id: 'p2' }, 2)).toEqual({ batches: [], short: 2 });
  });

  it('adds up in the cart through addCartBatches', () => {
    const { batches } = fefoBatchesFor(product, 4);
    const { items, rejected } = addCartBatches([], product, batches);
    expect(items.map((line) => [line.batch_number, line.quantity])).toEqual([['EARLY', 3], ['LATE', 1]]);
    expect(rejected).toEqual([]);
  });
});
