/**
 * Offline Queue Service - Stubbed for API-Only Mode
 *
 * This module is stubbed out. Enterprise sync will be designed later.
 * All functions are no-ops that maintain the same interface.
 */

import { createLogger } from '../../utils/logger';

const log = createLogger('offlineQueue');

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

/**
 * Add an operation to the offline queue (no-op)
 */
export const queueOperation = async () => {
  log.warn('Offline queue: Enterprise sync not enabled');
  throw new Error('Offline operations not available. Enterprise sync not enabled.');
};

/**
 * Get pending queue items (always empty)
 */
export const getPendingQueue = async () => [];

/**
 * Get all queue items (always empty)
 */
export const getQueue = async () => [];

/**
 * Get queue statistics (always zero)
 */
export const getQueueStats = async () => ({
  total: 0,
  pending: 0,
  processing: 0,
  failed: 0,
  conflict: 0,
  completed: 0,
});

/**
 * Process the offline queue (no-op)
 */
export const processQueue = async () => ({
  skipped: true,
  reason: 'Enterprise sync not enabled',
  processed: 0,
  failed: 0,
  conflicts: 0,
  errors: [],
});

/**
 * Retry a failed queue item (no-op)
 */
export const retryItem = async () => {
  throw new Error('Enterprise sync not enabled');
};

/**
 * Remove a queue item (no-op)
 */
export const removeItem = async () => {
  return;
};

/**
 * Clear completed items from queue (no-op)
 */
export const clearCompleted = async () => 0;

/**
 * Clear all items from queue (no-op)
 */
export const clearQueue = async () => {
  return;
};

/**
 * Resolve a conflict (no-op)
 */
export const resolveConflict = async () => {
  throw new Error('Enterprise sync not enabled');
};

/**
 * Subscribe to processing state changes (no-op)
 */
export const onProcessing = () => () => {};

/**
 * Check if queue is being processed (always false)
 */
export const isQueueProcessing = () => false;

/**
 * Create a queued operation wrapper for services (passthrough - no queuing)
 */
export const createQueuedOperation = (entityType, operation, serviceFn) => {
  return serviceFn;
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
