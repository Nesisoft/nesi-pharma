/**
 * Sync Status Indicator - Phase 5: Multi-User Sync
 *
 * Displays the current sync status in the UI.
 * Shows sync state, last sync time, and any errors.
 */

import { useState, useEffect } from 'react';
import syncManager from '../../services/sync/syncManager';

const SyncStatusIndicator = ({ className = '', showDetails = false }) => {
  const [status, setStatus] = useState(syncManager.getSyncStatus());
  const [isExpanded, setIsExpanded] = useState(false);

  useEffect(() => {
    // Subscribe to status changes
    const unsubscribe = syncManager.onStatusChange((newStatus) => {
      setStatus(newStatus);
    });

    return unsubscribe;
  }, []);

  // Determine status color and icon
  const getStatusInfo = () => {
    if (status.error) {
      return {
        color: 'text-red-500',
        bgColor: 'bg-red-100 dark:bg-red-900/30',
        icon: (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        ),
        text: 'Sync Error',
      };
    }

    if (status.isPolling) {
      return {
        color: 'text-blue-500',
        bgColor: 'bg-blue-100 dark:bg-blue-900/30',
        icon: (
          <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        ),
        text: 'Syncing...',
      };
    }

    if (status.isPaused) {
      return {
        color: 'text-yellow-500',
        bgColor: 'bg-yellow-100 dark:bg-yellow-900/30',
        icon: (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        ),
        text: 'Paused',
      };
    }

    if (status.isActive) {
      return {
        color: 'text-green-500',
        bgColor: 'bg-green-100 dark:bg-green-900/30',
        icon: (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        ),
        text: 'Synced',
      };
    }

    return {
      color: 'text-gray-400',
      bgColor: 'bg-gray-100 dark:bg-gray-800',
      icon: (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0" />
        </svg>
      ),
      text: 'Offline',
    };
  };

  const statusInfo = getStatusInfo();
  const timeSinceSync = syncManager.getTimeSinceLastSync();

  const handleSyncNow = async () => {
    await syncManager.syncNow();
  };

  const handleTogglePause = () => {
    if (status.isPaused) {
      syncManager.resumePolling();
    } else {
      syncManager.pausePolling();
    }
  };

  if (!showDetails) {
    // Simple indicator
    return (
      <div
        className={`flex items-center gap-1.5 ${statusInfo.color} ${className}`}
        title={`${statusInfo.text}${timeSinceSync ? ` - ${timeSinceSync}` : ''}`}
      >
        {statusInfo.icon}
        <span className="text-xs hidden sm:inline">{statusInfo.text}</span>
      </div>
    );
  }

  // Detailed indicator with dropdown
  return (
    <div className={`relative ${className}`}>
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className={`flex items-center gap-2 px-3 py-1.5 rounded-lg ${statusInfo.bgColor} ${statusInfo.color} transition-colors`}
      >
        {statusInfo.icon}
        <span className="text-sm font-medium">{statusInfo.text}</span>
        <svg
          className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isExpanded && (
        <div className="absolute right-0 top-full mt-2 w-64 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 z-50">
          <div className="p-4">
            <h4 className="font-medium text-gray-900 dark:text-white mb-3">Sync Status</h4>

            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500 dark:text-gray-400">Status</span>
                <span className={statusInfo.color}>{statusInfo.text}</span>
              </div>

              <div className="flex justify-between">
                <span className="text-gray-500 dark:text-gray-400">Last Sync</span>
                <span className="text-gray-900 dark:text-white">
                  {timeSinceSync || 'Never'}
                </span>
              </div>

              <div className="flex justify-between">
                <span className="text-gray-500 dark:text-gray-400">Version</span>
                <span className="text-gray-900 dark:text-white font-mono text-xs">
                  {status.lastSyncVersion}
                </span>
              </div>

              {status.pendingChanges > 0 && (
                <div className="flex justify-between">
                  <span className="text-gray-500 dark:text-gray-400">Pending</span>
                  <span className="text-yellow-600 dark:text-yellow-400">
                    {status.pendingChanges} changes
                  </span>
                </div>
              )}

              {status.error && (
                <div className="mt-2 p-2 bg-red-50 dark:bg-red-900/20 rounded text-red-600 dark:text-red-400 text-xs">
                  {status.error}
                </div>
              )}
            </div>

            <div className="flex gap-2 mt-4 pt-3 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={handleSyncNow}
                disabled={status.isPolling}
                className="flex-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm rounded transition-colors"
              >
                Sync Now
              </button>

              <button
                onClick={handleTogglePause}
                className={`px-3 py-1.5 text-sm rounded transition-colors ${
                  status.isPaused
                    ? 'bg-green-600 hover:bg-green-700 text-white'
                    : 'bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300'
                }`}
              >
                {status.isPaused ? 'Resume' : 'Pause'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SyncStatusIndicator;
