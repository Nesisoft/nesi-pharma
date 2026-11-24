import { describe, it, expect } from 'vitest';
import { roundMoney, compareMoney, sumMoney, changeDue, discountedPrice, formatCurrency, formatAmount, lineTotal, addAmounts, MONEY_TOLERANCE } from '../money';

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

describe('discountedPrice', () => {
  it('takes a percentage off to the pesewa, the discount rounding half away from zero', () => {
    expect(discountedPrice(12.5, 30)).toBe(8.75);
    // 2.5% of 9.99 is 0.24975: the discount is 0.25
    expect(discountedPrice(9.99, 2.5)).toBe(9.74);
    // 1.15 less 50%: 0.575 off rounds to 0.58
    expect(discountedPrice(1.15, 50)).toBe(0.57);
    expect(discountedPrice('20.00', 0)).toBe(20);
    expect(discountedPrice('abc', 10)).toBe(0);
  });

  it('never gives more than 2 decimals, so the server accepts it', () => {
    for (let percent = 1; percent <= 90; percent += 1) {
      const price = discountedPrice(13.37, percent);
      expect(Math.round(price * 100) / 100).toBe(price);
    }
  });
});

describe('formatCurrency (the one money formatter)', () => {
  it('shows cedis with thousands separators and 2 decimals', () => {
    expect(formatCurrency(1250.5)).toBe('GHS 1,250.50');
    expect(formatCurrency('12.5')).toBe('GHS 12.50');
    expect(formatCurrency(1234567.891)).toBe('GHS 1,234,567.89');
    expect(formatCurrency(-5)).toBe('-GHS 5.00');
    expect(formatCurrency(3.3000000000000003)).toBe('GHS 3.30');
    expect(formatCurrency(1.005)).toBe('GHS 1.01');
  });

  it('shows nothing that is not a number as GHS 0.00', () => {
    expect(formatCurrency(null)).toBe('GHS 0.00');
    expect(formatCurrency(undefined)).toBe('GHS 0.00');
    expect(formatCurrency('abc')).toBe('GHS 0.00');
  });
});

describe('formatAmount (exports)', () => {
  it('writes plain amounts', () => {
    expect(formatAmount(1250.5)).toBe('1250.50');
    expect(formatAmount(-0.5)).toBe('-0.50');
    expect(formatAmount(null)).toBe('');
    expect(formatAmount('abc')).toBe('');
  });
});

describe('lineTotal and addAmounts (the server rules for forms)', () => {
  it('takes the unit cost to the pesewa, then times the quantity', () => {
    expect(lineTotal(1.15, 30)).toBe(34.5);
    expect(lineTotal('0.125', 1000)).toBe(130); // 0.13 x 1000, as stored
    expect(lineTotal('', 3)).toBe(0);
  });

  it('adds amounts exactly, blanks as 0', () => {
    expect(addAmounts([0.1, 0.2])).toBe(0.3);
    expect(addAmounts(['1.10', '', 2.2, -0.3])).toBe(3);
  });
});
