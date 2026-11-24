/**
 * Sales figures for reports and the dashboard (one place for the money maths).
 *
 * Rules:
 * - Counted sales: an allow-list of statuses (completed, partially_refunded,
 *   refunded), compared after normalising case and spaces, because databases
 *   imported through /sync may hold 'Completed' or 'partially refunded'.
 *   A refunded sale still counts as a sale; its refund counts separately.
 * - Gross sales are counted on the SALE date; refunds and the cost of
 *   restocked returns on the day the refund was made (RETURN date).
 *   Net = gross - refunds, so a day with only a refund has a negative net.
 * - Cost is the batch cost stored on the sale line at sale time. Returned
 *   units that went back into stock take their cost off again; units not
 *   restocked stay a cost.
 * - Per product and per category, a cart discount is spread over the lines
 *   in proportion to their value, exactly as returns.js prices refunds, and
 *   each return's total is spread over its lines in proportion to their
 *   refund amounts, so product figures add up to the sales totals.
 * - Money is worked out in pesewas (utils/moneyDb.js) and every amount
 *   returned is in pesewas, rounded to the pesewa unless the function says
 *   otherwise. The routes turn them into cedis (moneyToApi with the *_MONEY
 *   key lists below).
 */
import { roundHalfAwayFromZero } from '../constants/money.js';
import { fromDb, fromDbOr0, fromDbSum, toApi } from '../utils/moneyDb.js';
import { whereInScope } from './reportAccess.js';
import { addDays, localDateKey } from './reportPeriods.js';

export const COUNTED_SALE_STATUSES = ['completed', 'partially_refunded', 'refunded'];

const statusPlaceholders = COUNTED_SALE_STATUSES.map(() => '?').join(', ');

export function whereCounted(query, column = 's.status') {
  return query.whereRaw(
    `LOWER(REPLACE(REPLACE(TRIM(COALESCE(${column}, 'completed')), ' ', '_'), '-', '_')) IN (${statusPlaceholders})`,
    COUNTED_SALE_STATUSES
  );
}

// Returned units that went back into stock
const RESTORED = "ri.restore_inventory IN (1, '1', 'true')";

