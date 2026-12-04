/**
 * Sales History (GET /sales, /sales/summary): which sales a user sees, the
 * receipt search and the status and payment filters.
 *
 * - Branch: the reports rule (reportScope): the user's own branch; only an
 *   admin may ask for another branch of the organization.
 * - Users without sales.view_all see only the sales they made, and their
 *   totals cover only those sales and the refunds they processed.
 * - Totals follow the reports rules (salesMetrics.js): gross by sale date,
 *   refunds by the day of the refund, tenders from sale_payments. They are
 *   given for windows of at most SUMMARY_MAX_DAYS days: a longer window
 *   would hold up the till while it is added up.
 */
import { hasPermission } from '../middleware/permissions.js';
import { ApiError, formatDocumentNumber } from '../utils/helpers.js';
import { escapeLike, queryText } from '../utils/listQuery.js';
import { likeSql, startsWithSql } from '../db/dialect.js';
import { whereInScope } from './reportAccess.js';
import { takingsTotals, paymentBreakdown } from './salesMetrics.js';

export const SALE_STATUSES = ['completed', 'partially_refunded', 'refunded'];
export const SUMMARY_MAX_DAYS = 92;

// Statuses compared like whereCounted() (databases imported through /sync
// may hold 'Completed' or 'partially refunded')
const NORMALISED_STATUS = "LOWER(REPLACE(REPLACE(TRIM(COALESCE(s.status, 'completed')), ' ', '_'), '-', '_'))";

export function whereSaleStatus(query, statuses) {
  if (!statuses?.length) return query;
  return query.whereRaw(`${NORMALISED_STATUS} IN (${statuses.map(() => '?').join(', ')})`, statuses);
}

/**
 * Who the user may see: { organizationId, branchId, createdBy, own }.
 * `own` is true when the user sees only their own sales.
 */
export function salesViewer(req, scope) {
  if (hasPermission(req, 'sales.view_all')) {
    const createdBy = queryText(req.query.created_by) || null;
    return { ...scope, createdBy, own: false };
  }
  return { ...scope, createdBy: req.user.id, own: true };
}

// Stored payment methods are free text ('Cash', 'mobile_money', 'MoMo', ...):
// compared lower-cased without spaces, dashes or underscores
const PAYMENT_METHOD_KEYS = {
  cash: ['cash'],
  card: ['card', 'creditcard', 'debitcard'],
  mobile_money: ['mobilemoney', 'momo'],
  bank_transfer: ['banktransfer', 'bank', 'transfer'],
  store_credit: ['storecredit'],
};
export const PAYMENT_METHOD_FILTERS = Object.keys(PAYMENT_METHOD_KEYS);

const methodKey = (column) => `LOWER(REPLACE(REPLACE(REPLACE(TRIM(COALESCE(${column}, '')), ' ', ''), '_', ''), '-', ''))`;

/**
 * Sales paid (at least partly) with a method. Sales from before every sale
 * had sale_payments rows fall back to the sale's own payment_method,
 * including the older 'Mixed (Cash, Card)' form of a split.
 */
export function wherePaymentMethod(db, query, method) {
  const keys = PAYMENT_METHOD_KEYS[method];
  if (!keys) {
    throw new ApiError(400, 'VALIDATION_ERROR', `Unknown payment_method "${method}". Use one of: ${PAYMENT_METHOD_FILTERS.join(', ')}.`);
  }
  const placeholders = keys.map(() => '?').join(', ');
  return query.where(function paidWith() {
    this.whereExists(function tender() {
      this.select(db.raw('1'))
        .from('sale_payments as sp')
        .whereRaw('sp.sale_id = s.id')
        .whereRaw(`${methodKey('sp.payment_method')} IN (${placeholders})`, keys);
    }).orWhere(function olderSale() {
      this.whereNotExists(function anyTender() {
        this.select(db.raw('1')).from('sale_payments as sp').whereRaw('sp.sale_id = s.id');
      }).where(function storedMethod() {
        this.whereRaw(`${methodKey('s.payment_method')} IN (${placeholders})`, keys);
        for (const key of keys) {
          this.orWhereRaw(likeSql(db, methodKey('s.payment_method')), [`mixed%${escapeLike(key)}%`]);
        }
      });
    });
  });
}

// With a branch's code (constants/branchCodes.js): SL-ACC-2026-0006
const FULL_NUMBER = /^[a-z]{1,6}-(?:[a-z][a-z0-9]{1,4}-)?\d{4}-\d{1,9}$/i; // SL-2026-0006 (or SL-2026-6), SL-ACC-2026-0006
const NUMBER_START = /^[a-z]{1,6}-(?:\d{4}|[a-z][a-z0-9]{1,4}(?:-\d{4})?)-?$/i; // SL-2026 or SL-2026-, SL-ACC, SL-ACC-2026
const DIGITS = /^\d{1,9}$/; // 6, 0006, or part of a phone number

