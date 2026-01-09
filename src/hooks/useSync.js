/**
 * Sync Hook - Phase 5: Multi-User Sync
 *
 * React hook for using the sync manager in components.
 * Provides sync status, controls, and automatic updates.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import syncManager from '../services/sync/syncManager';

/**
 * Hook for sync status and controls
 */
export function useSync(options = {}) {
  const { autoStart = false, pollInterval = 30000 } = options;

  const [status, setStatus] = useState(syncManager.getSyncStatus());
  const [syncing, setSyncing] = useState(false);
  const initializedRef = useRef(false);

  // Initialize sync manager and subscribe to updates
  useEffect(() => {
    if (!initializedRef.current) {
      syncManager.initSync();
      initializedRef.current = true;
    }

    // Subscribe to status changes
    const unsubStatus = syncManager.onStatusChange((newStatus) => {
      setStatus(newStatus);
      setSyncing(newStatus.isPolling);
    });

    // Auto-start polling if enabled
    if (autoStart && !syncManager.getSyncStatus().isActive) {
      syncManager.startPolling({ interval: pollInterval });
    }

    return () => {
      unsubStatus();
    };
  }, [autoStart, pollInterval]);

  // Sync now function
  const syncNow = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await syncManager.syncNow();
      return result;
    } finally {
      setSyncing(false);
    }
  }, []);

  // Start polling
  const startPolling = useCallback((interval) => {
    syncManager.startPolling({ interval: interval || pollInterval });
  }, [pollInterval]);

  // Stop polling
  const stopPolling = useCallback(() => {
    syncManager.stopPolling();
  }, []);

  // Pause polling
  const pausePolling = useCallback(() => {
    syncManager.pausePolling();
  }, []);

  // Resume polling
  const resumePolling = useCallback(() => {
    syncManager.resumePolling();
  }, []);

  // Reset sync
  const resetSync = useCallback(() => {
    syncManager.resetSync();
  }, []);

  return {
    status,
    syncing,
    isActive: status.isActive,
    isPaused: status.isPaused,
    lastSyncTime: status.lastSyncTime,
    lastSyncVersion: status.lastSyncVersion,
    error: status.error,
    pendingChanges: status.pendingChanges,
    timeSinceSync: syncManager.getTimeSinceLastSync(),
    syncNow,
    startPolling,
    stopPolling,
    pausePolling,
    resumePolling,
    resetSync,
  };
}

/**
 * Hook for subscribing to sync events
 */
export function useSyncEvents(options = {}) {
  const { onSync, onError, onConflict } = options;

  useEffect(() => {
    const unsubscribers = [];

    if (onSync) {
      unsubscribers.push(syncManager.onSync(onSync));
    }

    if (onError) {
      unsubscribers.push(syncManager.onError(onError));
    }

    if (onConflict) {
      unsubscribers.push(syncManager.onConflict(onConflict));
    }

    return () => {
      unsubscribers.forEach(unsub => unsub());
    };
  }, [onSync, onError, onConflict]);
}

/**
 * Hook for auto-refreshing data on sync
 */
export function useSyncRefresh(refreshFn, deps = []) {
  const refreshRef = useRef(refreshFn);

  // Keep refresh function up to date
  useEffect(() => {
    refreshRef.current = refreshFn;
  }, [refreshFn]);

  // Subscribe to sync events
  useEffect(() => {
    const handleSync = (syncData) => {
      // Check if any of the synced tables are relevant
      if (syncData.appliedChanges > 0) {
        refreshRef.current?.();
      }
    };

    const unsubscribe = syncManager.onSync(handleSync);
    return unsubscribe;
  }, deps);
}

/**
 * Hook for sync-aware data loading
 */
export function useSyncedData(loadFn, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const loadRef = useRef(loadFn);

  // Keep load function up to date
  useEffect(() => {
    loadRef.current = loadFn;
  }, [loadFn]);

  // Load data
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await loadRef.current();
      setData(result);
    } catch (err) {
      setError(err.message || 'Failed to load data');
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial load
  useEffect(() => {
    load();
  }, deps);

  // Refresh on sync
  useSyncRefresh(load, deps);

  return {
    data,
    loading,
    error,
    refresh: load,
    setData,
  };
}

export default {
  useSync,
  useSyncEvents,
  useSyncRefresh,
  useSyncedData,
};
