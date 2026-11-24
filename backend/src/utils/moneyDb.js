/**
 * Money between the database, the server's maths and the API.
 *
 * - The database stores money through toDb() and is read through fromDb()
 *   (one stored value) or fromDbSum() (an SQL sum or product of money).
 * - The server computes in pesewas: whole numbers, 100 to the cedi, with the
 *   rules of constants/money.js (multiply, percentOf, allocate...).
 * - The API's JSON carries cedis, as today: toApi() and rowToApi() turn
 *   pesewas, or stored rows, into cedis when a response is built, and
 *   request amounts are read with parseMoney() / toPesewas().
 *
 * STORED_IN says which unit the database holds. The whole server reads and
 * writes money through these functions, so the unit can change in one place.
 */
import { toPesewas, fromPesewas, roundHalfAwayFromZero } from '../constants/money.js';

// 'cedis' until migration 029 converts the money columns to whole pesewas
export const STORED_IN = 'cedis';

const STORED_CEDIS = STORED_IN === 'cedis';

function isBlank(value) {
  return value === null || value === undefined || value === '';
}

/**
 * A stored money value -> whole pesewas; null stays null. Anything that is
 * not a number reads as 0, as parseFloat(x) || 0 did.
 */
export function fromDb(value) {
  if (isBlank(value)) return null;
  const pesewas = STORED_CEDIS ? toPesewas(value) : roundHalfAwayFromZero(Number(value));
  return Number.isFinite(pesewas) ? pesewas : 0;
}

/** fromDb, with 0 for null (a missing amount counts as nothing) */
export function fromDbOr0(value) {
  return fromDb(value) ?? 0;
}

/**
 * The result of an SQL sum, product or ratio of money (SUM(total_amount),
 * SUM(cost_price * quantity)...) -> pesewas, NOT rounded: products with a
 * fractional quantity are rounded where the figure is shown. 0 for null.
 */
export function fromDbSum(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return STORED_CEDIS ? number * 100 : number;
}

/** Whole pesewas -> the value to store (null stays null) */
export function toDb(pesewas) {
  if (isBlank(pesewas)) return null;
  const whole = roundHalfAwayFromZero(Number(pesewas));
  return STORED_CEDIS ? fromPesewas(whole) : whole;
}

/**
 * Pesewas (whole, or a sum still to round) -> cedis for the API, rounded to
 * the pesewa half away from zero; null stays null.
 */
export function toApi(pesewas) {
  if (isBlank(pesewas)) return null;
  const whole = roundHalfAwayFromZero(Number(pesewas));
  return Number.isFinite(whole) ? fromPesewas(whole) || 0 : 0;
}

/**
 * A row read from the database with its money columns in cedis for the API.
 * columns: the money columns present in the row (aliases included).
 */
export function rowToApi(row, columns) {
  if (!row) return row;
  const result = { ...row };
  for (const column of columns) {
    if (column in result) result[column] = toApi(fromDb(result[column]));
  }
  return result;
}

/** rowToApi over a list of rows */
export function rowsToApi(rows, columns) {
  return rows.map((row) => rowToApi(row, columns));
}

/**
 * SQL for a running total kept in the database (supplier accounts): the
 * expression rounded to a stored whole pesewa. The parameters must be
 * stored values (toDb).
 */
export function moneySql(expression) {
  return STORED_CEDIS
    ? `ROUND(ROUND((${expression}) * 100, 6)) / 100.0`
    : `CAST(ROUND(${expression}) AS INTEGER)`;
}

/**
 * The money columns of each table, for rowToApi. Joined or aliased columns
 * are listed where they are read.
 */
export const MONEY_COLUMNS = Object.freeze({
  inventory: ['cost_price', 'selling_price'],
  customers: ['total_purchases'],
  sales: ['subtotal', 'discount_amount', 'tax_amount', 'total_amount', 'amount_tendered', 'change_amount', 'refund_total', 'net_amount'],
  sale_items: ['cost_price', 'unit_price', 'discount_amount', 'subtotal', 'refunded_amount'],
  sale_payments: ['amount'],
  returns: ['total_refund_amount'],
  return_items: ['unit_price', 'refund_amount'],
  purchase_orders: ['total_estimated_cost'],
  purchase_order_items: ['unit_cost'],
  goods_receipts: ['total_received_cost'],
  goods_receipt_items: ['unit_cost', 'selling_price'],
  supplier_invoices: ['subtotal', 'tax_amount', 'discount_amount', 'total_amount', 'amount_paid', 'balance_due'],
  supplier_invoice_items: ['unit_cost', 'line_total'],
  supplier_accounts: ['total_invoiced', 'total_paid', 'balance_due'],
  supplier_payments: ['amount'],
  cash_sessions: ['opening_balance', 'closing_balance', 'expected_balance', 'variance', 'cash_sales', 'cash_refunds'],
  held_carts: ['subtotal'],
});

/** A copy of obj with the listed keys turned from pesewas into cedis (toApi) */
export function moneyToApi(obj, keys) {
  if (!obj) return obj;
  const result = { ...obj };
  for (const key of keys) {
    if (key in result) result[key] = toApi(result[key]);
  }
  return result;
}
