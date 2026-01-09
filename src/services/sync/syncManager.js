/**
 * Sync Manager - Phase 5: Multi-User Sync (Professional Tier)
 *
 * Advanced sync manager with version-based change tracking,
 * automatic conflict detection, and real-time cache updates.
 */

import { api, isBackendAvailable } from '../../api/client';
import db from '../database/db';

// Sync configuration
const DEFAULT_POLL_INTERVAL = 30000; // 30 seconds
const MIN_POLL_INTERVAL = 5000; // 5 seconds
const MAX_POLL_INTERVAL = 120000; // 2 minutes
const RETRY_BACKOFF_MULTIPLIER = 1.5;

// Generate a unique client ID
const getClientId = () => {
  let clientId = localStorage.getItem('nesi_client_id');
  if (!clientId) {
    clientId = `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    localStorage.setItem('nesi_client_id', clientId);
  }
  return clientId;
};

// Sync state
let syncState = {
  isInitialized: false,
  isPolling: false,
  isPaused: false,
  lastSyncVersion: 0,
  lastSyncTime: null,
  pollInterval: DEFAULT_POLL_INTERVAL,
  pollTimer: null,
  retryCount: 0,
  error: null,
  pendingChanges: 0,
};

// Event callbacks
const callbacks = {
  onSync: [],
  onError: [],
  onStatusChange: [],
  onConflict: [],
};

/**
 * Initialize the sync manager
 */
export const initSync = async () => {
  if (syncState.isInitialized) return;

  // Load last sync version from storage
  const savedVersion = localStorage.getItem('nesi_sync_version');
  if (savedVersion) {
    syncState.lastSyncVersion = parseInt(savedVersion, 10);
  }

  const savedTime = localStorage.getItem('nesi_last_sync_time');
  if (savedTime) {
    syncState.lastSyncTime = new Date(savedTime);
  }

  syncState.isInitialized = true;
  notifyStatusChange();

  console.log('Sync manager initialized', {
    clientId: getClientId(),
    lastVersion: syncState.lastSyncVersion,
  });
};

/**
 * Start automatic polling
 */
export const startPolling = (options = {}) => {
  const { interval = DEFAULT_POLL_INTERVAL, immediate = true } = options;

  if (syncState.pollTimer) {
    console.warn('Polling already active');
    return;
  }

  syncState.pollInterval = Math.max(MIN_POLL_INTERVAL, Math.min(interval, MAX_POLL_INTERVAL));
  syncState.isPaused = false;

  // Start the poll loop
  const poll = async () => {
    if (syncState.isPaused) return;

    await performSync();

    // Schedule next poll
    syncState.pollTimer = setTimeout(poll, syncState.pollInterval);
  };

  if (immediate) {
    poll();
  } else {
    syncState.pollTimer = setTimeout(poll, syncState.pollInterval);
  }

  notifyStatusChange();
  console.log(`Polling started with ${syncState.pollInterval}ms interval`);
};

/**
 * Stop automatic polling
 */
export const stopPolling = () => {
  if (syncState.pollTimer) {
    clearTimeout(syncState.pollTimer);
    syncState.pollTimer = null;
  }
  notifyStatusChange();
  console.log('Polling stopped');
};

/**
 * Pause polling (temporary stop)
 */
export const pausePolling = () => {
  syncState.isPaused = true;
  notifyStatusChange();
};

/**
 * Resume polling
 */
export const resumePolling = () => {
  syncState.isPaused = false;
  notifyStatusChange();
};

/**
 * Perform a sync operation
 */
export const performSync = async () => {
  if (syncState.isPolling) {
    return { skipped: true, reason: 'Already syncing' };
  }

  syncState.isPolling = true;
  syncState.error = null;
  notifyStatusChange();

  try {
    const backendAvailable = await isBackendAvailable();
    if (!backendAvailable) {
      throw new Error('Backend not available');
    }

    // Use version-based sync (v2 endpoint)
    const response = await api.get('/sync/changes-v2', {
      since_version: syncState.lastSyncVersion,
      client_id: getClientId(),
    });

    if (!response.success) {
      throw new Error(response.error?.message || 'Sync failed');
    }

    const { changes, total_changes, current_version, has_more } = response.data;

    // Apply changes to local cache
    let appliedChanges = 0;
    for (const [table, records] of Object.entries(changes)) {
      if (records && records.length > 0) {
        const dbTable = db[table];
        if (dbTable) {
          await dbTable.bulkPut(records);
          appliedChanges += records.length;
        }
      }
    }

    // Update sync state
    syncState.lastSyncVersion = current_version;
    syncState.lastSyncTime = new Date();
    syncState.retryCount = 0;
    syncState.pendingChanges = has_more ? total_changes : 0;

    // Persist sync state
    localStorage.setItem('nesi_sync_version', current_version.toString());
    localStorage.setItem('nesi_last_sync_time', syncState.lastSyncTime.toISOString());

    // Notify callbacks
    if (appliedChanges > 0) {
      notifySync({ changes, appliedChanges, currentVersion: current_version });
    }

    syncState.isPolling = false;
    notifyStatusChange();

    // If there are more changes, sync again immediately
    if (has_more) {
      setTimeout(() => performSync(), 100);
    }

    return {
      success: true,
      appliedChanges,
      currentVersion: current_version,
      hasMore: has_more,
    };
  } catch (error) {
    console.error('Sync error:', error);

    syncState.error = error.message;
    syncState.retryCount++;
    syncState.isPolling = false;

    // Increase poll interval on repeated failures
    if (syncState.retryCount > 3) {
      syncState.pollInterval = Math.min(
        syncState.pollInterval * RETRY_BACKOFF_MULTIPLIER,
        MAX_POLL_INTERVAL
      );
    }

    notifyError(error);
    notifyStatusChange();

    return { success: false, error: error.message };
  }
};

/**
 * Force an immediate sync
 */
export const syncNow = async () => {
  return performSync();
};

/**
 * Get current sync status
 */
export const getSyncStatus = () => {
  return {
    isInitialized: syncState.isInitialized,
    isPolling: syncState.isPolling,
    isPaused: syncState.isPaused,
    isActive: syncState.pollTimer !== null,
    lastSyncVersion: syncState.lastSyncVersion,
    lastSyncTime: syncState.lastSyncTime,
    pollInterval: syncState.pollInterval,
    retryCount: syncState.retryCount,
    error: syncState.error,
    pendingChanges: syncState.pendingChanges,
    clientId: getClientId(),
  };
};

/**
 * Get sync status from server
 */
export const getServerSyncStatus = async () => {
  try {
    const response = await api.get('/sync/status', {
      client_id: getClientId(),
    });

    if (response.success) {
      return response.data;
    }
    return null;
  } catch (error) {
    console.error('Failed to get server sync status:', error);
    return null;
  }
};

/**
 * Reset sync state
 */
export const resetSync = () => {
  stopPolling();

  syncState = {
    isInitialized: false,
    isPolling: false,
    isPaused: false,
    lastSyncVersion: 0,
    lastSyncTime: null,
    pollInterval: DEFAULT_POLL_INTERVAL,
    pollTimer: null,
    retryCount: 0,
    error: null,
    pendingChanges: 0,
  };

  localStorage.removeItem('nesi_sync_version');
  localStorage.removeItem('nesi_last_sync_time');

  notifyStatusChange();
};

/**
 * Set poll interval
 */
export const setPollInterval = (interval) => {
  syncState.pollInterval = Math.max(MIN_POLL_INTERVAL, Math.min(interval, MAX_POLL_INTERVAL));

  // Restart polling with new interval if active
  if (syncState.pollTimer) {
    stopPolling();
    startPolling({ interval: syncState.pollInterval, immediate: false });
  }
};

// ============================================================================
// Event Handlers
// ============================================================================

/**
 * Subscribe to sync events
 */
export const onSync = (callback) => {
  callbacks.onSync.push(callback);
  return () => {
    callbacks.onSync = callbacks.onSync.filter(cb => cb !== callback);
  };
};

/**
 * Subscribe to error events
 */
export const onError = (callback) => {
  callbacks.onError.push(callback);
  return () => {
    callbacks.onError = callbacks.onError.filter(cb => cb !== callback);
  };
};

/**
 * Subscribe to status change events
 */
export const onStatusChange = (callback) => {
  callbacks.onStatusChange.push(callback);
  return () => {
    callbacks.onStatusChange = callbacks.onStatusChange.filter(cb => cb !== callback);
  };
};

/**
 * Subscribe to conflict events
 */
export const onConflict = (callback) => {
  callbacks.onConflict.push(callback);
  return () => {
    callbacks.onConflict = callbacks.onConflict.filter(cb => cb !== callback);
  };
};

// Internal notification functions
const notifySync = (data) => {
  callbacks.onSync.forEach(cb => {
    try { cb(data); } catch (e) { console.error('Sync callback error:', e); }
  });
};

const notifyError = (error) => {
  callbacks.onError.forEach(cb => {
    try { cb(error); } catch (e) { console.error('Error callback error:', e); }
  });
};

const notifyStatusChange = () => {
  const status = getSyncStatus();
  callbacks.onStatusChange.forEach(cb => {
    try { cb(status); } catch (e) { console.error('Status callback error:', e); }
  });
};

const notifyConflict = (conflict) => {
  callbacks.onConflict.forEach(cb => {
    try { cb(conflict); } catch (e) { console.error('Conflict callback error:', e); }
  });
};

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Check if we're behind the server
 */
export const isBehindServer = async () => {
  const serverStatus = await getServerSyncStatus();
  if (!serverStatus) return false;

  return serverStatus.currentVersion > syncState.lastSyncVersion;
};

/**
 * Get time since last sync
 */
export const getTimeSinceLastSync = () => {
  if (!syncState.lastSyncTime) return null;

  const now = new Date();
  const diff = now - syncState.lastSyncTime;

  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} minutes ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} hours ago`;
  return `${Math.floor(diff / 86400000)} days ago`;
};

/**
 * Acknowledge current sync version with server
 */
export const acknowledgeSync = async () => {
  try {
    await api.post('/sync/ack', {
      client_id: getClientId(),
      sync_version: syncState.lastSyncVersion,
    });
    return true;
  } catch (error) {
    console.error('Failed to acknowledge sync:', error);
    return false;
  }
};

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
