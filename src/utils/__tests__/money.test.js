import { describe, it, expect } from 'vitest';
import { roundMoney, compareMoney, sumMoney, changeDue, MONEY_TOLERANCE } from '../money';

describe('roundMoney', () => {
  it('removes float noise from totals', () => {
    expect(1.1 * 3).not.toBe(3.3);
    expect(roundMoney(1.1 * 3)).toBe(3.3);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
  });

  it('rounds half a pesewa away from zero', () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(2.675)).toBe(2.68);
    expect(roundMoney(1.004)).toBe(1);
    expect(roundMoney(-1.005)).toBe(-1.01);
  });

  it('accepts numeric strings and turns junk into 0', () => {
    expect(roundMoney('12.345')).toBe(12.35);
    expect(roundMoney('')).toBe(0);
    expect(roundMoney('abc')).toBe(0);
    expect(roundMoney(undefined)).toBe(0);
    expect(roundMoney(NaN)).toBe(0);
    expect(roundMoney(Infinity)).toBe(0);
  });

  it('never returns negative zero', () => {
    expect(Object.is(roundMoney(-0.0001), 0)).toBe(true);
  });
});

describe('compareMoney', () => {
  it('treats amounts within half a pesewa as equal', () => {
    expect(MONEY_TOLERANCE).toBe(0.005);
    expect(compareMoney(3.3, 1.1 * 3)).toBe(0);
    expect(compareMoney(10, 10.001)).toBe(0);
  });

  it('orders amounts a pesewa or more apart', () => {
    expect(compareMoney(3.29, 3.3)).toBe(-1);
    expect(compareMoney(3.31, 3.3)).toBe(1);
  });
});

describe('sumMoney', () => {
  it('sums split amounts typed as strings, blanks as 0', () => {
    expect(sumMoney(['1.10', '2.20', ''])).toBe(3.3);
    expect(sumMoney([0.1, 0.2])).toBe(0.3);
    expect(sumMoney([])).toBe(0);
  });
});

describe('changeDue', () => {
  it('accepts exact cash for a total with float noise (1.10 x 3)', () => {
    const total = 1.1 * 3;
    expect(changeDue('3.30', total)).toBe(0);
    expect(changeDue(3.3, total)).toBe(0);
  });

  it('returns the change to the pesewa', () => {
    expect(changeDue('5', 3.3)).toBe(1.7);
    expect(changeDue('20', 19.99)).toBe(0.01);
    expect(changeDue('100', 0.1 + 0.2)).toBe(99.7);
  });

  it('returns null when the tender is short or blank', () => {
    expect(changeDue('3.29', 3.3)).toBeNull();
    expect(changeDue('', 3.3)).toBeNull();
    expect(changeDue(undefined, 3.3)).toBeNull();
    expect(changeDue('abc', 3.3)).toBeNull();
  });
});
