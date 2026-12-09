/**
 * The branch a write goes to (owner's decision, 1.2.0).
 *
 * The branch comes from the signed-in user (req.branchId, read from the
 * users row on every request), never from the request body alone:
 * - Till writes (sales, opening a till, held carts) always go to the user's
 *   own branch. A different branch_id in the body is ignored and logged, so
 *   a screen that still holds the branch from sign-in (an admin moved the
 *   user since) keeps working, in the user's real branch.
 * - Back-office writes (adding and adjusting stock, disposals, returns to
 *   supplier, price changes, goods receipts, purchase orders, supplier
 *   invoices, prescriptions, refunds of another branch's sale) go to the
 *   user's own branch. Only an admin may name another branch, and only one
 *   of their organization; anyone else gets 403 BRANCH_FORBIDDEN.
 *
 * On a branch's own PC (joined from the cloud, cloud phase 3 step 5; owner's
 * decision 2026-12-08), the user's branch is that PC's (middleware/tenant.js),
 * and nobody, an admin neither, may name another branch: the cloud takes a
 * branch's sales, stock and cash only from the PC that makes them.
 *
 * Reads keep their own rules (reportScope, the cash-session routes).
 */
import { ApiError } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('branch-writes');

// A refund is booked, restocked and paid in the sale's branch
export const SALE_OF_ANOTHER_BRANCH = 'This sale was made in another branch: refund it there.';

const asId = (value) => (value === undefined || value === null || value === '' ? null : String(value));

// A branch's own PC makes its branch's records only
function otherBranchOnBranchPc(req) {
  const name = req.pcBranch.name || 'its branch';
  return new ApiError(403, 'BRANCH_FORBIDDEN', `This PC makes ${name}'s sales, stock and cash only. Make changes for another branch on that branch's PC.`);
}

/**
 * The user's own branch, or 400 NO_BRANCH for a user without one
 */
export function ownBranch(req) {
  if (!req.branchId) {
    throw new ApiError(400, 'NO_BRANCH', 'Your user has no branch. Ask an admin to choose your branch on the Users page.');
  }
  return req.branchId;
}

/**
 * The branch a till write goes to: always the user's own. `asked` (the
 * body's branch_id) is only compared, and logged when it differs.
 */
export function tillBranch(req, asked, action = 'till write') {
  const branchId = ownBranch(req);
  const askedId = asId(asked);
  if (askedId && askedId !== branchId) {
    log.warn({ userId: req.user?.id, askedBranchId: askedId, branchId, action }, 'Ignored a branch other than the user\'s own');
  }
  return branchId;
}

/**
 * The branch a back-office write goes to: the user's own when none (or
 * their own) is asked; another branch only for an admin, and only one of
 * the organization. Call it with the transaction when inside one.
 */
export async function writeBranch(knex, req, asked) {
  const askedId = asId(asked);
  if (!askedId || askedId === req.branchId) return ownBranch(req);

  if (req.pcBranch) throw otherBranchOnBranchPc(req);
  if (req.user?.role !== 'admin') {
    throw new ApiError(403, 'BRANCH_FORBIDDEN', 'You can only make changes in your own branch.');
  }
  const branch = await knex('branches').where({ id: askedId, organization_id: req.organizationId }).first('id');
  if (!branch) {
    throw new ApiError(403, 'BRANCH_FORBIDDEN', 'That branch is not one of your pharmacy\'s branches.');
  }
  return branch.id;
}

/**
 * May the user change a record (a stock batch, a sale being refunded) that
 * belongs to branchId? Their own branch, or any branch of the organization
 * for an admin; otherwise 403 BRANCH_FORBIDDEN with `message`.
 */
export async function assertBranchWritable(knex, req, branchId, message = 'This belongs to another branch: make the change there.') {
  if (branchId && branchId === req.branchId) return branchId;
  if (req.pcBranch) throw otherBranchOnBranchPc(req);
  if (req.user?.role !== 'admin') {
    throw new ApiError(403, 'BRANCH_FORBIDDEN', message);
  }
  const branch = branchId
    ? await knex('branches').where({ id: branchId, organization_id: req.organizationId }).first('id')
    : null;
  if (!branch) {
    throw new ApiError(403, 'BRANCH_FORBIDDEN', 'That branch is not one of your pharmacy\'s branches.');
  }
  return branch.id;
}

/**
 * Is branchId a branch of the organization? (users.js: a user's branch)
 */
export async function isOrganizationBranch(knex, organizationId, branchId) {
  const id = asId(branchId);
  if (!id) return false;
  return Boolean(await knex('branches').where({ id, organization_id: organizationId }).first('id'));
}
