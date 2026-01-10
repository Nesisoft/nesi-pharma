/**
 * Multi-tenant isolation middleware
 * Ensures all queries are scoped to the user's organization
 */

/**
 * Adds organization_id filter to request
 * Should be used after authentication middleware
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
  req.branchId = req.user.branch_id;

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

    // Non-admin users can only access their assigned branch
    if (branchId !== req.user.branch_id) {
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
