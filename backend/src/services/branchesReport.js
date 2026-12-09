/**
 * The Branches report (cloud phase 4 step 2; owner's decisions 2026-12-09,
 * roadmap section 8): the pharmacy's active branches side by side for a
 * period, on the cloud's Reports page (GET /reports/branches).
 *
 * Each branch's figures follow the rules of its own reports, so a row equals
 * what that branch shows when it is picked: sales, refunds and net by
 * salesTotals (salesMetrics.js), profit only with reports.view_financial;
 * sellable stock valued at selling price, at cost only for users who may see
 * stock at cost; products at or below their reorder level and out of stock
 * by that branch's own stock (stockLevels.js); tills open now. The totals add
 * the rows up, except the stock alerts: a product short at two branches is
 * counted at each.
 *
 * On the cloud each branch also lists the PCs that write for it and when the
 * cloud last heard from each (the directory's devices, throttled to a
 * minute): a PC sends its changes before it fetches, so its branch's figures
 * here are complete up to then. A branch without a PC works on the cloud
 * itself. A PC not heard from for QUIET_AFTER_MINUTES is worth a look (no
 * internet, the app closed, its licence not activated).
 */
import { salesTotals, margin } from './salesMetrics.js';
import { productStockLevels, SELLABLE_BATCH } from './stockLevels.js';
import { STOCK_STATUS, needsReorder } from '../constants/stockLevels.js';
import { fromDbSum, toApi } from '../utils/moneyDb.js';
import { roundHalfAwayFromZero } from '../constants/money.js';
import { today as localToday } from '../utils/helpers.js';

export const QUIET_AFTER_MINUTES = 60;

const ACTIVE_PRODUCT = 'p.is_active = 1 AND p.deleted_at IS NULL';
const round = (pesewas) => roundHalfAwayFromZero(pesewas) || 0;

function salesFigures(totals, financial) {
  return {
    transactions: totals.transactions,
    grossSales: toApi(totals.totalRevenue),
    refunds: toApi(totals.totalRefunds),
    netSales: toApi(totals.netRevenue),
    ...(financial ? { profit: toApi(totals.grossProfit), profitMargin: margin(totals.grossProfit, totals.netRevenue) } : {}),
  };
}

function stockFigures({ retail, cost, lowStock, outOfStock }, stockCost) {
  return {
    retailValue: toApi(retail),
    ...(stockCost ? { costValue: toApi(cost) } : {}),
    lowStock,
    outOfStock,
  };
}

/**
 * { branches: [{ id, name, code, sales, stock, openTills, pcs }], totals:
 * { sales, stock, openTills }, quietAfterMinutes, asOf }: asOf is the server's
 * time of the answer, to tell how long ago each PC was heard from by the
 * same clock. `pcsOf` (the cloud only)
 * resolves to [{ branchId, pcs: [{ name, lastSeenAt, ... }] }]; without it
 * `pcs` is null. Money in cedis.
 */
export async function branchesReport(db, { organizationId, window, financial = false, stockCost = false, pcsOf = null }) {
  const branches = await db('branches')
    .where({ organization_id: organizationId, is_active: 1 })
    .orderBy('name')
    .orderBy('id')
    .select('id', 'name', 'code');
  const ids = branches.map((branch) => branch.id);
  const today = localToday();

  const [stockRows, tillRows, pcRows] = await Promise.all([
    ids.length
      ? db('inventory as i')
          .join('products as p', 'i.product_id', 'p.id')
          .where('p.organization_id', organizationId)
          .whereIn('i.branch_id', ids)
          .where('i.quantity_in_stock', '>', 0)
          .whereRaw(`${SELLABLE_BATCH} AND ${ACTIVE_PRODUCT}`, [today])
          .groupBy('i.branch_id')
          .select(
            'i.branch_id',
            db.raw('SUM(i.quantity_in_stock * i.cost_price) AS cost_value'),
            db.raw('SUM(i.quantity_in_stock * i.selling_price) AS retail_value')
          )
      : [],
    ids.length
      ? db('cash_sessions').whereIn('branch_id', ids).where('status', 'open').groupBy('branch_id').select('branch_id', db.raw('COUNT(*) AS count'))
      : [],
    pcsOf ? pcsOf() : null,
  ]);
  const stockOf = new Map(stockRows.map((row) => [row.branch_id, row]));
  const tillsOf = new Map(tillRows.map((row) => [row.branch_id, Number(row.count) || 0]));
  const pcsByBranch = pcRows ? new Map(pcRows.map((row) => [row.branchId, row.pcs])) : null;

  const sum = { transactions: 0, totalRevenue: 0, totalRefunds: 0, netRevenue: 0, grossProfit: 0 };
  const stockSum = { retail: 0, cost: 0, lowStock: 0, outOfStock: 0 };
  let openTillsSum = 0;
  const rows = [];
  // One branch at a time: each is a few small queries on its own indexes
  for (const branch of branches) {
    const scope = { organizationId, branchId: branch.id, allBranches: false };
    const totals = await salesTotals(db, scope, window);
    const levels = await productStockLevels(db, scope, { onDate: today });
    const short = levels.filter((level) => needsReorder(level.status));
    const stockRow = stockOf.get(branch.id);
    const stock = {
      retail: round(fromDbSum(stockRow?.retail_value)),
      cost: round(fromDbSum(stockRow?.cost_value)),
      lowStock: short.filter((level) => level.status !== STOCK_STATUS.OUT_OF_STOCK).length,
      outOfStock: short.filter((level) => level.status === STOCK_STATUS.OUT_OF_STOCK).length,
    };
    const openTills = tillsOf.get(branch.id) || 0;

    for (const key of Object.keys(sum)) sum[key] += totals[key];
    for (const key of Object.keys(stockSum)) stockSum[key] += stock[key];
    openTillsSum += openTills;

    rows.push({
      id: branch.id,
      name: branch.name,
      code: branch.code || null,
      sales: salesFigures(totals, financial),
      stock: stockFigures(stock, stockCost),
      openTills,
      pcs: pcsByBranch ? (pcsByBranch.get(branch.id) || []).map((pc) => ({ name: pc.name || null, lastSeenAt: pc.lastSeenAt || null })) : null,
    });
  }

  return {
    branches: rows,
    totals: { sales: salesFigures(sum, financial), stock: stockFigures(stockSum, stockCost), openTills: openTillsSum },
    quietAfterMinutes: QUIET_AFTER_MINUTES,
    asOf: new Date().toISOString(),
  };
}
