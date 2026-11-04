/**
 * Polling Service - Stubbed for API-Only Mode
 *
 * This module is stubbed out. Enterprise sync will be designed later.
 * All functions are no-ops that maintain the same interface.
 */

import { createLogger } from '../../utils/logger';

const log = createLogger('pollingService');

/**
 * Start background polling for changes (no-op)
 */
export const startPolling = () => {
  log.info('Polling service: Enterprise sync not enabled');
  return;
};

/**
 * Stop background polling (no-op)
 */
export const stopPolling = () => {
  return;
};

/**
 * Check if polling is active (always false)
 */
export const isPollingActive = () => false;

/**
 * Poll for changes from the server (no-op)
 */
export const pollForChanges = async () => {
  return;
};

/**
 * Force a sync now (no-op)
 */
export const syncNow = async () => {
  return;
};

/**
 * Reset sync state (no-op)
 */
export const resetSyncState = () => {
  localStorage.removeItem('nesi_last_sync_time');
};

/**
 * Add a callback for updates (no-op)
 */
export const onUpdate = () => () => {};

/**
 * Add a callback for errors (no-op)
 */
export const onError = () => () => {};

/**
 * Get sync status
 */
export const getSyncStatus = () => ({
  isPolling: false,
  lastSyncTime: 0,
  lastSyncDate: null,
});

/**
 * Refresh specific tables (no-op)
 */
export const refreshTables = async () => ({});

export default {
  startPolling,
  stopPolling,
  isPollingActive,
  pollForChanges,
  syncNow,
  resetSyncState,
  onUpdate,
  onError,
  getSyncStatus,
  refreshTables,
};
