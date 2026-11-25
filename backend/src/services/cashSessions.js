/**
 * Cash sessions (tills): which sales and refunds go through a till, and how
 * much cash its drawer should hold.
 *
 * A cash session is a till's drawer, from the opening count to the closing
 * count. The rules (owner's decision):
 * - A sale or refund belongs to the till's open session when it is saved
 *   (sales.cash_session_id, returns.cash_session_id): the user's own open
 *   session in the branch if they have one, otherwise the most recently
 *   opened session in the branch. So a refund paid out by a pharmacist at a
 *   cashier's till comes out of the cashier's drawer.
 * - Without the "Require cash session" rule (services/runtimeSettings.js) a
 *   sale or refund is never refused because no session is open; it just
 *   isn't in any session (cash-up says how many such cash sales and cash
 *   refunds there were today). With the rule, a sale needs the seller's own
 *   open session and a refund that pays out cash needs an open session in
 *   the branch.
 * - Sales and refunds saved before migration 025 have no link. For them the
 *   old rule still applies: same branch, made or processed by the session's
 *   user while the session was open.
 *
 * Expected cash = opening float + cash taken - cash refunded + pay-ins -
 * pay-outs (cash_movements, migration 034: cash put into or taken out of the
 * drawer for other reasons, recorded with cash_sessions.pay_in_out). The
 * preview and the close both use computeSessionCash(), so the figure shown
 * before closing is the one saved.
 * Every amount here is in pesewas (utils/moneyDb.js); the routes send cedis
 * (CASH_MONEY, SUMMARY_MONEY).
 */
import { roundHalfAwayFromZero } from '../constants/money.js';
import { fromDbOr0, fromDbSum } from '../utils/moneyDb.js';

const round = (pesewas) => roundHalfAwayFromZero(pesewas) || 0;

// The money keys of computeSessionCash() / storedSessionCash() and of
// summarizeClosedSessions(), for moneyToApi
export const CASH_MONEY = ['openingBalance', 'cashSales', 'cashRefunds', 'payIns', 'payOuts', 'expectedBalance'];
export const SUMMARY_MONEY = ['totalCashHandled', 'netVariance', 'totalShort', 'totalOver', 'averageVariance'];

// Sales that took money. A refunded sale still took its cash; the refund is
// counted separately when it is paid out
export const COUNTED_SALE_STATUSES = ['completed', 'partially_refunded', 'refunded'];

// How a refund is paid. original_method pays back the way the sale was paid:
// its cash part comes out of the drawer
export const REFUND_METHODS = ['cash', 'original_method', 'store_credit'];

const STATUS_FILTER = `LOWER(s.status) IN (${COUNTED_SALE_STATUSES.map(() => '?').join(', ')})`;

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * The refund method in a request: cash when none is given, null when it
 * isn't one of REFUND_METHODS
 */
export function normalizeRefundMethod(value) {
  if (value === undefined || value === null || value === '') return 'cash';
  if (typeof value !== 'string') return null;
  const method = value.trim().toLowerCase();
  return REFUND_METHODS.includes(method) ? method : null;
}

/**
 * The open session a sale or refund in this branch goes into: the user's
 * own open session if they have one, otherwise the most recently opened one
 * in the branch, otherwise null. Call it with the transaction (trx) of the
 * sale or refund.
 */
export async function findTillSession(trx, branchId, userId) {
  if (!branchId) return null;
  const newestFirst = (query) =>
    query.orderBy('opened_at', 'desc').orderBy('created_at', 'desc').orderBy('id', 'desc').first('id');

  const own = await newestFirst(
    trx('cash_sessions').where({ branch_id: branchId, user_id: userId, status: 'open' })
  );
  if (own) return own.id;

  const anyOpen = await newestFirst(trx('cash_sessions').where({ branch_id: branchId, status: 'open' }));
  return anyOpen ? anyOpen.id : null;
}

// The columns cashPaidOnSale() needs, for a query on "sales as s"
function saleCashColumns(knex) {
  return [
    's.total_amount',
    's.payment_method',
    's.amount_tendered',
    knex.raw('(SELECT COUNT(*) FROM sale_payments sp WHERE sp.sale_id = s.id) AS tender_count'),
    knex.raw(
      "(SELECT COALESCE(SUM(sp.amount), 0) FROM sale_payments sp WHERE sp.sale_id = s.id AND LOWER(TRIM(sp.payment_method)) = 'cash') AS cash_paid"
    ),
  ];
}

