/**
 * Who sees what in reports and stock alerts.
 *
 * - Branch: reports cover the user's own branch. An admin, or a user with
 *   reports.view_all_branches, may ask for another branch of their own
 *   organization (?branch_id=), and on the reports and the Dashboard for
 *   every branch together (?branch_id=all; cloud phase 4, owner's decisions
 *   2026-12-09: the cloud's pages offer it, lists stay one branch at a time).
 * - Sales cost, profit and margin need reports.view_financial; without it
 *   the server leaves those fields out (the UI hides them too).
 * - Stock valued at cost (inventory value, restock cost, dead stock value)
 *   needs reports.view_financial or inventory.view_cost_prices, the same
 *   keys as the inventory-value report.
 */
import { hasPermission } from '../middleware/permissions.js';
import { ApiError } from '../utils/helpers.js';

// ?branch_id= for every branch of the pharmacy together
export const ALL_BRANCHES = 'all';

/** Whether the user may look at other branches than their own */
export function seesEveryBranch(req) {
  return hasPermission(req, 'reports.view_all_branches');
}

/**
 * The organization and branch a report (or a list read the same way) covers:
 * { organizationId, branchId, allBranches }. branchId is null for every branch
 * of the organization: a user without a branch, or ?branch_id=all where the
 * caller allows it (`allBranches: true`: reports, whose figures add up; a
 * list answers 400 ONE_BRANCH_ONLY). `what` names the records in the
 * refusal ('reports', 'sales', ...).
 */
export async function reportScope(db, req, what = 'reports', { allBranches = false } = {}) {
  const requested = req.query.branch_id;
  const scope = { organizationId: req.organizationId, branchId: req.branchId || null, allBranches: !req.branchId };
  if (!requested || requested === req.branchId) return scope;

  if (!seesEveryBranch(req)) {
    throw new ApiError(403, 'FORBIDDEN', `You can only see ${what} for your own branch`);
  }
  if (String(requested) === ALL_BRANCHES) {
    if (!allBranches) throw new ApiError(400, 'ONE_BRANCH_ONLY', `Choose one branch to see its ${what}`);
    return { ...scope, branchId: null, allBranches: true };
  }
  const branch = await db('branches')
    .where({ id: String(requested), organization_id: req.organizationId })
    .first('id');
  if (!branch) {
    throw new ApiError(403, 'FORBIDDEN', 'That branch is not part of your pharmacy');
  }
  return { ...scope, branchId: branch.id, allBranches: false };
}

/**
 * Limit a lookup of ONE record to the branches the user may look at, the
 * lists' rule: their own, or any branch of the organization for users who
 * see every branch (and users without a branch, as reportScope). A record of
 * another branch is then answered as one that doesn't exist (404). Changes
 * keep their own rule (services/branchWrites.js assertBranchWritable).
 * `column` is the record's branch_id column.
 */
export function whereVisibleBranch(query, req, column) {
  if (req.branchId && !seesEveryBranch(req)) query.where(column, req.branchId);
  return query;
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
