/**
 * Stock levels per product (the rule is in constants/stockLevels.js).
 *
 * Sellable stock = active batches that have not expired, added up per
 * product, using the till's expiry rule (a batch is expired from the day
 * after its expiry date, by this computer's date). Inactive or deleted
 * products are left out, and so are products never stocked in the branch
 * (no batch at all), so a freshly imported catalogue doesn't flood the list.
 */
import { today as localToday } from '../utils/helpers.js';
import { fromDbOr0 } from '../utils/moneyDb.js';
import {
  REORDER_STATUSES,
  reorderLevelOf,
  stockStatus,
  needsReorder,
} from '../constants/stockLevels.js';
import { whereInScope } from './reportAccess.js';
import { roundQuantity } from './salesMetrics.js';

// A batch on hold (quarantine or recall, services/batchHolds.js) is not sellable
export const SELLABLE_BATCH = "i.is_active = 1 AND i.hold_status IS NULL AND (i.expiry_date IS NULL OR i.expiry_date = '' OR substr(i.expiry_date, 1, 10) >= ?)";
export const EXPIRED_BATCH = "i.is_active = 1 AND i.expiry_date IS NOT NULL AND i.expiry_date != '' AND substr(i.expiry_date, 1, 10) < ?";

/**
 * Every product with a batch in the scope:
 * [{ productId, name, genericName, barcode, reorderLevel, stock (sellable),
 *    expiredStock, batchCount (sellable batches with stock), unitCost
 *    (latest batch cost), status }]
 */
export async function productStockLevels(db, scope, { search, onDate = localToday() } = {}) {
  const query = db('products as p')
    .join('inventory as i', 'i.product_id', 'p.id')
    .where('p.organization_id', scope.organizationId)
    .where('p.is_active', 1)
    .whereNull('p.deleted_at');
  whereInScope(query, scope, 'i.branch_id');

  const term = typeof search === 'string' ? search.trim() : '';
  if (term) {
    const like = `%${term}%`;
    query.where(function matches() {
      this.where('p.name', 'like', like).orWhere('p.generic_name', 'like', like).orWhere('p.barcode', 'like', like);
    });
  }

  // Cost of the most recently received active batch, for restock estimates
  const costBranch = scope.branchId ? 'AND x.branch_id = ?' : '';
  const costBindings = scope.branchId ? [scope.branchId] : [];

  const rows = await query.groupBy('p.id').select(
    'p.id',
    db.raw('MAX(p.name) AS name'),
    db.raw('MAX(p.generic_name) AS generic_name'),
    db.raw('MAX(p.barcode) AS barcode'),
    db.raw('MAX(p.reorder_level) AS reorder_level'),
    db.raw(`SUM(CASE WHEN ${SELLABLE_BATCH} THEN i.quantity_in_stock ELSE 0 END) AS sellable`, [onDate]),
    db.raw(`SUM(CASE WHEN ${EXPIRED_BATCH} THEN i.quantity_in_stock ELSE 0 END) AS expired`, [onDate]),
    db.raw(`SUM(CASE WHEN ${SELLABLE_BATCH} AND i.quantity_in_stock > 0 THEN 1 ELSE 0 END) AS batch_count`, [onDate]),
    db.raw(
      `(SELECT x.cost_price FROM inventory x WHERE x.product_id = p.id AND x.is_active = 1 ${costBranch}
        ORDER BY COALESCE(x.date_received, x.created_at) DESC, x.created_at DESC LIMIT 1) AS unit_cost`,
      costBindings
    )
  );

  return rows.map((row) => {
    const stock = roundQuantity(row.sellable);
    const reorderLevel = reorderLevelOf(row.reorder_level);
    return {
      productId: row.id,
      name: row.name,
      genericName: row.generic_name || null,
      barcode: row.barcode || null,
      reorderLevel,
      stock,
      expiredStock: roundQuantity(row.expired),
      batchCount: Number(row.batch_count) || 0,
      // In pesewas
      unitCost: fromDbOr0(row.unit_cost),
      status: stockStatus(stock, reorderLevel),
    };
  });
}

// Worst first: out of stock, critical, low; then the emptiest; then by name
export function byUrgency(a, b) {
  const rank = (level) => {
    const index = REORDER_STATUSES.indexOf(level.status);
    return index === -1 ? REORDER_STATUSES.length : index;
  };
  const share = (level) => (level.reorderLevel > 0 ? level.stock / level.reorderLevel : level.stock);
  return rank(a) - rank(b) || share(a) - share(b) || String(a.name).localeCompare(String(b.name));
}

// Products that need reordering, worst first
export async function productsToReorder(db, scope, options) {
  return (await productStockLevels(db, scope, options)).filter((level) => needsReorder(level.status)).sort(byUrgency);
}

// Units to order to reach the reorder level, and to reach twice that
export function reorderQuantities(level) {
  return {
    unitsNeeded: roundQuantity(Math.max(0, level.reorderLevel - level.stock)),
    suggestedOrder: roundQuantity(Math.max(0, level.reorderLevel * 2 - level.stock)),
  };
}
