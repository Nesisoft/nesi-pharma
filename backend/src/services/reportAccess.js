/**
 * Who sees what in reports and stock alerts.
 *
 * - Branch: reports cover the user's own branch. Only an admin may ask for
 *   another branch (?branch_id=), and only one of their own organization.
 * - Sales cost, profit and margin need reports.view_financial; without it
 *   the server leaves those fields out (the UI hides them too).
 * - Stock valued at cost (inventory value, restock cost, dead stock value)
 *   needs reports.view_financial or inventory.view_cost_prices, the same
 *   keys as the inventory-value report.
 */
import { hasPermission } from '../middleware/permissions.js';
import { ApiError } from '../utils/helpers.js';

/**
 * The organization and branch a report (or a list read the same way) covers:
 * { organizationId, branchId }. branchId is null only for a user without a
 * branch (then every branch of the organization). `what` names the records
 * in the refusal ('reports', 'sales', ...).
 */
export async function reportScope(db, req, what = 'reports') {
  const requested = req.query.branch_id;
  const scope = { organizationId: req.organizationId, branchId: req.branchId || null };
  if (!requested || requested === req.branchId) return scope;

  if (req.user?.role !== 'admin') {
    throw new ApiError(403, 'FORBIDDEN', `You can only see ${what} for your own branch`);
  }
  const branch = await db('branches')
    .where({ id: String(requested), organization_id: req.organizationId })
    .first('id');
  if (!branch) {
    throw new ApiError(403, 'FORBIDDEN', 'That branch is not part of your pharmacy');
  }
  return { ...scope, branchId: branch.id };
}

/**
 * Limit a query to the scope's branch (or, without a branch, to the
 * branches of the organization). `column` is the branch_id column.
 */
export function whereInScope(query, scope, column) {
  if (scope.branchId) return query.where(column, scope.branchId);
  return query.whereIn(column, function organizationBranches() {
    this.select('id').from('branches').where('organization_id', scope.organizationId);
  });
}

export function canSeeFinancial(req) {
  return hasPermission(req, 'reports.view_financial');
}

export function canSeeStockCost(req) {
  return hasPermission(req, 'reports.view_financial') || hasPermission(req, 'inventory.view_cost_prices');
}

// A copy of `object` without `keys`
export function omit(object, keys) {
  const copy = { ...object };
  for (const key of keys) delete copy[key];
  return copy;
}
