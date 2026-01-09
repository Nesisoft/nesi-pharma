/**
 * Enterprise Sync Hook - Phase 6
 *
 * Provides React hooks for Enterprise-tier offline sync features.
 * Manages offline queue, conflict resolution, and sync status.
 */

import { useState, useEffect, useCallback } from 'react';
import offlineQueue, {
  QUEUE_STATUS,
  PRIORITY,
  queueOperation,
  processQueue,
  getQueueStats,
  getQueue,
  retryItem,
  removeItem,
  clearCompleted,
  resolveConflict,
  onProcessing,
  isQueueProcessing,
} from '../services/sync/offlineQueue';
import conflictResolver, {
  RESOLUTION_STRATEGY,
  getUnresolvedConflicts,
  batchResolve,
} from '../services/sync/conflictResolver';
import { isBackendAvailable } from '../api/client';

/**
 * Hook for offline queue management
 */
export const useOfflineQueue = () => {
  const [isProcessing, setIsProcessing] = useState(isQueueProcessing());
  const [stats, setStats] = useState(null);
  const [items, setItems] = useState([]);
  const [isOnline, setIsOnline] = useState(true);

  // Load queue data
  const loadQueueData = useCallback(async () => {
    const [queueStats, queueItems, online] = await Promise.all([
      getQueueStats(),
      getQueue({ limit: 50 }),
      isBackendAvailable(),
    ]);

    setStats(queueStats);
    setItems(queueItems);
    setIsOnline(online);
  }, []);

  // Subscribe to processing state and online status
  useEffect(() => {
    loadQueueData();

    const unsubscribe = onProcessing((processing) => {
      setIsProcessing(processing);
      if (!processing) {
        loadQueueData();
      }
    });

    // Check online status periodically
    const onlineCheck = setInterval(async () => {
      const online = await isBackendAvailable();
      setIsOnline(online);

      // Auto-process queue when coming back online
      if (online && !isQueueProcessing()) {
        const currentStats = await getQueueStats();
        if (currentStats.pending > 0) {
          processQueue();
        }
      }
    }, 30000);

    // Listen for browser online/offline events
    const handleOnline = () => {
      setIsOnline(true);
      processQueue();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      unsubscribe();
      clearInterval(onlineCheck);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [loadQueueData]);

  return {
    isProcessing,
    isOnline,
    stats,
    items,
    refresh: loadQueueData,
    processQueue,
    retryItem: async (id) => {
      await retryItem(id);
      await loadQueueData();
    },
    removeItem: async (id) => {
      await removeItem(id);
      await loadQueueData();
    },
    clearCompleted: async () => {
      await clearCompleted();
      await loadQueueData();
    },
  };
};

/**
 * Hook for conflict management
 */
export const useConflicts = () => {
  const [conflicts, setConflicts] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const loadConflicts = useCallback(async () => {
    setIsLoading(true);
    try {
      const unresolvedConflicts = await getUnresolvedConflicts();
      setConflicts(unresolvedConflicts);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConflicts();
  }, [loadConflicts]);

  const resolveOne = useCallback(async (conflictId, resolution) => {
    await resolveConflict(conflictId, resolution);
    await loadConflicts();
  }, [loadConflicts]);

  const resolveAll = useCallback(async (strategy = RESOLUTION_STRATEGY.SERVER_WINS) => {
    if (conflicts.length === 0) return;

    const results = await batchResolve(conflicts, strategy);
    await loadConflicts();
    return results;
  }, [conflicts, loadConflicts]);

  return {
    conflicts,
    isLoading,
    hasConflicts: conflicts.length > 0,
    count: conflicts.length,
    refresh: loadConflicts,
    resolveOne,
    resolveAll,
  };
};

/**
 * Hook for creating offline-capable operations
 */
export const useOfflineOperation = (entityType, operation) => {
  const [isQueued, setIsQueued] = useState(false);
  const [lastQueuedId, setLastQueuedId] = useState(null);

  const execute = useCallback(async (data, options = {}) => {
    const online = await isBackendAvailable();

    if (!online) {
      // Queue the operation
      const queued = await queueOperation({
        entityType,
        entityId: data.id,
        operation,
        data,
        priority: options.priority || PRIORITY.NORMAL,
        metadata: options.metadata || {},
      });

      setIsQueued(true);
      setLastQueuedId(queued.id);

      return {
        ...data,
        _queued: true,
        _queueId: queued.id,
      };
    }

    // Online - execute directly
    setIsQueued(false);
    return options.onlineHandler ? await options.onlineHandler(data) : data;
  }, [entityType, operation]);

  return {
    execute,
    isQueued,
    lastQueuedId,
  };
};

/**
 * Hook for enterprise sync status
 */
export const useEnterpriseSyncStatus = () => {
  const { isOnline, stats, isProcessing } = useOfflineQueue();
  const { hasConflicts, count: conflictCount } = useConflicts();

  const status = {
    isOnline,
    isProcessing,
    hasConflicts,
    conflictCount,
    pendingCount: stats?.pending || 0,
    failedCount: stats?.failed || 0,
    queuedCount: stats?.total || 0,
  };

  // Determine overall status
  if (!isOnline) {
    status.overall = 'offline';
    status.message = `Working offline. ${status.pendingCount} changes pending.`;
  } else if (hasConflicts) {
    status.overall = 'conflict';
    status.message = `${conflictCount} conflict(s) need resolution.`;
  } else if (status.failedCount > 0) {
    status.overall = 'error';
    status.message = `${status.failedCount} operation(s) failed.`;
  } else if (isProcessing) {
    status.overall = 'syncing';
    status.message = 'Syncing changes...';
  } else if (status.pendingCount > 0) {
    status.overall = 'pending';
    status.message = `${status.pendingCount} change(s) waiting to sync.`;
  } else {
    status.overall = 'synced';
    status.message = 'All changes synced.';
  }

  return status;
};

export default {
  useOfflineQueue,
  useConflicts,
  useOfflineOperation,
  useEnterpriseSyncStatus,
};
