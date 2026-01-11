/**
 * Conflict Resolver - Stubbed for API-Only Mode
 *
 * This module is stubbed out. Enterprise sync will be designed later.
 * All functions are no-ops that maintain the same interface.
 */

// Resolution strategies
export const RESOLUTION_STRATEGY = {
  CLIENT_WINS: 'client_wins',
  SERVER_WINS: 'server_wins',
  MERGE: 'merge',
  MANUAL: 'manual',
};

// Field merge strategies
export const FIELD_STRATEGY = {
  TAKE_CLIENT: 'take_client',
  TAKE_SERVER: 'take_server',
  TAKE_LATEST: 'take_latest',
  CONCATENATE: 'concatenate',
  SUM: 'sum',
  MAX: 'max',
  MIN: 'min',
};

/**
 * Detect conflicts between local and server versions (no-op - always no conflict)
 */
export const detectConflict = () => {
  return { hasConflict: false };
};

/**
 * Resolve a conflict using specified strategy (no-op)
 */
export const resolveConflict = (localVersion, serverVersion, entityType, strategy = RESOLUTION_STRATEGY.SERVER_WINS) => {
  return {
    resolved: serverVersion,
    strategy,
  };
};

/**
 * Apply resolved conflict to local database (no-op)
 */
export const applyResolution = async () => {
  throw new Error('Enterprise sync not enabled');
};

/**
 * Get all unresolved conflicts (always empty)
 */
export const getUnresolvedConflicts = async () => [];

/**
 * Create a conflict diff for UI display (no-op)
 */
export const createConflictDiff = () => {
  return { hasConflict: false };
};

/**
 * Batch resolve conflicts with a single strategy (no-op)
 */
export const batchResolve = async () => [];

export default {
  RESOLUTION_STRATEGY,
  FIELD_STRATEGY,
  detectConflict,
  resolveConflict,
  applyResolution,
  getUnresolvedConflicts,
  createConflictDiff,
  batchResolve,
};
