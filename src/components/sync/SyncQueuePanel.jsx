/**
 * Sync Queue Panel - Phase 6: Enterprise Sync
 *
 * Displays the offline sync queue status and pending operations.
 * Allows users to view, retry, and manage queued operations.
 */

import { useState, useEffect } from 'react';
import offlineQueue, { QUEUE_STATUS, PRIORITY } from '../../services/sync/offlineQueue';

const SyncQueuePanel = ({ isOpen, onClose }) => {
  const [queueItems, setQueueItems] = useState([]);
  const [stats, setStats] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedTab, setSelectedTab] = useState('pending');

  useEffect(() => {
    if (isOpen) {
      loadQueue();
      loadStats();
    }

    // Subscribe to processing state
    const unsubscribe = offlineQueue.onProcessing(setIsProcessing);
    return unsubscribe;
  }, [isOpen]);

  const loadQueue = async () => {
    const items = await offlineQueue.getQueue({ status: getStatusFromTab(selectedTab) });
    setQueueItems(items);
  };

  const loadStats = async () => {
    const queueStats = await offlineQueue.getQueueStats();
    setStats(queueStats);
  };

  const getStatusFromTab = (tab) => {
    switch (tab) {
      case 'pending': return QUEUE_STATUS.PENDING;
      case 'failed': return QUEUE_STATUS.FAILED;
      case 'conflicts': return QUEUE_STATUS.CONFLICT;
      case 'completed': return QUEUE_STATUS.COMPLETED;
      default: return null;
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadQueue();
    }
  }, [selectedTab, isOpen]);

  const handleProcessQueue = async () => {
    await offlineQueue.processQueue();
    await loadQueue();
    await loadStats();
  };

  const handleRetryItem = async (itemId) => {
    await offlineQueue.retryItem(itemId);
    await loadQueue();
    await loadStats();
  };

  const handleRemoveItem = async (itemId) => {
    await offlineQueue.removeItem(itemId);
    await loadQueue();
    await loadStats();
  };

  const handleClearCompleted = async () => {
    await offlineQueue.clearCompleted();
    await loadQueue();
    await loadStats();
  };

  const getPriorityLabel = (priority) => {
    switch (priority) {
      case PRIORITY.CRITICAL: return 'Critical';
      case PRIORITY.HIGH: return 'High';
      case PRIORITY.NORMAL: return 'Normal';
      case PRIORITY.LOW: return 'Low';
      default: return 'Unknown';
    }
  };

  const getPriorityColor = (priority) => {
    switch (priority) {
      case PRIORITY.CRITICAL: return 'text-red-600 bg-red-100 dark:bg-red-900/30';
      case PRIORITY.HIGH: return 'text-orange-600 bg-orange-100 dark:bg-orange-900/30';
      case PRIORITY.NORMAL: return 'text-blue-600 bg-blue-100 dark:bg-blue-900/30';
      case PRIORITY.LOW: return 'text-gray-600 bg-gray-100 dark:bg-gray-800';
      default: return 'text-gray-600 bg-gray-100';
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case QUEUE_STATUS.PENDING: return 'text-yellow-600';
      case QUEUE_STATUS.PROCESSING: return 'text-blue-600';
      case QUEUE_STATUS.COMPLETED: return 'text-green-600';
      case QUEUE_STATUS.FAILED: return 'text-red-600';
      case QUEUE_STATUS.CONFLICT: return 'text-orange-600';
      default: return 'text-gray-600';
    }
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return 'N/A';
    const date = new Date(dateStr);
    return date.toLocaleString();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />

      <div className="absolute right-0 top-0 bottom-0 w-full max-w-lg bg-white dark:bg-gray-900 shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Sync Queue
          </h2>
          <button
            onClick={onClose}
            className="p-2 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Stats */}
        {stats && (
          <div className="grid grid-cols-5 gap-2 p-4 bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
            <div className="text-center">
              <div className="text-2xl font-bold text-gray-900 dark:text-white">{stats.total}</div>
              <div className="text-xs text-gray-500">Total</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-yellow-600">{stats.pending}</div>
              <div className="text-xs text-gray-500">Pending</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-blue-600">{stats.processing}</div>
              <div className="text-xs text-gray-500">Processing</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-red-600">{stats.failed}</div>
              <div className="text-xs text-gray-500">Failed</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-orange-600">{stats.conflict}</div>
              <div className="text-xs text-gray-500">Conflicts</div>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex gap-2 p-4 border-b border-gray-200 dark:border-gray-700">
          <button
            onClick={handleProcessQueue}
            disabled={isProcessing}
            className="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg transition-colors"
          >
            {isProcessing ? 'Processing...' : 'Process Queue'}
          </button>
          <button
            onClick={handleClearCompleted}
            className="px-4 py-2 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 rounded-lg transition-colors"
          >
            Clear Completed
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-200 dark:border-gray-700">
          {['pending', 'failed', 'conflicts', 'completed'].map((tab) => (
            <button
              key={tab}
              onClick={() => setSelectedTab(tab)}
              className={`flex-1 px-4 py-2 text-sm font-medium capitalize transition-colors ${
                selectedTab === tab
                  ? 'text-blue-600 border-b-2 border-blue-600'
                  : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        {/* Queue Items */}
        <div className="flex-1 overflow-y-auto" style={{ maxHeight: 'calc(100vh - 320px)' }}>
          {queueItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-gray-500">
              <svg className="w-12 h-12 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
              <p>No {selectedTab} items</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-200 dark:divide-gray-700">
              {queueItems.map((item) => (
                <div key={item.id} className="p-4 hover:bg-gray-50 dark:hover:bg-gray-800">
                  <div className="flex items-start justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-sm font-medium ${getStatusColor(item.status)}`}>
                          {item.operation.toUpperCase()}
                        </span>
                        <span className="text-sm text-gray-900 dark:text-white">
                          {item.entity_type}
                        </span>
                        <span className={`px-2 py-0.5 text-xs rounded-full ${getPriorityColor(item.priority)}`}>
                          {getPriorityLabel(item.priority)}
                        </span>
                      </div>

                      <div className="text-xs text-gray-500 space-y-1">
                        <div>ID: {item.entity_id}</div>
                        <div>Created: {formatDate(item.created_at)}</div>
                        {item.retry_count > 0 && (
                          <div className="text-orange-600">Retries: {item.retry_count}/5</div>
                        )}
                        {item.error_message && (
                          <div className="text-red-600 break-words">{item.error_message}</div>
                        )}
                      </div>
                    </div>

                    <div className="flex gap-1 ml-4">
                      {(item.status === QUEUE_STATUS.FAILED || item.status === QUEUE_STATUS.CONFLICT) && (
                        <button
                          onClick={() => handleRetryItem(item.id)}
                          className="p-2 text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/30 rounded"
                          title="Retry"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                        </button>
                      )}
                      <button
                        onClick={() => handleRemoveItem(item.id)}
                        className="p-2 text-red-600 hover:bg-red-100 dark:hover:bg-red-900/30 rounded"
                        title="Remove"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SyncQueuePanel;
