/**
 * Money helpers for GHS amounts.
 *
 * Amounts are still plain numbers in cedis (see docs/ROADMAP.md 1.1), so every total,
 * change or tender check goes through these helpers instead of raw float arithmetic:
 * 1.10 * 3 is 3.3000000000000003 in JavaScript, which used to reject exact cash.
 */

/** Half a pesewa: two amounts closer than this are the same amount of money. */
export const MONEY_TOLERANCE = 0.005;

/**
 * Round to 2 decimal places (whole pesewas), half away from zero.
 * Non-numeric input becomes 0.
 */
export function roundMoney(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return 0;
    // toPrecision strips the binary noise first, so 1.005 rounds to 1.01, not 1.00
    const pesewas = Number((Math.abs(amount) * 100).toPrecision(12));
    return (Math.sign(amount) * Math.round(pesewas)) / 100 || 0;
}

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
