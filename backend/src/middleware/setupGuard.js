/**
 * Setup Guard Middleware
 *
 * Blocks all API requests (except setup and health endpoints)
 * when the system is in UNINITIALIZED state.
 */

import db from '../config/database.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('setupGuard');

// Cache the initialization status to avoid repeated DB queries
let cachedStatus = null;
let cacheTimestamp = null;
const CACHE_TTL = 5000; // 5 seconds

/**
 * Check if system is initialized (has at least one user)
 * fresh: skip the cache (before acting on the answer, e.g. first-run setup)
 */
export async function isSystemInitialized({ fresh = false } = {}) {
  const now = Date.now();

  // Return cached value if still valid
  if (!fresh && cachedStatus !== null && cacheTimestamp && (now - cacheTimestamp) < CACHE_TTL) {
    return cachedStatus;
  }

  try {
    const userCount = await db('users').count('id as count').first();
    cachedStatus = (userCount?.count || 0) > 0;
    cacheTimestamp = now;
    return cachedStatus;
  } catch (error) {
    // If users table doesn't exist yet (migrations not run), system is uninitialized
    log.warn({ err: error }, 'Setup check error');
    return false;
  }
}

/**
 * Clear the cached status (call after successful setup)
 */
export function clearSetupCache() {
  cachedStatus = null;
  cacheTimestamp = null;
}

/**
 * Middleware to guard routes during uninitialized state
 */
export const setupGuard = async (req, res, next) => {
  // Always allow these paths
  const allowedPaths = [
    '/api/v1/setup',
    '/api/v1/health'
  ];

  // Check if current path is allowed
  const isAllowedPath = allowedPaths.some(path => req.path.startsWith(path));

  if (isAllowedPath) {
    return next();
  }

  // Check if system is initialized
  const initialized = await isSystemInitialized();

  if (!initialized) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'SETUP_REQUIRED',
        message: 'System setup is required. Please complete the initial setup first.'
      }
    });
  }

  next();
};

export default setupGuard;