/**
 * The cash part of a sale. Sales record one sale_payments row per tender.
 * Older sales have none: a 'Cash' sale was all cash, and for a split payment
 * the old till saved the cash part as amount_tendered.
 */
export function cashPaidOnSale(sale) {
  const total = fromDbOr0(sale.total_amount);
  if (toNumber(sale.tender_count) > 0) return round(fromDbSum(sale.cash_paid));
  const method = String(sale.payment_method || '').trim().toLowerCase();
  if (method === 'cash') return total;
  if (method.startsWith('mixed') && method.includes('cash')) {
    return Math.min(Math.max(fromDbOr0(sale.amount_tendered), 0), total);
  }
  return 0;
}

/**
 * The part of a refund of `amount` that goes back to one tender of the sale
 * (`paid` of its `saleTotal`), when the sale had refunded `before` already;
 * all in pesewas. Worked out on the sale's refunds so far, so the parts of
 * a sale refunded in several goes add up to the tender: 1.00 of a 3.00 sale
 * comes back as 0.33 + 0.33 + 0.34, not 0.99. original_method refunds use it
 * for the cash part (cash-up) and the store credit part (services/storeCredit.js).
 */
export function tenderShareOfRefund({ amount, saleTotal, paid, before }) {
  if (saleTotal <= 0 || paid <= 0) return 0;
  const shareOf = (refunded) => round(paid * Math.min(refunded / saleTotal, 1));
  return shareOf(Math.max(before, 0) + amount) - shareOf(Math.max(before, 0));
}

// The cash a refund of amount pays out, all in pesewas (see cashPaidOutOnRefund)
function cashOfRefund({ amount, method, saleTotal, cash, before }) {
  if (method === 'cash') return amount;
  if (method === 'original_method') return tenderShareOfRefund({ amount, saleTotal, paid: cash, before });
  return 0;
}

/**
 * The cash a refund paid out: all of a cash refund, the cash share of the
 * sale for original_method, nothing for store credit.
 *
 * For original_method the cash share is worked out on the sale's refunds so
 * far (refunded_before: the sale's earlier refunds, in any way and at any
 * till), so the parts of a sale refunded in several goes add up to its cash:
 * 1.00 cash of a 3.00 sale comes back as 0.33 + 0.33 + 0.34, not 0.99.
 */
export function cashPaidOutOnRefund(refund) {
  const method = String(refund.refund_method || '').trim().toLowerCase();
  return cashOfRefund({
    amount: fromDbOr0(refund.total_refund_amount),
    method,
    saleTotal: fromDbOr0(refund.total_amount),
    cash: method === 'original_method' ? cashPaidOnSale(refund) : 0,
    before: round(fromDbSum(refund.refunded_before)),
  });
}

// What the sale of a refund (on "returns as r") had refunded before it.
// Refunds are put in order by date, then id, so every refund of a sale has
// its own place even when two share a time.
function refundedBeforeColumn(knex) {
  return knex.raw(
    `(SELECT COALESCE(SUM(r2.total_refund_amount), 0) FROM returns r2
      WHERE r2.sale_id = r.sale_id
        AND (r2.return_date < r.return_date OR (r2.return_date = r.return_date AND r2.id < r.id))) AS refunded_before`
  );
}

// Linked to the session, or (saved before links existed) by the session's
// user in its branch while it was open
function inSession(query, session, { link, userColumn, dateColumn, branchColumn }) {
  return query.where(function () {
    this.where(link, session.id).orWhere(function () {
      this.whereNull(link)
        .where(branchColumn, session.branch_id)
        .where(userColumn, session.user_id)
        .where(dateColumn, '>=', session.opened_at);
      if (session.closed_at) this.where(dateColumn, '<=', session.closed_at);
    });
  });
}

/** The pay-ins and pay-outs of a session (pesewas) */
export async function sessionMovements(db, sessionId) {
  const rows = await db('cash_movements')
    .where('cash_session_id', sessionId)
    .select('direction', db.raw('SUM(amount) AS total'), db.raw('COUNT(*) AS n'))
    .groupBy('direction');
  const of = (direction) => rows.find((row) => row.direction === direction);
  return {
    payIns: fromDbSum(of('in')?.total),
    payOuts: fromDbSum(of('out')?.total),
    movementCount: rows.reduce((total, row) => total + (Number(row.n) || 0), 0),
  };
}

