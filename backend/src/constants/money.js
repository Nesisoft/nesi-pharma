/**
 * Money rules, shared by the backend and the app (the app imports this file,
 * like permissions.js and features.js). No imports, so both sides can use it.
 *
 * Amounts are counted in pesewas (whole numbers, 100 to the cedi); cedis are
 * what people read and what the API's JSON carries. Until money is stored as
 * pesewas (ROADMAP 1.1) the database holds cedis, so the routes convert with
 * toPesewas / fromPesewas around these rules.
 *
 * Rounding is half away from zero on the decimal value everywhere (1.005 ->
 * 1.01, -2.345 -> -2.35), never banker's rounding. Spreading an amount over
 * lines (a discount, a refund) uses the largest remainder (allocate), so the
 * parts always add up to the whole.
 */

export const PESEWAS_PER_CEDI = 100;
// The largest amount a form accepts, in cedis
export const MAX_AMOUNT_CEDIS = 1_000_000_000;

// A cedi value read back from a float has binary noise (1.005 is
// 1.00499999999999989...): 12 significant digits keep every real amount and
// drop the noise
function clean(value) {
  return Number(Number(value).toPrecision(12));
}

/** Round a number to a whole number, half away from zero (2.5 -> 3, -2.5 -> -3) */
export function roundHalfAwayFromZero(value) {
  const number = clean(value);
  if (!Number.isFinite(number)) return NaN;
  return (Math.sign(number) * Math.round(Math.abs(number))) || 0;
}

/**
 * Cedis (a number, possibly with float noise) -> whole pesewas, rounded half
 * away from zero. Non-numeric input gives NaN.
 */
export function toPesewas(cedis) {
  const amount = Number(cedis);
  if (!Number.isFinite(amount)) return NaN;
  return roundHalfAwayFromZero(clean(amount * PESEWAS_PER_CEDI));
}

/** Whole pesewas -> cedis */
export function fromPesewas(pesewas) {
  return Number(pesewas) / PESEWAS_PER_CEDI;
}

/**
 * Round cedis to the pesewa (2 decimals), half away from zero. Non-numeric
 * input becomes 0.
 */
export function roundMoney(cedis) {
  const pesewas = toPesewas(cedis);
  return Number.isFinite(pesewas) ? fromPesewas(pesewas) || 0 : 0;
}

/** Integer division of pesewas, rounded half away from zero */
export function divRound(numerator, denominator) {
  const a = Number(numerator);
  const b = Number(denominator);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return NaN;
  const sign = Math.sign(a) * Math.sign(b);
  return (sign * Math.floor((2 * Math.abs(a) + Math.abs(b)) / (2 * Math.abs(b)))) || 0;
}

/**
 * A price in pesewas times a quantity, to the pesewa, half away from zero.
 * Whole pesewas make this exact where cedis were not (1.15 * 30 is
 * 34.4999... in floats, 115 * 30 is 3450), whatever the quantity.
 */
export function multiply(pesewas, quantity) {
  return roundHalfAwayFromZero(Number(pesewas) * Number(quantity));
}

/** percent % of an amount in pesewas (12.5 -> 12.5%), to the pesewa */
export function percentOf(pesewas, percent) {
  const basisPoints = roundHalfAwayFromZero(clean(Number(percent) * 100));
  return divRound(Number(pesewas) * basisPoints, 10000);
}

/**
 * part/whole of an amount in pesewas, to the pesewa (e.g. the refund for 2 of
 * 3 units). 0 when whole is 0.
 */
export function share(pesewas, part, whole) {
  if (!Number(whole)) return 0;
  return roundHalfAwayFromZero((Number(pesewas) * Number(part)) / Number(whole));
}

/**
 * Split a total in whole pesewas over weights (e.g. line totals in
 * pesewas), largest remainder first, so the parts add up to the total
 * exactly. Ties go to the larger weight, then to the earlier line. All-zero
 * weights split evenly. Worked out in exact integers (BigInt), the same as
 * migration 030 does in SQL, so both give the same parts.
 */
