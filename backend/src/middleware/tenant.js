/**
 * Multi-tenant isolation middleware
 * Ensures all queries are scoped to the user's organization
 */
import { branchOfThisPc } from '../services/cloudLink.js';

/**
 * Adds organization_id filter to request
 * Should be used after authentication middleware
 *
 * The branch is the user's own, except on a branch's own PC (joined from the
 * cloud, cloud phase 3 step 5; owner's decision 2026-12-08): there every
 * request works in that PC's branch, whoever signs in (req.pcBranch, which
 * services/branchWrites.js holds writes to). The cloud refuses that branch's
 * records from anywhere else, and other branches' records from this PC.
 */
export const tenantIsolation = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required for tenant isolation'
      }
    });
  }

  // SECURITY: Always derive organization_id and branch_id from JWT
  // Never allow frontend to override these values
  req.organizationId = req.user.organization_id;
  req.pcBranch = branchOfThisPc();
  req.branchId = req.pcBranch ? req.pcBranch.id : req.user.branch_id;

  next();
};

/**
 * Verify user has access to requested branch
 */
export const verifyBranchAccess = async (req, res, next) => {
  try {
    const branchId = req.params.branchId || req.body.branch_id || req.branchId;

    if (!branchId) {
      return next();
    }

    // Admin can access all branches in their organization
    if (req.user.role === 'admin') {
      return next();
    }

    // Non-admin users can only access their assigned branch (on a branch's
    // own PC: that branch)
    if (branchId !== (req.pcBranch ? req.pcBranch.id : req.user.branch_id)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'You do not have access to this branch'
        }
      });
    }

    next();
  } catch (error) {
    next(error);
  }
};

export default tenantIsolation;
