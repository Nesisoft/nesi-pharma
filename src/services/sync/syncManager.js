/**
 * Sync Manager - Stubbed for API-Only Mode
 *
 * This module is stubbed out. Enterprise sync will be designed later.
 * All functions are no-ops that maintain the same interface.
 */

import { createLogger } from '../../utils/logger';

const log = createLogger('syncManager');

// Sync configuration (kept for interface compatibility)
const DEFAULT_POLL_INTERVAL = 30000;

// Sync state (always returns inactive)
const syncState = {
  isInitialized: false,
  isPolling: false,
  isPaused: true,
  lastSyncVersion: 0,
  lastSyncTime: null,
  pollInterval: DEFAULT_POLL_INTERVAL,
  pollTimer: null,
  retryCount: 0,
  error: null,
  pendingChanges: 0,
};

// Generate a unique client ID
const getClientId = () => {
  let clientId = localStorage.getItem('nesi_client_id');
  if (!clientId) {
    clientId = `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    localStorage.setItem('nesi_client_id', clientId);
  }
  return clientId;
};

/**
 * Initialize the sync manager (no-op)
 */
export const initSync = async () => {
  log.info('Sync manager: Enterprise sync not enabled');
  return;
};

/**
 * Start automatic polling (no-op)
 */
export const startPolling = () => {
  log.info('Sync polling: Enterprise sync not enabled');
  return;
};

/**
 * Stop automatic polling (no-op)
 */
export const stopPolling = () => {
  return;
};

/**
 * Pause polling (no-op)
 */
export const pausePolling = () => {
  return;
};

/**
 * Resume polling (no-op)
 */
export const resumePolling = () => {
  return;
};

/**
 * Perform a sync operation (no-op)
 */
export const performSync = async () => {
  return { skipped: true, reason: 'Enterprise sync not enabled' };
};

/**
 * Force an immediate sync (no-op)
 */
export const syncNow = async () => {
  return { skipped: true, reason: 'Enterprise sync not enabled' };
};

/**
 * Get current sync status
 */
export const getSyncStatus = () => {
  return {
    isInitialized: false,
    isPolling: false,
    isPaused: true,
    isActive: false,
    lastSyncVersion: 0,
    lastSyncTime: null,
    pollInterval: DEFAULT_POLL_INTERVAL,
    retryCount: 0,
    error: 'Enterprise sync not enabled',
    pendingChanges: 0,
    clientId: getClientId(),
  };
};

/**
 * Get sync status from server (no-op)
 */
export const getServerSyncStatus = async () => {
  return null;
};

/**
 * Reset sync state (no-op)
 */
export const resetSync = () => {
  localStorage.removeItem('nesi_sync_version');
  localStorage.removeItem('nesi_last_sync_time');
};

/**
 * Set poll interval (no-op)
 */
export const setPollInterval = () => {
  return;
};

// Event Handlers (all return no-op unsubscribe functions)

export const onSync = () => () => {};
export const onError = () => () => {};
export const onStatusChange = () => () => {};
export const onConflict = () => () => {};

/**
 * Check if we're behind the server (always false)
 */
export const isBehindServer = async () => false;

/**
 * Get time since last sync (null - never synced)
 */
export const getTimeSinceLastSync = () => null;

/**
 * Acknowledge current sync version (no-op)
 */
export const acknowledgeSync = async () => false;

export { getClientId };

export default {
  initSync,
  startPolling,
  stopPolling,
  pausePolling,
  resumePolling,
  performSync,
  syncNow,
  getSyncStatus,
  getServerSyncStatus,
  resetSync,
  setPollInterval,
  onSync,
  onError,
  onStatusChange,
  onConflict,
  isBehindServer,
  getTimeSinceLastSync,
  acknowledgeSync,
  getClientId,
};