/**
 * The cash a session's drawer should hold. db is the knex instance, or the
 * transaction when called inside one (the close).
 */
export async function computeSessionCash(db, session) {
  const sales = await inSession(db('sales as s'), session, {
    link: 's.cash_session_id',
    userColumn: 's.created_by',
    dateColumn: 's.sale_date',
    branchColumn: 's.branch_id',
  })
    .whereRaw(STATUS_FILTER, COUNTED_SALE_STATUSES)
    .select('s.id', ...saleCashColumns(db));

  const refunds = await inSession(db('returns as r').leftJoin('sales as s', 'r.sale_id', 's.id'), session, {
    link: 'r.cash_session_id',
    userColumn: 'r.processed_by',
    dateColumn: 'r.return_date',
    branchColumn: 'r.branch_id',
  }).select('r.id', 'r.total_refund_amount', 'r.refund_method', refundedBeforeColumn(db), ...saleCashColumns(db));

  let cashSales = 0;
  let transactionCount = 0;
  for (const sale of sales) {
    const cash = cashPaidOnSale(sale);
    if (cash > 0) {
      cashSales += cash;
      transactionCount += 1;
    }
  }

  let cashRefunds = 0;
  let refundCount = 0;
  for (const refund of refunds) {
    const cash = cashPaidOutOnRefund(refund);
    if (cash > 0) {
      cashRefunds += cash;
      refundCount += 1;
    }
  }

  const { payIns, payOuts, movementCount } = await sessionMovements(db, session.id);
  const openingBalance = fromDbOr0(session.opening_balance);

  return {
    openingBalance,
    cashSales,
    cashRefunds,
    payIns,
    payOuts,
    expectedBalance: openingBalance + cashSales - cashRefunds + payIns - payOuts,
    movementCount,
    // Sales and refunds that moved cash; salesCount is every sale in the session
    transactionCount,
    refundCount,
    salesCount: sales.length,
  };
}

/**
 * The figures saved when a session was closed, in computeSessionCash()'s
 * shape. Closed sessions keep what was saved, also those closed by older
 * versions with their own rule.
 */
export function storedSessionCash(session) {
  return {
    openingBalance: fromDbOr0(session.opening_balance),
    cashSales: fromDbOr0(session.cash_sales),
    cashRefunds: fromDbOr0(session.cash_refunds),
    // Tills closed before 1.5.0 had none
    payIns: fromDbOr0(session.pay_ins),
    payOuts: fromDbOr0(session.pay_outs),
    expectedBalance:
      session.expected_balance === null || session.expected_balance === undefined
        ? null
        : fromDbOr0(session.expected_balance),
    transactionCount: toNumber(session.transaction_count),
    refundCount: toNumber(session.refund_count),
    salesCount: null,
  };
}

/**
 * Cash sales in a branch between from and to (ISO times) that are in no
 * session: no link, and not found by the old rule either. Only userId's
 * sales when userId is given.
 */
export async function cashSalesOutsideSessions(db, { branchId, userId = null, from, to }) {
  let query = db('sales as s')
    .whereNull('s.cash_session_id')
    .where('s.branch_id', branchId)
    .where('s.sale_date', '>=', from)
    .where('s.sale_date', '<', to)
    .whereRaw(STATUS_FILTER, COUNTED_SALE_STATUSES)
    .whereNotExists(function () {
      this.select(db.raw('1'))
        .from('cash_sessions as cs')
        .whereRaw('cs.branch_id = s.branch_id')
        .whereRaw('cs.user_id = s.created_by')
        .whereRaw('cs.opened_at <= s.sale_date')
        .where(function () {
          this.whereNull('cs.closed_at').orWhereRaw('cs.closed_at >= s.sale_date');
        });
    })
    .select('s.id', ...saleCashColumns(db));
  if (userId) query = query.where('s.created_by', userId);

  let count = 0;
  let cashTotal = 0;
  for (const sale of await query) {
    const cash = cashPaidOnSale(sale);
    if (cash > 0) {
      count += 1;
      cashTotal += cash;
    }
  }
  return { count, cashTotal };
}

