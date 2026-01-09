/**
 * Offline Queue Service - Phase 6: Enterprise Sync
 *
 * Manages offline operations queue for Enterprise tier.
 * Queues write operations when offline and syncs when connection restored.
 */

import db, { generateId, now } from '../database/db';
import { api, isBackendAvailable } from '../../api/client';

// Queue status constants
export const QUEUE_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CONFLICT: 'conflict',
};

// Operation types
export const OPERATION_TYPES = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
};

// Priority levels
export const PRIORITY = {
  LOW: 1,
  NORMAL: 5,
  HIGH: 10,
  CRITICAL: 20,
};

// Max retry attempts
const MAX_RETRIES = 5;

// Queue state
let isProcessing = false;
let processingCallbacks = [];

/**
 * Add an operation to the offline queue
 */
export const queueOperation = async (options) => {
  const {
    entityType,
    entityId,
    operation,
    data,
    priority = PRIORITY.NORMAL,
    metadata = {},
  } = options;

  const queueItem = {
    id: generateId(),
    entity_type: entityType,
    entity_id: entityId,
    operation,
    data: JSON.stringify(data),
    priority,
    status: QUEUE_STATUS.PENDING,
    retry_count: 0,
    error_message: null,
    metadata: JSON.stringify(metadata),
    created_at: now(),
    processed_at: null,
  };

  await db.sync_queue.add(queueItem);

  // Try to process immediately if online
  const online = await isBackendAvailable();
  if (online) {
    processQueue();
  }

  return queueItem;
};

/**
 * Get pending queue items
 */
export const getPendingQueue = async () => {
  return db.sync_queue
    .where('status')
    .anyOf([QUEUE_STATUS.PENDING, QUEUE_STATUS.FAILED])
    .sortBy('priority');
};

/**
 * Get all queue items
 */
export const getQueue = async (options = {}) => {
  const { status, limit = 100 } = options;

  let query = db.sync_queue.orderBy('created_at').reverse();

  if (status) {
    query = db.sync_queue.where('status').equals(status);
  }

  const items = await query.limit(limit).toArray();

  return items.map(item => ({
    ...item,
    data: JSON.parse(item.data || '{}'),
    metadata: JSON.parse(item.metadata || '{}'),
  }));
};

/**
 * Get queue statistics
 */
export const getQueueStats = async () => {
  const all = await db.sync_queue.toArray();

  return {
    total: all.length,
    pending: all.filter(i => i.status === QUEUE_STATUS.PENDING).length,
    processing: all.filter(i => i.status === QUEUE_STATUS.PROCESSING).length,
    failed: all.filter(i => i.status === QUEUE_STATUS.FAILED).length,
    conflict: all.filter(i => i.status === QUEUE_STATUS.CONFLICT).length,
    completed: all.filter(i => i.status === QUEUE_STATUS.COMPLETED).length,
  };
};

/**
 * Process the offline queue
 */
export const processQueue = async () => {
  if (isProcessing) {
    return { skipped: true, reason: 'Already processing' };
  }

  const online = await isBackendAvailable();
  if (!online) {
    return { skipped: true, reason: 'Offline' };
  }

  isProcessing = true;
  notifyProcessing(true);

  const results = {
    processed: 0,
    failed: 0,
    conflicts: 0,
    errors: [],
  };

  try {
    // Get pending items ordered by priority (highest first) then by created_at
    const pendingItems = await db.sync_queue
      .where('status')
      .anyOf([QUEUE_STATUS.PENDING, QUEUE_STATUS.FAILED])
      .filter(item => item.retry_count < MAX_RETRIES)
      .toArray();

    // Sort by priority descending, then created_at ascending
    pendingItems.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return new Date(a.created_at) - new Date(b.created_at);
    });

    for (const item of pendingItems) {
      try {
        // Mark as processing
        await db.sync_queue.update(item.id, { status: QUEUE_STATUS.PROCESSING });

        // Process the item
        const result = await processQueueItem(item);

        if (result.success) {
          // Mark as completed
          await db.sync_queue.update(item.id, {
            status: QUEUE_STATUS.COMPLETED,
            processed_at: now(),
          });
          results.processed++;
        } else if (result.conflict) {
          // Mark as conflict
          await db.sync_queue.update(item.id, {
            status: QUEUE_STATUS.CONFLICT,
            error_message: result.message,
            metadata: JSON.stringify({
              ...JSON.parse(item.metadata || '{}'),
              server_version: result.serverVersion,
            }),
          });
          results.conflicts++;
        } else {
          // Mark as failed
          await db.sync_queue.update(item.id, {
            status: QUEUE_STATUS.FAILED,
            retry_count: item.retry_count + 1,
            error_message: result.message,
          });
          results.failed++;
          results.errors.push({ id: item.id, error: result.message });
        }
      } catch (error) {
        // Mark as failed
        await db.sync_queue.update(item.id, {
          status: QUEUE_STATUS.FAILED,
          retry_count: item.retry_count + 1,
          error_message: error.message,
        });
        results.failed++;
        results.errors.push({ id: item.id, error: error.message });
      }
    }
  } finally {
    isProcessing = false;
    notifyProcessing(false);
  }

  return results;
};

