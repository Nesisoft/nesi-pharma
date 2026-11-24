/**
 * Money helpers for GHS amounts.
 *
 * Amounts are still plain numbers in cedis (see docs/ROADMAP.md 1.1), so every total,
 * change or tender check goes through these helpers instead of raw float arithmetic:
 * 1.10 * 3 is 3.3000000000000003 in JavaScript, which used to reject exact cash.
 */

import { roundMoney, toPesewas, fromPesewas, percentOf, formatMoney, formatPlain, multiply, sum } from '../../backend/src/constants/money.js';

// The rules are shared with the backend (backend/src/constants/money.js):
// round to the pesewa, half away from zero (1.005 -> 1.01, -2.345 -> -2.35)
export { roundMoney };
export {
    toPesewas,
    fromPesewas,
    formatMoney,
    formatPlain,
    parseMoney,
    allocate,
    multiply,
    percentOf,
    sum,
} from '../../backend/src/constants/money.js';

/**
 * An amount in cedis (as the API sends it) for the screen: 'GHS 1,250.50',
 * '-GHS 5.00'; anything that isn't a number shows as 'GHS 0.00'. The one
 * money formatter of the app, receipts included.
 */
export function formatCurrency(amount, currency = 'GHS') {
    return formatMoney(toPesewas(amount), { currency });
}

/**
 * A unit price or cost (cedis, as typed) times a quantity, to the pesewa:
 * the cost is taken to the pesewa first, as the server stores it (purchase
 * orders, goods receipts, the till). In cedis.
 */
export function lineTotal(unitPrice, quantity) {
    const price = toPesewas(unitPrice);
    return Number.isFinite(price) ? fromPesewas(multiply(price, Number(quantity) || 0)) : 0;
}

/** Amounts in cedis (numbers or typed text; blanks count as 0) added up exactly */
export function addAmounts(values) {
    return fromPesewas(sum(values.map((value) => {
        const pesewas = toPesewas(value);
        return Number.isFinite(pesewas) ? pesewas : 0;
    })));
}

/** An amount in cedis as a plain number, for exports: '1250.50' ('' when there is none) */
export function formatAmount(amount) {
    if (amount === null || amount === undefined || amount === '') return '';
    const pesewas = toPesewas(amount);
    return Number.isFinite(pesewas) ? formatPlain(pesewas) : '';
}

/**
 * A price less a percentage, to the pesewa (the discount rounds half away
 * from zero): 12.50 less 30% is 8.75, 9.99 less 2.5% is 9.74.
 */
export function discountedPrice(price, percent) {
    const pesewas = toPesewas(price);
    if (!Number.isFinite(pesewas)) return 0;
    return fromPesewas(pesewas - percentOf(pesewas, percent));
}

/** Half a pesewa: two amounts closer than this are the same amount of money. */
export const MONEY_TOLERANCE = 0.005;

/** Compare two amounts to the pesewa: -1 if a < b, 0 if equal, 1 if a > b. */
export function compareMoney(a, b) {
    const diff = roundMoney(a) - roundMoney(b);
    if (Math.abs(diff) < MONEY_TOLERANCE) return 0;
    return diff < 0 ? -1 : 1;
}

/** Sum amounts (numbers or input strings; blanks count as 0) to the pesewa. */
export function sumMoney(values) {
    return roundMoney(values.reduce((sum, value) => sum + roundMoney(parseFloat(value) || 0), 0));
}

/**
 * Change due on a cash tender, or null when the tender is blank or doesn't cover the
 * total. Exact cash gives 0.
 */
export function changeDue(tendered, total) {
    const amount = parseFloat(tendered);
    if (!Number.isFinite(amount) || compareMoney(amount, total) < 0) return null;
    return Math.max(0, roundMoney(amount - roundMoney(total)));
}
