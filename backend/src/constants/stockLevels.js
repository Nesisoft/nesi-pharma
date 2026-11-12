/**
 * Stock level rule (single source of truth)
 *
 * Shared by the backend (reports, alerts, inventory) and the frontend, which
 * imports this file like the permissions catalogue. Keep it free of imports.
 *
 * A product's stock is its SELLABLE stock in the branch: active batches that
 * have not expired (the same rule the till uses), added up over all batches.
 * - out of stock: no sellable stock
 * - critical:     some stock, at most 25% of the reorder level
 * - low:          some stock, at most the reorder level
 * - ok:           more than the reorder level
 * A reorder level of 0 means "only warn when it runs out".
 */

export const STOCK_STATUS = {
  OUT_OF_STOCK: 'out_of_stock',
  CRITICAL: 'critical',
  LOW: 'low',
  OK: 'ok',
};

export const STOCK_STATUS_LABELS = {
  [STOCK_STATUS.OUT_OF_STOCK]: 'Out of Stock',
  [STOCK_STATUS.CRITICAL]: 'Critical',
  [STOCK_STATUS.LOW]: 'Low Stock',
  [STOCK_STATUS.OK]: 'In Stock',
};

// Statuses that need reordering, worst first
export const REORDER_STATUSES = [STOCK_STATUS.OUT_OF_STOCK, STOCK_STATUS.CRITICAL, STOCK_STATUS.LOW];

// Critical = at most this share of the reorder level
export const CRITICAL_SHARE = 0.25;

// Products without a reorder level (older imports) use the column default
export const DEFAULT_REORDER_LEVEL = 10;

export function reorderLevelOf(value) {
  const level = Number(value);
  return value === null || value === undefined || value === '' || !Number.isFinite(level)
    ? DEFAULT_REORDER_LEVEL
    : Math.max(0, level);
}

export function stockStatus(stock, reorderLevel) {
  const quantity = Number(stock) || 0;
  const level = reorderLevelOf(reorderLevel);
  if (quantity <= 0) return STOCK_STATUS.OUT_OF_STOCK;
  if (quantity <= level * CRITICAL_SHARE) return STOCK_STATUS.CRITICAL;
  if (quantity <= level) return STOCK_STATUS.LOW;
  return STOCK_STATUS.OK;
}

export function needsReorder(status) {
  return REORDER_STATUSES.includes(status);
}