/**
 * Process a single queue item
 */
const processQueueItem = async (item) => {
  const data = JSON.parse(item.data || '{}');

  try {
    const response = await api.post('/sync/push', {
      entity_type: item.entity_type,
      entity_id: item.entity_id,
      operation: item.operation,
      data,
      client_timestamp: item.created_at,
    });

    if (response.success) {
      return { success: true };
    }

    if (response.conflict) {
      return {
        success: false,
        conflict: true,
        message: response.message,
        serverVersion: response.server_version,
      };
    }

    return { success: false, message: response.error?.message || 'Unknown error' };
  } catch (error) {
    return { success: false, message: error.message };
  }
};

/**
 * Retry a failed queue item
 */
export const retryItem = async (itemId) => {
  await db.sync_queue.update(itemId, {
    status: QUEUE_STATUS.PENDING,
    error_message: null,
  });

  return processQueue();
};

/**
 * Remove a queue item
 */
export const removeItem = async (itemId) => {
  await db.sync_queue.delete(itemId);
};

/**
 * Clear completed items from queue
 */
export const clearCompleted = async () => {
  const completed = await db.sync_queue
    .where('status')
    .equals(QUEUE_STATUS.COMPLETED)
    .toArray();

  await db.sync_queue.bulkDelete(completed.map(i => i.id));

  return completed.length;
};

/**
 * Clear all items from queue
 */
export const clearQueue = async () => {
  await db.sync_queue.clear();
};

/**
 * Resolve a conflict by choosing client or server version
 */
export const resolveConflict = async (itemId, resolution) => {
  const item = await db.sync_queue.get(itemId);
  if (!item || item.status !== QUEUE_STATUS.CONFLICT) {
    throw new Error('Item not found or not in conflict state');
  }

  if (resolution === 'client') {
    // Re-queue with force flag
    const data = JSON.parse(item.data || '{}');
    await db.sync_queue.update(itemId, {
      status: QUEUE_STATUS.PENDING,
      data: JSON.stringify({ ...data, _force: true }),
      error_message: null,
    });

    return processQueue();
  } else if (resolution === 'server') {
    // Discard local changes
    await db.sync_queue.update(itemId, {
      status: QUEUE_STATUS.COMPLETED,
      processed_at: now(),
    });

    // Fetch server version to update local cache
    const metadata = JSON.parse(item.metadata || '{}');
    if (metadata.server_version) {
      const table = db[item.entity_type];
      if (table) {
        await table.put(metadata.server_version);
      }
    }

    return { resolved: true, resolution: 'server' };
  }

  throw new Error('Invalid resolution: must be "client" or "server"');
};

/**
 * Subscribe to processing state changes
 */
export const onProcessing = (callback) => {
  processingCallbacks.push(callback);
  return () => {
    processingCallbacks = processingCallbacks.filter(cb => cb !== callback);
  };
};

const notifyProcessing = (processing) => {
  processingCallbacks.forEach(cb => {
    try { cb(processing); } catch (e) { console.error('Processing callback error:', e); }
  });
};

/**
 * Check if queue is being processed
 */
export const isQueueProcessing = () => isProcessing;

/**
 * Create a queued operation wrapper for services
 */
export const createQueuedOperation = (entityType, operation, serviceFn) => {
  return async (...args) => {
    const online = await isBackendAvailable();

    if (online) {
      // Try direct operation
      try {
        return await serviceFn(...args);
      } catch (error) {
        // If it fails due to network, queue it
        if (error.message?.includes('network') || error.message?.includes('fetch')) {
          console.warn('Direct operation failed, queuing:', error.message);
        } else {
          throw error;
        }
      }
    }

    // Queue the operation for later
    const [data, options = {}] = args;
    const entityId = data.id || generateId();

    await queueOperation({
      entityType,
      entityId,
      operation,
      data: { ...data, id: entityId },
      priority: options.priority || PRIORITY.NORMAL,
      metadata: options.metadata || {},
    });

    // Return optimistic response
    return {
      ...data,
      id: entityId,
      _queued: true,
      _queuedAt: now(),
    };
  };
};

export default {
  QUEUE_STATUS,
  OPERATION_TYPES,
  PRIORITY,
  queueOperation,
  getPendingQueue,
  getQueue,
  getQueueStats,
  processQueue,
  retryItem,
  removeItem,
  clearCompleted,
  clearQueue,
  resolveConflict,
  onProcessing,
  isQueueProcessing,
  createQueuedOperation,
};
