// The shared money rules (src/constants/money.js), used by the backend and the app
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  roundHalfAwayFromZero,
  toPesewas,
  fromPesewas,
  roundMoney,
  divRound,
  multiply,
  percentOf,
  share,
  allocate,
  sum,
  fromDb,
  formatMoney,
  formatPlain,
  parseMoney,
} from '../src/constants/money.js';

describe('Rounding to the pesewa', () => {
  it('rounds half away from zero, on the decimal value, every time', () => {
    // Values that Math.round(x * 100) / 100 gets wrong because of binary noise
    assert.equal(roundMoney(1.005), 1.01);
    assert.equal(roundMoney(2.675), 2.68);
    assert.equal(roundMoney(1.115), 1.12);
    assert.equal(roundMoney(8.345), 8.35);
    assert.equal(roundMoney(0.285), 0.29);
    // Negatives round away from zero too (refunds, variances)
    assert.equal(roundMoney(-1.005), -1.01);
    assert.equal(roundMoney(-2.345), -2.35);
    assert.equal(roundMoney(-0.004), 0);
    assert.ok(!Object.is(roundMoney(-0.004), -0), 'no negative zero');
    // Float noise from sums
    assert.equal(roundMoney(0.1 + 0.2), 0.3);
    assert.equal(roundMoney(1.1 * 3), 3.3);
    assert.equal(roundMoney('12.345'), 12.35);
    assert.equal(roundMoney('abc'), 0);
    assert.equal(roundMoney(undefined), 0);
  });

  it('every half pesewa from 0.005 to 99.995 rounds up', () => {
    for (let cents = 0; cents < 10000; cents += 1) {
      const value = Number(`${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}5`);
      assert.equal(toPesewas(value), cents + 1, `${value}`);
    }
  });

  it('converts between cedis and whole pesewas', () => {
    assert.equal(toPesewas(12.5), 1250);
    assert.equal(toPesewas(3.3000000000000003), 330);
    assert.equal(toPesewas(2.7755575615628914e-17), 0);
    assert.ok(Number.isNaN(toPesewas('abc')));
    assert.equal(fromPesewas(1250), 12.5);
    assert.equal(roundHalfAwayFromZero(2.5), 3);
    assert.equal(roundHalfAwayFromZero(-2.5), -3);
  });
});

describe('Arithmetic in pesewas', () => {
  it('divides with half-away-from-zero rounding', () => {
    assert.equal(divRound(10, 4), 3); // 2.5
    assert.equal(divRound(-10, 4), -3);
    assert.equal(divRound(9, 4), 2);
    assert.equal(divRound(10, -4), -3);
    assert.ok(Number.isNaN(divRound(1, 0)));
  });

  it('multiplies a price by a quantity without float error', () => {
    // 1.15 * 30 is 34.4999... in floats
    assert.equal(multiply(115, 30), 3450);
    assert.equal(multiply(333, 1.5), 500); // 4.995 -> 5.00
    assert.equal(multiply(110, 3), 330);
    // Any quantity, as stock moves by it
    assert.equal(multiply(1000, 0.333), 333);
    assert.equal(multiply(1001, 0.35), 350); // 350.35
    assert.equal(multiply(-115, 3), -345);
  });

  it('takes a percentage and a share to the pesewa', () => {
    assert.equal(percentOf(10000, 12.5), 1250);
    assert.equal(percentOf(999, 2.5), 25); // 24.975 -> 25
    assert.equal(share(1000, 1, 3), 333);
    assert.equal(share(1000, 2, 3), 667);
    assert.equal(share(1000, 1, 0), 0);
  });

  it('allocates so the parts add up to the total, largest remainder first', () => {
    // A 1.00 discount over three equal lines
    assert.deepEqual(allocate(100, [500, 500, 500]), [34, 33, 33]);
    // Ties go to the larger line
    assert.deepEqual(allocate(1, [100, 300]), [0, 1]);
    // Uneven weights
    const parts = allocate(1001, [1, 2, 3, 4]);
    assert.equal(parts.reduce((a, b) => a + b, 0), 1001);
    assert.deepEqual(parts, [100, 200, 300, 401]);
    // Negative totals and all-zero weights
    assert.deepEqual(allocate(-100, [1, 1, 1]), [-34, -33, -33]);
    assert.deepEqual(allocate(5, [0, 0]), [3, 2]);
    assert.deepEqual(allocate(5, []), []);
    // Exact for big amounts too: 10,000,000.00 over three lines
    const big = allocate(1000000000, [333333333, 333333333, 333333334]);
    assert.equal(big.reduce((a, b) => a + b, 0), 1000000000);
    assert.deepEqual(big, [333333333, 333333333, 333333334]);
    // A remainder of 0.9999997 is still a remainder, not a whole pesewa
    assert.deepEqual(allocate(2999999, [1, 2999999]), [1, 2999998]);
  });

  it('sums whole pesewas and reads database values', () => {
    assert.equal(sum([100, 250, '50']), 400);
    assert.throws(() => sum([Number.MAX_SAFE_INTEGER, 10]), RangeError);
    assert.equal(fromDb('12345'), 12345);
    assert.equal(fromDb(null), null);
  });
});

describe('Showing money', () => {
  it('formats with a currency code and thousands separators', () => {
    assert.equal(formatMoney(125050), 'GHS 1,250.50');
    assert.equal(formatMoney(5), 'GHS 0.05');
    assert.equal(formatMoney(-123456789), '-GHS 1,234,567.89');
    assert.equal(formatMoney(100, { currency: 'USD' }), 'USD 1.00');
    assert.equal(formatMoney(NaN), 'GHS 0.00');
  });

  it('writes plain numbers for exports and audit text', () => {
    assert.equal(formatPlain(125050), '1250.50');
    assert.equal(formatPlain(-5), '-0.05');
  });
});

describe('Reading an amount someone typed or sent', () => {
  it('accepts numbers and text with a currency or thousands separators', () => {
    assert.deepEqual(parseMoney(12.5), { value: 1250 });
    assert.deepEqual(parseMoney('12.50'), { value: 1250 });
    assert.deepEqual(parseMoney(' GHS 1,250.50 '), { value: 125050 });
    assert.deepEqual(parseMoney('GH₵5'), { value: 500 });
    assert.deepEqual(parseMoney('₵ 0.99'), { value: 99 });
    assert.deepEqual(parseMoney('0'), { value: 0 });
    // Float noise from arithmetic is not an extra decimal
    assert.deepEqual(parseMoney(1.1 * 3), { value: 330 });
  });

  it('refuses more than 2 decimals, text that is not a number, and decimal commas', () => {
    assert.match(parseMoney(12.345).error, /at most 2 decimal places/);
    assert.match(parseMoney('12.345').error, /at most 2 decimal places/);
    assert.match(parseMoney('12.5abc').error, /must be a number/);
    assert.match(parseMoney('12,50').error, /must be a number/);
    assert.match(parseMoney('').error, /must be a number/);
    assert.match(parseMoney(null).error, /must be a number/);
    assert.match(parseMoney(Infinity).error, /must be a number/);
  });

  it('applies the limits it is given, with the field name', () => {
    assert.match(parseMoney(-1).error, /can't be negative/);
    assert.deepEqual(parseMoney(-1, { allowNegative: true }), { value: -100 });
    assert.match(parseMoney(0, { allowZero: false, label: 'The selling price' }).error, /^The selling price must be more than 0/);
    assert.match(parseMoney(2000, { max: 1000 }).error, /too large/);
  });
});