// A whole receipt number as typed and as printed (upper case, at least four
// digits: SL-2026-6 is SL-2026-0006, sl-acc-2026-6 is SL-ACC-2026-0006)
function receiptNumberForms(text) {
  const parts = text.split('-');
  const number = parts.pop();
  const head = parts.join('-').toUpperCase();
  return [...new Set([`${head}-${number.padStart(4, '0')}`, `${head}-${number}`, text])];
}

/**
 * Receipt and customer search. Every branch of it can use an index, so it
 * works over all dates without reading every sale:
 * - a whole receipt number (SL-2026-0006, or SL-2026-6, or with the
 *   branch's code SL-ACC-2026-0006): that number;
 * - a prefix and year (SL-2026), or with a code (SL-ACC, SL-ACC-2026): those
 *   numbers;
 * - digits only (6 or 0006): sale number 6 of each year (and code) the branch
 *   has numbered sales in, and customers whose phone contains the digits;
 * - anything else: customers whose name or phone contains it.
 * The query must not offer SQLite the branch or user columns as an index
 * while searching (see salesListQuery in routes/sales.js), or it walks every
 * sale of the branch instead.
 *
 * Returns a function that adds the search to a sales query (alias s), or
 * null for no search. (Not the query itself: a knex query is a thenable, so
 * an async function returning one would run it.)
 */
export async function saleSearch(db, term, scope) {
  const text = queryText(term);
  if (!text) return null;

  const customers = (pattern, columns) =>
    function matchingCustomers() {
      this.select('c2.id').from('customers as c2').where('c2.organization_id', scope.organizationId);
      this.where(function anyColumn() {
        for (const column of columns) this.orWhereRaw(likeSql(db, column), [pattern]);
      });
    };
  const contains = `%${escapeLike(text)}%`;

  let receiptNumbers = [];
  if (DIGITS.test(text)) {
    receiptNumbers = (await saleNumberSeries(db, scope)).map(({ year, code }) =>
      formatDocumentNumber('sale', year, Number(text), code)
    );
  }

  return (query) => query.where(function receiptOrCustomer() {
    if (FULL_NUMBER.test(text)) {
      this.orWhereIn('s.sale_number', receiptNumberForms(text));
    } else if (NUMBER_START.test(text)) {
      // Case-sensitive, so the number's index can be read
      const prefix = startsWithSql(db, 's.sale_number', text.toUpperCase());
      this.orWhereRaw(prefix.sql, prefix.bindings);
    }
    if (receiptNumbers.length > 0) {
      this.orWhereIn('s.sale_number', receiptNumbers);
    }
    if (DIGITS.test(text)) {
      this.orWhereIn('s.customer_id', customers(contains, ['c2.phone']));
    } else if (!FULL_NUMBER.test(text)) {
      this.orWhereIn('s.customer_id', customers(contains, ['c2.full_name', 'c2.phone']));
    }
  });
}

// The sale number series the scope's branches have numbered sales in, from
// their counters ('sale', or 'sale:ACC' with a branch code), as
// { year, code }, and the same series this year
async function saleNumberSeries(db, scope) {
  const coded = startsWithSql(db, 'document_type', 'sale:');
  const query = db('document_counters')
    .where(function saleCounters() {
      this.where('document_type', 'sale').orWhereRaw(coded.sql, coded.bindings);
    })
    .distinct('document_type', 'year');
  whereInScope(query, scope, 'scope_id');
  const series = new Map();
  const add = (year, code) => series.set(`${year}:${code || ''}`, { year, code });
  for (const row of await query) {
    const year = Number(row.year);
    if (Number.isInteger(year)) add(year, String(row.document_type).split(':')[1] || null);
  }
  const thisYear = new Date().getFullYear();
  for (const { code } of [...series.values()]) add(thisYear, code);
  add(thisYear, null);
  return [...series.values()];
}

/**
 * The Sales History cards for a window (at most SUMMARY_MAX_DAYS days):
 * gross sales, refunds by refund day, net, transactions and the takings
 * per payment method.
 */
export async function salesSummary(db, viewer, window) {
  const scope = {
    organizationId: viewer.organizationId,
    branchId: viewer.branchId,
    createdBy: viewer.createdBy || null,
    processedBy: viewer.createdBy || null,
  };
  const totals = await takingsTotals(db, scope, window);
  const payments = await paymentBreakdown(db, scope, window);
  return { ...totals, payments };
}