export function roundQuantity(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

// Profit as a percentage of net revenue (null when there is no revenue)
export function margin(profit, revenue, digits = 1) {
  return revenue > 0 ? ((profit / revenue) * 100).toFixed(digits) : null;
}

// Percentage change (null when the earlier value is zero or negative)
export function growth(current, previous) {
  return previous > 0 ? (((current - previous) / previous) * 100).toFixed(1) : null;
}

function inWindow(query, column, window) {
  return query.where(column, '>=', window.start.toISOString()).where(column, '<', window.end.toISOString());
}

// Counted sales (alias s) of the scope with a sale date in the window.
// scope.createdBy (Sales History for one user) keeps that user's sales.
function filterSales(query, scope, window) {
  whereCounted(query, 's.status');
  whereInScope(query, scope, 's.branch_id');
  if (scope.createdBy) query.where('s.created_by', scope.createdBy);
  return inWindow(query, 's.sale_date', window);
}

// Returns (alias r, joined to their sale s) made in the window.
// scope.processedBy keeps the refunds that user made.
function filterReturns(query, scope, window) {
  whereCounted(query, 's.status');
  whereInScope(query, scope, 'r.branch_id');
  if (scope.processedBy) query.where('r.processed_by', scope.processedBy);
  return inWindow(query, 'r.return_date', window);
}

const num = (value) => Number(value) || 0;
// An SQL sum of money -> pesewas (unrounded), and rounding to the pesewa
const pes = (value) => fromDbSum(value);
const round = (pesewas) => roundHalfAwayFromZero(pesewas) || 0;

// The money keys of each kind of figure, for moneyToApi
export const TOTALS_MONEY = ['totalRevenue', 'totalDiscounts', 'totalRefunds', 'netRevenue', 'totalCost', 'grossProfit', 'averageTransaction'];
export const TAKINGS_MONEY = ['grossSales', 'discounts', 'refunds', 'netSales', 'averageTransaction'];
export const LINE_MONEY = ['grossSales', 'refunds', 'revenue', 'cost', 'profit'];
export const HOUR_MONEY = ['revenue'];

/** paymentBreakdown() with its amounts in cedis */
export function paymentsToApi(payments) {
  return Object.fromEntries(
    Object.entries(payments).map(([label, entry]) => [label, { ...entry, amount: toApi(entry.amount) }])
  );
}

/**
 * Totals for a window:
 * { transactions, totalRevenue (gross), totalDiscounts, totalRefunds,
 *   refundCount, netRevenue, totalCost, grossProfit, profitMargin,
 *   itemsSold (net units), averageTransaction (gross per sale) }
 */
export async function salesTotals(db, scope, window) {
  const sales = await filterSales(db('sales as s'), scope, window).first(
    db.raw('COUNT(*) AS transactions'),
    db.raw('COALESCE(SUM(s.total_amount), 0) AS gross'),
    db.raw('COALESCE(SUM(s.discount_amount), 0) AS discounts')
  );

  const sold = await filterSales(db('sale_items as si').join('sales as s', 'si.sale_id', 's.id'), scope, window).first(
    db.raw('COALESCE(SUM(COALESCE(si.cost_price, 0) * si.quantity), 0) AS cost'),
    db.raw('COALESCE(SUM(si.quantity), 0) AS units')
  );

  const refunds = await filterReturns(db('returns as r').join('sales as s', 'r.sale_id', 's.id'), scope, window).first(
    db.raw('COUNT(*) AS count'),
    db.raw('COALESCE(SUM(r.total_refund_amount), 0) AS amount')
  );

  const returned = await filterReturns(
    db('return_items as ri')
      .join('returns as r', 'ri.return_id', 'r.id')
      .join('sales as s', 'r.sale_id', 's.id')
      .leftJoin('sale_items as si', 'ri.sale_item_id', 'si.id'),
    scope,
    window
  ).first(
    db.raw(`COALESCE(SUM(CASE WHEN ${RESTORED} THEN COALESCE(si.cost_price, 0) * ri.quantity_returned ELSE 0 END), 0) AS cost`),
    db.raw('COALESCE(SUM(ri.quantity_returned), 0) AS units')
  );

  const transactions = num(sales.transactions);
  const totalRevenue = round(pes(sales.gross));
  const totalRefunds = round(pes(refunds.amount));
  const netRevenue = totalRevenue - totalRefunds;
  const totalCost = round(pes(sold.cost) - pes(returned.cost));
  const grossProfit = netRevenue - totalCost;

  return {
    transactions,
    totalRevenue,
    totalDiscounts: round(pes(sales.discounts)),
    totalRefunds,
    refundCount: num(refunds.count),
    netRevenue,
    totalCost,
    grossProfit,
    profitMargin: margin(grossProfit, netRevenue),
    itemsSold: roundQuantity(num(sold.units) - num(returned.units)),
    averageTransaction: transactions > 0 ? round(totalRevenue / transactions) : 0,
  };
}

/**
 * Takings for a window without cost or profit (Sales History cards):
 * { transactions, grossSales, discounts, refunds, refundCount, netSales,
 *   averageTransaction (gross per sale) }. Same rules as salesTotals().
 */
export async function takingsTotals(db, scope, window) {
  const sales = await filterSales(db('sales as s'), scope, window).first(
    db.raw('COUNT(*) AS transactions'),
    db.raw('COALESCE(SUM(s.total_amount), 0) AS gross'),
    db.raw('COALESCE(SUM(s.discount_amount), 0) AS discounts')
  );
  const refunds = await filterReturns(db('returns as r').join('sales as s', 'r.sale_id', 's.id'), scope, window).first(
    db.raw('COUNT(*) AS count'),
    db.raw('COALESCE(SUM(r.total_refund_amount), 0) AS amount')
  );

  const transactions = num(sales.transactions);
  const grossSales = round(pes(sales.gross));
  const refundTotal = round(pes(refunds.amount));
  return {
    transactions,
    grossSales,
    discounts: round(pes(sales.discounts)),
    refunds: refundTotal,
    refundCount: num(refunds.count),
    netSales: grossSales - refundTotal,
    averageTransaction: transactions > 0 ? round(grossSales / transactions) : 0,
  };
}

/**
 * Unrounded figures per product for a window (money in pesewas, not yet
 * rounded), as a Map of product id to
 * { productId, name, genericName, categoryId, category, unitsSold,
 *   unitsReturned, gross, refunds, soldCost, returnedCost }.
 * Includes products sold in the window and products refunded in it.
 */
export async function productFigures(db, scope, window) {
  // What each sale's lines add up to, to spread the cart discount
  const lineTotals = filterSales(db('sale_items as si').join('sales as s', 'si.sale_id', 's.id'), scope, window)
    .groupBy('si.sale_id')
    .select('si.sale_id', db.raw('SUM(si.subtotal) AS lines_total'))
    .as('lt');

  const sold = await filterSales(
    db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .join(lineTotals, 'lt.sale_id', 's.id')
      .leftJoin('products as p', 'si.product_id', 'p.id')
      .leftJoin('product_categories as c', 'p.category_id', 'c.id'),
    scope,
    window
  )
    .groupBy('si.product_id')
    .select(
      'si.product_id',
      db.raw('MAX(p.name) AS name'),
      db.raw('MAX(p.generic_name) AS generic_name'),
      db.raw('MAX(c.id) AS category_id'),
      db.raw('MAX(c.name) AS category_name'),
      db.raw('SUM(si.quantity) AS units'),
      db.raw('SUM(COALESCE(si.cost_price, 0) * si.quantity) AS cost'),
      db.raw('SUM(COALESCE(si.subtotal * s.total_amount / NULLIF(lt.lines_total, 0), 0)) AS gross')
    );

  // What each return's lines add up to, to spread its total over them
  const returnTotals = filterReturns(
    db('return_items as ri').join('returns as r', 'ri.return_id', 'r.id').join('sales as s', 'r.sale_id', 's.id'),
    scope,
    window
  )
    .groupBy('ri.return_id')
    .select(
      'ri.return_id',
      db.raw('SUM(ri.refund_amount) AS amount_total'),
      db.raw('SUM(ri.quantity_returned) AS quantity_total')
    )
    .as('rt');

  const returned = await filterReturns(
    db('return_items as ri')
      .join('returns as r', 'ri.return_id', 'r.id')
      .join('sales as s', 'r.sale_id', 's.id')
      .join(returnTotals, 'rt.return_id', 'r.id')
      .leftJoin('sale_items as si', 'ri.sale_item_id', 'si.id')
      .leftJoin('products as p', 'ri.product_id', 'p.id')
      .leftJoin('product_categories as c', 'p.category_id', 'c.id'),
    scope,
    window
  )
    .groupBy('ri.product_id')
    .select(
      'ri.product_id',
      db.raw('MAX(p.name) AS name'),
      db.raw('MAX(p.generic_name) AS generic_name'),
      db.raw('MAX(c.id) AS category_id'),
      db.raw('MAX(c.name) AS category_name'),
      db.raw('SUM(ri.quantity_returned) AS units'),
      db.raw(`SUM(CASE
        WHEN rt.amount_total > 0 THEN r.total_refund_amount * ri.refund_amount / rt.amount_total
        WHEN rt.quantity_total > 0 THEN r.total_refund_amount * ri.quantity_returned / rt.quantity_total
        ELSE 0 END) AS refunds`),
      db.raw(`SUM(CASE WHEN ${RESTORED} THEN COALESCE(si.cost_price, 0) * ri.quantity_returned ELSE 0 END) AS cost`)
    );

  const figures = new Map();
  const entry = (row) => {
    if (!figures.has(row.product_id)) {
      figures.set(row.product_id, {
        productId: row.product_id,
        name: row.name || 'Unknown product',
        genericName: row.generic_name || null,
        categoryId: row.category_id || null,
        category: row.category_name || 'Uncategorized',
        unitsSold: 0,
        unitsReturned: 0,
        gross: 0,
        refunds: 0,
        soldCost: 0,
        returnedCost: 0,
      });
    }
    return figures.get(row.product_id);
  };
  for (const row of sold) {
    const figure = entry(row);
    figure.unitsSold += num(row.units);
    figure.gross += pes(row.gross);
    figure.soldCost += pes(row.cost);
  }
  for (const row of returned) {
    const figure = entry(row);
    figure.unitsReturned += num(row.units);
    figure.refunds += pes(row.refunds);
    figure.returnedCost += pes(row.cost);
  }
  return figures;
}

/**
 * Rounded line for a product or category:
 * { quantity (net units), unitsSold, grossSales, refunds, revenue (net),
 *   cost, profit, profitMargin }
 */
export function figureLine(figure) {
  const grossSales = round(figure.gross);
  const refunds = round(figure.refunds);
  const revenue = round(figure.gross - figure.refunds);
  const cost = round(figure.soldCost - figure.returnedCost);
  const profit = revenue - cost;
  return {
    quantity: roundQuantity(figure.unitsSold - figure.unitsReturned),
    unitsSold: roundQuantity(figure.unitsSold),
    grossSales,
    refunds,
    revenue,
    cost,
    profit,
    profitMargin: margin(profit, revenue),
  };
}

// Product figures added up per category (unrounded, same fields)
export function categoryFigures(products) {
  const categories = new Map();
  for (const figure of products.values()) {
    const key = figure.categoryId || '';
    if (!categories.has(key)) {
      categories.set(key, {
        categoryId: figure.categoryId,
        category: figure.category,
        unitsSold: 0,
        unitsReturned: 0,
        gross: 0,
        refunds: 0,
        soldCost: 0,
        returnedCost: 0,
      });
    }
    const category = categories.get(key);
    for (const field of ['unitsSold', 'unitsReturned', 'gross', 'refunds', 'soldCost', 'returnedCost']) {
      category[field] += figure[field];
    }
  }
  return [...categories.values()];
}

/**
 * Number of sales in the window per category, as a Map of category id ('' for
 * products without one) to a count. A sale holding two products of the same
 * category counts once, so this can't be added up from product figures.
 */
export async function categorySaleCounts(db, scope, window) {
  const rows = await filterSales(
    db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .leftJoin('products as p', 'si.product_id', 'p.id')
      .leftJoin('product_categories as c', 'p.category_id', 'c.id'),
    scope,
    window
  )
    .groupBy('c.id')
    .select('c.id as category_id', db.raw('COUNT(DISTINCT s.id) AS sales'));
  return new Map(rows.map((row) => [row.category_id || '', num(row.sales)]));
}

// ---------------------------------------------------------------------------
// Payment methods

export const PAYMENT_METHODS = ['Cash', 'Card', 'Mobile Money', 'Bank Transfer'];
export const UNRECORDED_SPLIT = 'Split payment (details not recorded)';

const METHOD_ALIASES = {
  cash: 'Cash',
  card: 'Card',
  creditcard: 'Card',
  debitcard: 'Card',
  mobilemoney: 'Mobile Money',
  momo: 'Mobile Money',
  banktransfer: 'Bank Transfer',
  bank: 'Bank Transfer',
  transfer: 'Bank Transfer',
};

// The canonical label of a stored payment method ('cash', 'mobile_money', ...)
export function paymentMethodLabel(method) {
  const text = String(method ?? '').trim();
  if (!text) return 'Unknown';
  return METHOD_ALIASES[text.toLowerCase().replace(/[^a-z]/g, '')] || text;
}

// The tenders of an older split sale ('Mixed (Cash, Card)'), or null
function mixedMethods(method) {
  const match = /^\s*mixed\s*\((.*)\)\s*$/i.exec(String(method ?? ''));
  if (!match) return null;
  return match[1].split(',').map(paymentMethodLabel).filter((label) => label !== 'Unknown');
}

/**
 * Takings per payment method for sales made in the window (gross, the same
 * base as totalRevenue): { [label]: { amount, count } }, count being the
 * number of sales paid (partly) that way. Read from sale_payments; sales
 * written before every sale had sale_payments rows fall back to the sale's
 * payment_method, and for an old split sale with cash, its cash part is the
 * amount tendered.
 */
export async function paymentBreakdown(db, scope, window) {
  const totals = new Map();
  const add = (label, amount, count) => {
    if (!totals.has(label)) totals.set(label, { amount: 0, count: 0 });
    const entry = totals.get(label);
    entry.amount += amount;
    entry.count += count;
  };

  const recorded = await filterSales(db('sale_payments as sp').join('sales as s', 'sp.sale_id', 's.id'), scope, window)
    .groupBy('sp.payment_method')
    .select('sp.payment_method', db.raw('SUM(sp.amount) AS amount'), db.raw('COUNT(DISTINCT s.id) AS count'));
  for (const row of recorded) {
    add(paymentMethodLabel(row.payment_method), pes(row.amount), num(row.count));
  }

  const withoutPayments = () =>
    filterSales(db('sales as s'), scope, window).whereNotExists(function salePayments() {
      this.select(db.raw('1')).from('sale_payments as x').whereRaw('x.sale_id = s.id');
    });

  const single = await withoutPayments()
    .whereRaw("LOWER(TRIM(COALESCE(s.payment_method, ''))) NOT LIKE 'mixed%'")
    .groupBy('s.payment_method')
    .select('s.payment_method', db.raw('SUM(s.total_amount) AS amount'), db.raw('COUNT(*) AS count'));
  for (const row of single) {
    add(paymentMethodLabel(row.payment_method), pes(row.amount), num(row.count));
  }

  const mixed = await withoutPayments()
    .whereRaw("LOWER(TRIM(COALESCE(s.payment_method, ''))) LIKE 'mixed%'")
    .select('s.payment_method', 's.total_amount', 's.amount_tendered');
  for (const sale of mixed) {
    const total = fromDbOr0(sale.total_amount);
    const methods = mixedMethods(sale.payment_method) || [];
    const others = methods.filter((label) => label !== 'Cash');
    const tendered = fromDb(sale.amount_tendered);
    if (methods.includes('Cash') && tendered !== null) {
      const cash = Math.min(Math.max(tendered, 0), total);
      if (cash > 0) add('Cash', cash, 1);
      const rest = total - cash;
      if (rest > 0) add(others.length === 1 ? others[0] : UNRECORDED_SPLIT, rest, 1);
    } else {
      add(UNRECORDED_SPLIT, total, 1);
    }
  }

  // The usual methods first, in the till's order
  const labels = [
    ...PAYMENT_METHODS.filter((label) => totals.has(label)),
    ...[...totals.keys()].filter((label) => !PAYMENT_METHODS.includes(label)).sort(),
  ];
  return Object.fromEntries(
    labels.map((label) => [label, { amount: round(totals.get(label).amount), count: totals.get(label).count }])
  );
}

// ---------------------------------------------------------------------------
// Figures per local day and per local hour

// Stored dates grouped into 15-minute UTC slots ('YYYY-MM-DDTHH:MM'). Every
// time zone's offset is a multiple of 15 minutes, so a slot never straddles
// a local hour or day; the slots are turned into local days in JavaScript.
const slot = (column) =>
  `substr(replace(${column}, ' ', 'T'), 1, 14) || printf('%02d', (CAST(substr(${column}, 15, 2) AS INTEGER) / 15) * 15)`;

function slotTime(value) {
  const date = new Date(`${value}:00Z`);
  return Number.isNaN(date.getTime()) ? new Date(String(value).slice(0, 10)) : date;
}

async function salesBySlot(db, scope, window) {
  return filterSales(db('sales as s'), scope, window)
    .groupBy('slot')
    .select(db.raw(`${slot('s.sale_date')} AS slot`), db.raw('COUNT(*) AS transactions'), db.raw('SUM(s.total_amount) AS gross'));
}

/**
 * One row per local day of the window:
 * { date, label, shortLabel, grossSales, refunds, revenue (net), cost,
 *   profit, transactions }
 */
export async function dailyTrend(db, scope, window) {
  const days = [];
  const byDate = new Map();
  for (let day = window.start; day < window.end; day = addDays(day, 1)) {
    const row = { day, date: localDateKey(day), gross: 0, refunds: 0, soldCost: 0, returnedCost: 0, transactions: 0 };
    days.push(row);
    byDate.set(row.date, row);
  }
  const addTo = (rows, apply) => {
    for (const row of rows) {
      const day = byDate.get(localDateKey(slotTime(row.slot)));
      if (day) apply(day, row);
    }
  };

  addTo(await salesBySlot(db, scope, window), (day, row) => {
    day.gross += pes(row.gross);
    day.transactions += num(row.transactions);
  });

  addTo(
    await filterSales(db('sale_items as si').join('sales as s', 'si.sale_id', 's.id'), scope, window)
      .groupBy('slot')
      .select(db.raw(`${slot('s.sale_date')} AS slot`), db.raw('SUM(COALESCE(si.cost_price, 0) * si.quantity) AS cost')),
    (day, row) => {
      day.soldCost += pes(row.cost);
    }
  );

  addTo(
    await filterReturns(db('returns as r').join('sales as s', 'r.sale_id', 's.id'), scope, window)
      .groupBy('slot')
      .select(db.raw(`${slot('r.return_date')} AS slot`), db.raw('SUM(r.total_refund_amount) AS amount')),
    (day, row) => {
      day.refunds += pes(row.amount);
    }
  );

  addTo(
    await filterReturns(
      db('return_items as ri')
        .join('returns as r', 'ri.return_id', 'r.id')
        .join('sales as s', 'r.sale_id', 's.id')
        .leftJoin('sale_items as si', 'ri.sale_item_id', 'si.id'),
      scope,
      window
    )
      .groupBy('slot')
      .select(
        db.raw(`${slot('r.return_date')} AS slot`),
        db.raw(`SUM(CASE WHEN ${RESTORED} THEN COALESCE(si.cost_price, 0) * ri.quantity_returned ELSE 0 END) AS cost`)
      ),
    (day, row) => {
      day.returnedCost += pes(row.cost);
    }
  );

  return days.map((row) => {
    const grossSales = round(row.gross);
    const refunds = round(row.refunds);
    const revenue = round(row.gross - row.refunds);
    const cost = round(row.soldCost - row.returnedCost);
    return {
      date: row.date,
      label: row.day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
      shortLabel: row.day.toLocaleDateString('en-US', { weekday: 'short' }),
      grossSales,
      refunds,
      revenue,
      cost,
      profit: revenue - cost,
      transactions: row.transactions,
    };
  });
}

// Sales (gross) per local hour of the day: 24 rows of { hour, label, transactions, revenue }
export async function salesByHour(db, scope, window) {
  const hours = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    transactions: 0,
    revenue: 0,
  }));
  for (const row of await salesBySlot(db, scope, window)) {
    const hour = hours[slotTime(row.slot).getHours()];
    hour.transactions += num(row.transactions);
    hour.revenue += pes(row.gross);
  }
  return hours.map((hour) => ({ ...hour, revenue: round(hour.revenue) }));
}
