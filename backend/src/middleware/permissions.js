import db from '../config/database.js';
import { getEffectivePermissions, ROLE_DEFAULT_PERMISSIONS } from '../constants/permissions.js';
import { createLogger } from '../utils/logger.js';
import { logRefusal } from '../utils/refusals.js';

const log = createLogger('permissions');

/**
 * Cache for user permissions to avoid repeated DB queries
 * Key: userId, Value: { permissions: [], timestamp: Date }
 */
const permissionCache = new Map();
const CACHE_TTL_MS = 60000; // 1 minute cache

/**
 * Get effective permissions for a user (with caching)
 */
export const getUserPermissions = async (userId, role) => {
  // Admin always has all permissions
  if (role === 'admin') {
    return ROLE_DEFAULT_PERMISSIONS.admin;
  }

  // Check cache first
  const cached = permissionCache.get(userId);
  if (cached && (Date.now() - cached.timestamp) < CACHE_TTL_MS) {
    return cached.permissions;
  }

  // Get custom permissions from database
  const customPermissions = await db('user_permissions')
    .where('user_id', userId)
    .select('permission', 'granted');

  // Calculate effective permissions
  const permissions = getEffectivePermissions(role, customPermissions);

  // Cache the result
  permissionCache.set(userId, {
    permissions,
    timestamp: Date.now()
  });

  return permissions;
};

/**
 * Clear permission cache for a specific user
 * Call this when user permissions are updated
 */
export const clearPermissionCache = (userId) => {
  if (userId) {
    permissionCache.delete(userId);
  } else {
    permissionCache.clear();
  }
};

/**
 * Middleware to check if user has at least one of the required permissions
 * Usage: requirePermission('pos.process_sale', 'pos.access')
 *
 * Admin role automatically has all permissions (bypass check)
 */
export const requirePermission = (...requiredPermissions) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Authentication required'
          }
        });
      }

      // Admin always has all permissions
      if (req.user.role === 'admin') {
        req.userPermissions = ROLE_DEFAULT_PERMISSIONS.admin;
        return next();
      }

      // Get user's effective permissions
      const userPermissions = await getUserPermissions(req.user.id, req.user.role);

      // Attach permissions to request for use in route handlers
      req.userPermissions = userPermissions;

      // Check if user has at least one of the required permissions
      const hasPermission = requiredPermissions.some(p => userPermissions.includes(p));

      if (!hasPermission) {
        logRefusal(req, 'permission', { required: requiredPermissions });
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: `Insufficient permissions. Required: ${requiredPermissions.join(' or ')}`,
            required: requiredPermissions
          }
        });
      }

      next();
    } catch (error) {
      log.error({ err: error }, 'Permission middleware error');
      return res.status(500).json({
        success: false,
        error: {
          code: 'SERVER_ERROR',
          message: 'Error checking permissions'
        }
      });
    }
  };
};

/**
 * Middleware to check if user has ALL of the required permissions
 * Usage: requireAllPermissions('inventory.view', 'inventory.add_stock')
 */
export const requireAllPermissions = (...requiredPermissions) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Authentication required'
          }
        });
      }

      // Admin always has all permissions
      if (req.user.role === 'admin') {
        req.userPermissions = ROLE_DEFAULT_PERMISSIONS.admin;
        return next();
      }

      // Get user's effective permissions
      const userPermissions = await getUserPermissions(req.user.id, req.user.role);

      // Attach permissions to request
      req.userPermissions = userPermissions;

      // Check if user has ALL of the required permissions
      const hasAllPermissions = requiredPermissions.every(p => userPermissions.includes(p));

      if (!hasAllPermissions) {
        const missing = requiredPermissions.filter(p => !userPermissions.includes(p));
        logRefusal(req, 'permission', { missing });
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: `Insufficient permissions. Missing: ${missing.join(', ')}`,
            required: requiredPermissions,
            missing: missing
          }
        });
      }

      next();
    } catch (error) {
      log.error({ err: error }, 'Permission middleware error');
      return res.status(500).json({
        success: false,
        error: {
          code: 'SERVER_ERROR',
          message: 'Error checking permissions'
        }
      });
    }
  };
};

/**
 * Helper middleware that loads user permissions without requiring any specific permission
 * Useful when you want to conditionally show/hide data based on permissions
 */
export const loadPermissions = async (req, res, next) => {
  try {
    if (!req.user) {
      return next();
    }

    // Admin always has all permissions
    if (req.user.role === 'admin') {
      req.userPermissions = ROLE_DEFAULT_PERMISSIONS.admin;
      return next();
    }

    // Get user's effective permissions
    req.userPermissions = await getUserPermissions(req.user.id, req.user.role);
    next();
  } catch (error) {
    log.error({ err: error }, 'Load permissions error');
    // Don't fail the request, just continue without permissions
    req.userPermissions = [];
    next();
  }
};

/**
 * Check a permission inside a route handler (after requirePermission or
 * loadPermissions has populated req.userPermissions)
 */
export const hasPermission = (req, permission) => {
  return req.user?.role === 'admin' || (req.userPermissions || []).includes(permission);
};

export default {
  requirePermission,
  requireAllPermissions,
  loadPermissions,
  clearPermissionCache,
  getUserPermissions,
  hasPermission
};