/**
 * Refunds in a branch between from and to (ISO times) that paid out cash
 * while no session was open, so no cash-up takes them off a drawer: no link,
 * and not found by the old rule either (the refunder's own session in the
 * branch while it was open). Only userId's refunds when userId is given.
 * Store credit, and original_method on a sale paid without cash, pay out
 * no cash and are not counted.
 */
export async function refundsOutsideSessions(db, { branchId, userId = null, from, to }) {
  let query = db('returns as r')
    .leftJoin('sales as s', 'r.sale_id', 's.id')
    .whereNull('r.cash_session_id')
    .where('r.branch_id', branchId)
    .where('r.return_date', '>=', from)
    .where('r.return_date', '<', to)
    .whereNotExists(function () {
      this.select(db.raw('1'))
        .from('cash_sessions as cs')
        .whereRaw('cs.branch_id = r.branch_id')
        .whereRaw('cs.user_id = r.processed_by')
        .whereRaw('cs.opened_at <= r.return_date')
        .where(function () {
          this.whereNull('cs.closed_at').orWhereRaw('cs.closed_at >= r.return_date');
        });
    })
    .select('r.id', 'r.total_refund_amount', 'r.refund_method', refundedBeforeColumn(db), ...saleCashColumns(db));
  if (userId) query = query.where('r.processed_by', userId);

  let count = 0;
  let cashTotal = 0;
  for (const refund of await query) {
    const cash = cashPaidOutOnRefund(refund);
    if (cash > 0) {
      count += 1;
      cashTotal += cash;
    }
  }
  return { count, cashTotal };
}

/**
 * The cash part of a sale (for refunds): { totalAmount, cashPaid,
 * refundedSoFar }, or null when there is no such sale. Call it with the
 * transaction (trx) inside one.
 */
export async function saleCashForRefund(knex, saleId) {
  const sale = await knex('sales as s')
    .where('s.id', saleId)
    .first('s.id', 's.refund_total', ...saleCashColumns(knex));
  if (!sale) return null;
  return {
    sale,
    totalAmount: fromDbOr0(sale.total_amount),
    cashPaid: cashPaidOnSale(sale),
    refundedSoFar: fromDbOr0(sale.refund_total),
  };
}

/**
 * The cash a refund of `amount` (pesewas) by `method` would pay out on the
 * sale whose saleCashForRefund() is `saleCash` (the same rule as cash-up)
 */
export function refundCashPaidOut(saleCash, { amount, method }) {
  if (!saleCash) return 0;
  return cashOfRefund({
    amount,
    method,
    saleTotal: saleCash.totalAmount,
    cash: saleCash.cashPaid,
    before: saleCash.refundedSoFar,
  });
}

/**
 * Totals over closed sessions for the cash-up page. Differences are signed:
 * negative = short, positive = over. Sessions closed without a recorded
 * difference (possible in older versions) count only in totalSessions and
 * totalCashHandled.
 */
export function summarizeClosedSessions(sessions) {
  let cashHandled = 0;
  let net = 0;
  let short = 0;
  let over = 0;
  let sessionsShort = 0;
  let sessionsOver = 0;
  let balanced = 0;
  let withFigures = 0;

  for (const session of sessions) {
    cashHandled += fromDbOr0(session.cash_sales);
    if (session.variance === null || session.variance === undefined) continue;
    const raw = Number(session.variance);
    if (!Number.isFinite(raw)) continue;
    withFigures += 1;
    const variance = fromDbOr0(raw);
    net += variance;
    if (variance < 0) {
      short -= variance;
      sessionsShort += 1;
    } else if (variance > 0) {
      over += variance;
      sessionsOver += 1;
    } else {
      balanced += 1;
    }
  }

  return {
    totalSessions: sessions.length,
    totalCashHandled: cashHandled,
    netVariance: net,
    totalShort: short,
    totalOver: over,
    sessionsShort,
    sessionsOver,
    sessionsWithVariance: sessionsShort + sessionsOver,
    // The average size of a difference, short or over
    averageVariance: withFigures > 0 ? round((short + over) / withFigures) : 0,
    // Share of sessions that balanced exactly; null when there is none to rate
    accuracyRate: withFigures > 0 ? Math.round((balanced / withFigures) * 1000) / 10 : null,
  };
}
