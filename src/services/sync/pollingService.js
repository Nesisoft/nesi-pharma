/**
 * Polling Service - Phase 4/5: Cache Refresh & Multi-User Sync
 *
 * Provides background polling for cache updates.
 * Used by Professional tier for multi-user sync.
 */

import { api, isBackendAvailable } from '../../api/client';
import db from '../database/db';

// Default polling interval (30 seconds)
const DEFAULT_POLL_INTERVAL = 30000;

// Tables to sync
const SYNC_TABLES = [
  'products',
  'product_categories',
  'inventory',
  'customers',
  'suppliers',
  'sales',
  'purchase_orders',
  'goods_receipts',
];

// Polling state
let pollInterval = null;
let lastSyncTime = 0;
let isPolling = false;
let pollCallbacks = [];

/**
 * Start background polling for changes
 * @param {Object} options - Polling options
 * @param {number} options.interval - Polling interval in ms (default: 30000)
 * @param {Function} options.onUpdate - Callback when updates are received
 * @param {Function} options.onError - Callback when polling fails
 */
export const startPolling = (options = {}) => {
  const {
    interval = DEFAULT_POLL_INTERVAL,
    onUpdate = null,
    onError = null,
  } = options;

  if (pollInterval) {
    console.warn('Polling already started');
    return;
  }

  // Add callbacks
  if (onUpdate) pollCallbacks.push({ type: 'update', fn: onUpdate });
  if (onError) pollCallbacks.push({ type: 'error', fn: onError });

  // Initialize last sync time
  lastSyncTime = getLastSyncTime();

  // Start polling
  pollInterval = setInterval(async () => {
    await pollForChanges();
  }, interval);

  // Do initial poll
  pollForChanges();

  console.log(`Polling started with ${interval}ms interval`);
};

/**
 * Stop background polling
 */
export const stopPolling = () => {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
    pollCallbacks = [];
    console.log('Polling stopped');
  }
};

/**
 * Check if polling is active
 */
export const isPollingActive = () => {
  return pollInterval !== null;
};

/**
 * Poll for changes from the server
 */
export const pollForChanges = async () => {
  if (isPolling) {
    return; // Already polling
  }

  isPolling = true;

  try {
    const backendAvailable = await isBackendAvailable();
    if (!backendAvailable) {
      isPolling = false;
      return;
    }

    const response = await api.get('/sync/changes', { since: lastSyncTime });

    if (!response.success || !response.data) {
      isPolling = false;
      return;
    }

    const { changes, server_time } = response.data;
    let hasUpdates = false;

    // Process changes for each table
    for (const [table, records] of Object.entries(changes)) {
      if (records && records.length > 0) {
        hasUpdates = true;

        // Update local cache
        const dbTable = db[table];
        if (dbTable) {
          await dbTable.bulkPut(records);
        }

        console.log(`Synced ${records.length} records for ${table}`);
      }
    }

    // Update last sync time
    if (server_time) {
      lastSyncTime = server_time;
      saveLastSyncTime(server_time);
    }

    // Notify callbacks
    if (hasUpdates) {
      notifyCallbacks('update', { changes, server_time });
    }
  } catch (error) {
    console.warn('Polling failed:', error.message);
    notifyCallbacks('error', error);
  } finally {
    isPolling = false;
  }
};

/**
 * Force a sync now (bypass interval)
 */
export const syncNow = async () => {
  return pollForChanges();
};

/**
 * Get last sync time from storage
 */
const getLastSyncTime = () => {
  try {
    const saved = localStorage.getItem('nesi_last_sync_time');
    return saved ? parseInt(saved, 10) : 0;
  } catch {
    return 0;
  }
};

/**
 * Save last sync time to storage
 */
const saveLastSyncTime = (time) => {
  try {
    localStorage.setItem('nesi_last_sync_time', time.toString());
  } catch {
    // Ignore storage errors
  }
};

/**
 * Reset sync state
 */
export const resetSyncState = () => {
  lastSyncTime = 0;
  localStorage.removeItem('nesi_last_sync_time');
};

/**
 * Notify registered callbacks
 */
const notifyCallbacks = (type, data) => {
  for (const callback of pollCallbacks) {
    if (callback.type === type) {
      try {
        callback.fn(data);
      } catch (e) {
        console.error('Callback error:', e);
      }
    }
  }
};

/**
 * Add a callback for updates
 */
export const onUpdate = (callback) => {
  pollCallbacks.push({ type: 'update', fn: callback });
  return () => {
    pollCallbacks = pollCallbacks.filter(cb => cb.fn !== callback);
  };
};

/**
 * Add a callback for errors
 */
export const onError = (callback) => {
  pollCallbacks.push({ type: 'error', fn: callback });
  return () => {
    pollCallbacks = pollCallbacks.filter(cb => cb.fn !== callback);
  };
};

/**
 * Get sync status
 */
export const getSyncStatus = () => {
  return {
    isPolling: isPollingActive(),
    lastSyncTime: lastSyncTime,
    lastSyncDate: lastSyncTime ? new Date(lastSyncTime).toISOString() : null,
  };
};

/**
 * Refresh specific tables
 */
export const refreshTables = async (tables = SYNC_TABLES) => {
  const backendAvailable = await isBackendAvailable();
  if (!backendAvailable) {
    throw new Error('Backend not available');
  }

  const results = {};

  for (const table of tables) {
    try {
      // Map table names to API endpoints
      const endpointMap = {
        products: '/products',
        product_categories: '/product-categories',
        inventory: '/inventory',
        customers: '/customers',
        suppliers: '/suppliers',
        sales: '/sales',
        purchase_orders: '/purchase-orders',
        goods_receipts: '/goods-receipts',
      };

      const endpoint = endpointMap[table];
      if (!endpoint) continue;

      const response = await api.get(endpoint, { limit: 1000 });
      const records = response.data || [];

      if (records.length > 0 && db[table]) {
        await db[table].bulkPut(records);
      }

      results[table] = { success: true, count: records.length };
    } catch (error) {
      results[table] = { success: false, error: error.message };
    }
  }

  return results;
};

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
