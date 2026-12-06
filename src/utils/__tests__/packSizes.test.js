import { describe, it, expect } from 'vitest';
import {
  packPriceCedis,
  stockInPacks,
  packsProblem,
  unitOptions,
  lineUnitLabel,
  packBreakdown,
  changeInPacks,
  packsBiggestFirst,
  packCountTexts,
  quantityFromPackCounts,
  packRow,
  packsForApi,
  showsBranchPackPrices,
} from '../packSizes';

const product = {
  unit_of_measure: 'Tablet',
  packs: [
    { id: 'a', name: 'Strip', size: 10, selling_price: null },
    { id: 'b', name: 'Pack', size: 100, selling_price: 20 },
  ],
};

describe('pack sizes in the app', () => {
  it('prices a pack in cedis the way the server does', () => {
    expect(packPriceCedis(0.25, product.packs[0])).toBe(2.5);
    expect(packPriceCedis(0.25, product.packs[1])).toBe(20);
    // 1.15 x 30 in pesewas, never 34.4999...
    expect(packPriceCedis(1.15, { size: 30, selling_price: '' })).toBe(34.5);
    expect(packPriceCedis(0.25, null)).toBe(0.25);
  });

  it('prices a pack at this branch: its own price first, then the pharmacy\'s (2026-12-04)', () => {
    expect(packPriceCedis(0.25, { ...product.packs[1], branch_price: 22.5 })).toBe(22.5);
    expect(packPriceCedis(0.25, { ...product.packs[0], branch_price: 2.6 })).toBe(2.6);
    expect(packPriceCedis(0.25, { ...product.packs[1], branch_price: null })).toBe(20);
    expect(packPriceCedis(0.25, { ...product.packs[0], branch_price: '' })).toBe(2.5);
  });

  it('sends this branch\'s pack prices only when the form shows them', () => {
    const rows = [packRow({ id: 'b', name: 'Pack', size: 100, selling_price: 20, branch_price: 22.5 }), packRow({ name: 'Strip', size: 10 })];
    expect(rows.map((row) => [row.selling_price, row.branch_price])).toEqual([['20', '22.5'], ['', '']]);
    expect(packsForApi(rows).every((pack) => !('branch_price' in pack))).toBe(true);
    expect(packsForApi(rows, { withBranchPrices: true }).map((pack) => pack.branch_price)).toEqual(['22.5', null]);

    // Shown with more than one branch, or while a pack has one (to clear it)
    expect(showsBranchPackPrices(1, product.packs)).toBe(false);
    expect(showsBranchPackPrices(2, product.packs)).toBe(true);
    expect(showsBranchPackPrices(1, [{ ...product.packs[0], branch_price: 2.6 }])).toBe(true);
    expect(showsBranchPackPrices(0, undefined)).toBe(false);
  });

  it('shows stock in packs, biggest first', () => {
    expect(stockInPacks(253, product)).toBe('2 Pack + 5 Strip + 3 Tablet');
    expect(stockInPacks(200, product)).toBe('2 Pack');
    expect(stockInPacks(0, product)).toBe('0 Tablet');
    expect(stockInPacks(12, { unit_of_measure: 'Tablet', packs: [] })).toBeNull();
    expect(packBreakdown(7, product.packs)).toEqual({ packs: [], rest: 7 });
  });

  it('checks a list of packs like the server', () => {
    expect(packsProblem(product.packs, 'Tablet')).toBeNull();
    expect(packsProblem([{ name: 'Tablet', size: 10 }], 'tablet')).toMatch(/same name as the product's unit/);
    expect(packsProblem([{ name: 'Strip', size: 1 }], 'Tablet')).toMatch(/from 2/);
  });

  it('shows a change of stock in packs, with its sign', () => {
    expect(changeInPacks(-12, product)).toBe('-1 Strip + 2 Tablet');
    expect(changeInPacks(105, product)).toBe('+1 Pack + 5 Tablet');
    expect(changeInPacks(0, product)).toBeNull();
    expect(changeInPacks(null, product)).toBeNull();
    expect(changeInPacks(5, { unit_of_measure: 'Tablet', packs: [] })).toBeNull();
  });

  it('counts in packs plus loose units, biggest pack first, totalled in the smallest unit', () => {
    expect(packsBiggestFirst(product).map((pack) => pack.name)).toEqual(['Pack', 'Strip']);
    // Not counted: every box empty
    expect(packCountTexts(null, product)).toEqual({ b: '', a: '', rest: '' });
    expect(quantityFromPackCounts({ b: '', a: '', rest: '' }, product)).toBeNull();
    // A count saved before shows split into packs
    expect(packCountTexts(253, product)).toEqual({ b: '2', a: '5', rest: '3' });
    expect(packCountTexts(0, product)).toEqual({ b: '', a: '', rest: '0' });
    expect(packCountTexts(12.5, product)).toEqual({ b: '', a: '1', rest: '2.5' });
    // 3 Packs + 2 Strips + 5 = 325; an empty box counts 0
    expect(quantityFromPackCounts({ b: '3', a: '2', rest: '5' }, product)).toBe(325);
    expect(quantityFromPackCounts({ b: '1', a: '', rest: '' }, product)).toBe(100);
    expect(quantityFromPackCounts({ b: '', a: '', rest: '0' }, product)).toBe(0);
    expect(quantityFromPackCounts({ b: ' 2 ', a: '0', rest: '0.25' }, product)).toBe(200.25);
    // Packs are whole; nothing negative or text
    expect(quantityFromPackCounts({ b: '1.5', a: '', rest: '' }, product)).toBeUndefined();
    expect(quantityFromPackCounts({ b: '', a: '-1', rest: '' }, product)).toBeUndefined();
    expect(quantityFromPackCounts({ b: '', a: '', rest: 'ten' }, product)).toBeUndefined();
    expect(quantityFromPackCounts({ b: '', a: '', rest: '1.234' }, product)).toBeUndefined();
  });

  it('offers the smallest unit and each pack', () => {
    expect(unitOptions(product)).toEqual([
      { value: '', label: 'Tablet' },
      { value: 'a', label: 'Strip (10)' },
      { value: 'b', label: 'Pack (100)' },
    ]);
    expect(lineUnitLabel({}, null)).toBe('Unit');
  });
});