export function allocate(total, weights) {
  const amount = Math.round(Number(total) || 0);
  const list = weights.map((weight) => Math.max(0, Math.round(Number(weight) || 0)));
  if (list.length === 0) return [];
  const sumOfWeights = list.reduce((sum, weight) => sum + weight, 0);
  const basis = sumOfWeights > 0 ? list : list.map(() => 1);
  const basisSum = BigInt(sumOfWeights > 0 ? sumOfWeights : list.length);
  const sign = amount < 0 ? -1 : 1;
  const absolute = BigInt(Math.abs(amount));

  const parts = basis.map((weight, index) => {
    const product = absolute * BigInt(weight);
    return { index, weight, floor: Number(product / basisSum), remainder: product % basisSum };
  });
  let left = Math.abs(amount) - parts.reduce((sum, part) => sum + part.floor, 0);
  const order = [...parts].sort(
    (a, b) => (b.remainder > a.remainder ? 1 : b.remainder < a.remainder ? -1 : 0) || b.weight - a.weight || a.index - b.index
  );
  for (const part of order) {
    if (left <= 0) break;
    part.floor += 1;
    left -= 1;
  }
  return parts.map((part) => (sign * part.floor) || 0);
}

/** Add whole pesewas; throws if the total leaves the safe integer range */
export function sum(values) {
  let total = 0;
  for (const value of values) total += Number(value) || 0;
  if (!Number.isSafeInteger(total)) throw new RangeError('Money total out of range');
  return total;
}

/** A pesewa value read from a database (PostgreSQL returns bigint as text) */
export function fromDb(value) {
  if (value === null || value === undefined) return null;
  return Number(value);
}

// 1250050 -> "12,500.50" (pesewas, absolute)
function grouped(pesewas, separator) {
  const absolute = Math.abs(Math.trunc(pesewas));
  const cedis = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  return `${cedis}.${String(absolute % 100).padStart(2, '0')}`;
}

/** Pesewas -> "GHS 1,250.50" (the currency code from settings; GHS by default) */
export function formatMoney(pesewas, { currency = 'GHS' } = {}) {
  const value = Number(pesewas);
  if (!Number.isFinite(value)) return `${currency} 0.00`;
  return `${value < 0 ? '-' : ''}${currency} ${grouped(value, ',')}`;
}

/** Pesewas -> "1250.50", for exports and audit text */
export function formatPlain(pesewas) {
  const value = Number(pesewas);
  if (!Number.isFinite(value)) return '0.00';
  return `${value < 0 ? '-' : ''}${grouped(value, '')}`;
}

const CURRENCY_PREFIX = /^(GH\s?₵|GH\s?¢|GHS|GHC|₵)\s*/i;
const PLAIN_AMOUNT = /^-?\d+(\.\d+)?$/;
const GROUPED_AMOUNT = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/;

/**
 * Read an amount typed or sent in a request (a number, or text such as
 * "12.50", "GHS 1,250.50", "₵5"). Returns { value } in pesewas, or { error }
 * with a sentence for the user.
 *
 * options: allowZero (default true), allowNegative (default false),
 * max (cedis, default MAX_AMOUNT_CEDIS), label (default "The amount")
 */
export function parseMoney(input, { allowZero = true, allowNegative = false, max = MAX_AMOUNT_CEDIS, label = 'The amount' } = {}) {
  let number;
  if (typeof input === 'number') {
    number = input;
  } else if (typeof input === 'string') {
    let text = input.trim().replace(CURRENCY_PREFIX, '').trim();
    if (text.startsWith('-')) text = `-${text.slice(1).trim().replace(CURRENCY_PREFIX, '').trim()}`;
    if (GROUPED_AMOUNT.test(text)) text = text.replace(/,/g, '');
    if (!PLAIN_AMOUNT.test(text)) return { error: `${label} must be a number such as 12.50.` };
    number = Number(text);
  } else {
    return { error: `${label} must be a number such as 12.50.` };
  }
  if (!Number.isFinite(number)) return { error: `${label} must be a number such as 12.50.` };

  const pesewas = number * PESEWAS_PER_CEDI;
  if (Math.abs(pesewas - Math.round(pesewas)) > 1e-6) {
    return { error: `${label} can have at most 2 decimal places (whole pesewas).` };
  }
  const value = toPesewas(number);
  if (value < 0 && !allowNegative) return { error: `${label} can't be negative.` };
  if (value === 0 && !allowZero) return { error: `${label} must be more than 0.` };
  if (Math.abs(number) > max) return { error: `${label} is too large.` };
  return { value };
}
