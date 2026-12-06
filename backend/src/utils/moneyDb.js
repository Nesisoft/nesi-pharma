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
import { isSqlite } from '../db/dialect.js';

// 'pesewas' since migration 029 converted the money columns (before it: 'cedis')
export const STORED_IN = 'pesewas';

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
    : `CAST(ROUND(${expression}) AS BIGINT)`;
}

/**
 * The money columns of each table, for rowToApi. Joined or aliased columns
 * are listed where they are read.
 */
export const MONEY_COLUMNS = Object.freeze({
  inventory: ['cost_price', 'selling_price'],
  customers: ['total_purchases'],
  sales: ['subtotal', 'discount_amount', 'tax_amount', 'total_amount', 'amount_tendered', 'change_amount', 'refund_total', 'net_amount'],
  sale_items: ['cost_price', 'unit_price', 'discount_amount', 'subtotal', 'refunded_amount', 'paid_amount'],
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
  cash_sessions: ['opening_balance', 'closing_balance', 'expected_balance', 'variance', 'cash_sales', 'cash_refunds', 'pay_ins', 'pay_outs'],
  cash_movements: ['amount'],
  approvals: ['amount'],
  supplier_returns: ['total_credit', 'credit_applied'],
  supplier_return_items: ['unit_cost', 'line_total'],
  expenses: ['amount'],
  customer_credits: ['amount'],
  held_carts: ['subtotal'],
  product_packs: ['selling_price'],
  branch_pack_prices: ['selling_price'],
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

// The migration that converted money to whole pesewas, and its marker
export const PESEWAS_MIGRATION = '029_store_money_as_pesewas.js';
const MONEY_UNIT_KEY = 'money_unit';

/**
 * The whole-pesewa triggers (the same as migration 029 creates): an insert
 * or an update of a money column that is not a whole number is refused with
 * MONEY_NOT_PESEWAS. IF NOT EXISTS, so they can be created again at will.
 */
export function moneyGuardStatements(columnsByTable = MONEY_COLUMNS) {
  return Object.entries(columnsByTable).flatMap(([table, columns]) => {
    const notWhole = columns
      .map((column) => `(NEW.${column} IS NOT NULL AND (typeof(NEW.${column}) NOT IN ('integer', 'real') OR NEW.${column} <> ROUND(NEW.${column})))`)
      .join(' OR ');
    const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
    return [
      `CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_${table}_insert BEFORE INSERT ON ${table} ${body}`,
      `CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_${table}_update BEFORE UPDATE OF ${columns.join(', ')} ON ${table} ${body}`,
    ];
  });
}

/**
 * After the migrations (at start-up and after a restore): a database that
 * has migration 029 must hold pesewas (its marker), and gets back any guard
 * trigger a later table rebuild dropped. Throws MONEY_UNIT_UNKNOWN when the
 * marker is missing, rather than read cedis as pesewas.
 */
export async function checkMoneyStorage(db) {
  // PostgreSQL starts in pesewas (its baseline), its money columns bigint
  const sqlite = isSqlite(db);
  const converted = sqlite ? await db('knex_migrations').where('name', PESEWAS_MIGRATION).first('id') : true;
  if (!converted) return { converted: false };
  const marker = (await db.schema.hasTable('database_info'))
    ? await db('database_info').where('key', MONEY_UNIT_KEY).first('value')
    : null;
  if (marker?.value !== 'pesewas') {
    const error = new Error(
      'This database says it was updated for this version, but the record of its money amounts is missing, so they could be read wrongly. ' +
        'Restore a backup in Settings > Backup & Restore, or contact Adurofie support.'
    );
    error.code = 'MONEY_UNIT_UNKNOWN';
    throw error;
  }
  if (sqlite) {
    for (const statement of moneyGuardStatements()) await db.raw(statement);
  }
  return { converted: true };
}
