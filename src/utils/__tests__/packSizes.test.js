import { describe, it, expect } from 'vitest';
import { packPriceCedis, stockInPacks, packsProblem, unitOptions, lineUnitLabel, packBreakdown } from '../packSizes';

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

  it('offers the smallest unit and each pack', () => {
    expect(unitOptions(product)).toEqual([
      { value: '', label: 'Tablet' },
      { value: 'a', label: 'Strip (10)' },
      { value: 'b', label: 'Pack (100)' },
    ]);
    expect(lineUnitLabel({}, null)).toBe('Unit');
  });
});
