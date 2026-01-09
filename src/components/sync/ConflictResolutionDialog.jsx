/**
 * Conflict Resolution Dialog - Phase 6: Enterprise Sync
 *
 * Modal dialog for manually resolving sync conflicts.
 * Shows side-by-side comparison of local and server versions.
 */

import { useState } from 'react';
import conflictResolver, { RESOLUTION_STRATEGY } from '../../services/sync/conflictResolver';
import { resolveConflict as resolveQueueConflict } from '../../services/sync/offlineQueue';

const ConflictResolutionDialog = ({ conflict, onResolved, onCancel }) => {
  const [selectedResolution, setSelectedResolution] = useState(RESOLUTION_STRATEGY.SERVER_WINS);
  const [isResolving, setIsResolving] = useState(false);
  const [customMerge, setCustomMerge] = useState(null);

  if (!conflict) return null;

  const localData = typeof conflict.data === 'string'
    ? JSON.parse(conflict.data || '{}')
    : conflict.data || {};

  const metadata = typeof conflict.metadata === 'string'
    ? JSON.parse(conflict.metadata || '{}')
    : conflict.metadata || {};

  const serverData = metadata.server_version || {};

  // Create diff for display
  const diff = conflictResolver.createConflictDiff(localData, serverData, conflict.entity_type);

  const handleResolve = async () => {
    setIsResolving(true);
    try {
      if (selectedResolution === 'custom' && customMerge) {
        // Apply custom merged data
        await conflictResolver.applyResolution(
          conflict.entity_type,
          conflict.entity_id,
          customMerge
        );
        // Mark queue item as completed
        await resolveQueueConflict(conflict.id, 'server');
      } else {
        // Use standard resolution
        const resolution = selectedResolution === RESOLUTION_STRATEGY.CLIENT_WINS ? 'client' : 'server';
        await resolveQueueConflict(conflict.id, resolution);
      }

      onResolved?.();
    } catch (error) {
      console.error('Failed to resolve conflict:', error);
    } finally {
      setIsResolving(false);
    }
  };

  const formatValue = (value) => {
    if (value === null || value === undefined) return <span className="text-gray-400 italic">null</span>;
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return 'Unknown';
    return new Date(dateStr).toLocaleString();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onCancel} />

      <div className="relative bg-white dark:bg-gray-900 rounded-xl shadow-xl max-w-4xl w-full max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Resolve Conflict
            </h2>
            <p className="text-sm text-gray-500">
              {conflict.entity_type} - {conflict.entity_id}
            </p>
          </div>
          <button
            onClick={onCancel}
            className="p-2 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Conflict Info */}
        <div className="p-4 bg-orange-50 dark:bg-orange-900/20 border-b border-orange-200 dark:border-orange-800">
          <div className="flex items-center gap-2 text-orange-700 dark:text-orange-300">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="font-medium">
              The server has a newer version of this record
            </span>
          </div>
          {conflict.error_message && (
            <p className="mt-1 text-sm text-orange-600 dark:text-orange-400">
              {conflict.error_message}
            </p>
          )}
        </div>

        {/* Comparison */}
        <div className="overflow-auto" style={{ maxHeight: 'calc(90vh - 280px)' }}>
          <div className="grid grid-cols-2 divide-x divide-gray-200 dark:divide-gray-700">
            {/* Local Version */}
            <div className="p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-medium text-gray-900 dark:text-white">Your Changes</h3>
                <span className="text-xs text-gray-500">
                  {formatDate(localData.updated_at || conflict.created_at)}
                </span>
              </div>

              <div className="space-y-3">
                {diff.fields?.map((field) => (
                  <div key={field.field} className="bg-blue-50 dark:bg-blue-900/20 rounded p-3">
                    <div className="text-xs font-medium text-gray-500 uppercase mb-1">
                      {field.field}
                    </div>
                    <div className="text-sm text-gray-900 dark:text-white font-mono break-words">
                      {formatValue(field.localValue)}
                    </div>
                  </div>
                )) || (
                  <div className="text-gray-500 text-sm">No conflicting fields</div>
                )}
              </div>
            </div>

            {/* Server Version */}
            <div className="p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-medium text-gray-900 dark:text-white">Server Version</h3>
                <span className="text-xs text-gray-500">
                  {formatDate(serverData.updated_at)}
                </span>
              </div>

              <div className="space-y-3">
                {diff.fields?.map((field) => (
                  <div key={field.field} className="bg-green-50 dark:bg-green-900/20 rounded p-3">
                    <div className="text-xs font-medium text-gray-500 uppercase mb-1">
                      {field.field}
                    </div>
                    <div className="text-sm text-gray-900 dark:text-white font-mono break-words">
                      {formatValue(field.serverValue)}
                    </div>
                  </div>
                )) || (
                  <div className="text-gray-500 text-sm">No conflicting fields</div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Resolution Options */}
        <div className="p-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800">
          <div className="mb-4">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2 block">
              Resolution Strategy
            </label>
            <div className="grid grid-cols-3 gap-3">
              <button
                onClick={() => setSelectedResolution(RESOLUTION_STRATEGY.SERVER_WINS)}
                className={`p-3 rounded-lg border-2 transition-colors ${
                  selectedResolution === RESOLUTION_STRATEGY.SERVER_WINS
                    ? 'border-green-500 bg-green-50 dark:bg-green-900/20'
                    : 'border-gray-200 dark:border-gray-700 hover:border-gray-300'
                }`}
              >
                <div className="font-medium text-gray-900 dark:text-white">Keep Server</div>
                <div className="text-xs text-gray-500">Discard your changes</div>
              </button>

              <button
                onClick={() => setSelectedResolution(RESOLUTION_STRATEGY.CLIENT_WINS)}
                className={`p-3 rounded-lg border-2 transition-colors ${
                  selectedResolution === RESOLUTION_STRATEGY.CLIENT_WINS
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                    : 'border-gray-200 dark:border-gray-700 hover:border-gray-300'
                }`}
              >
                <div className="font-medium text-gray-900 dark:text-white">Keep Mine</div>
                <div className="text-xs text-gray-500">Overwrite server version</div>
              </button>

              <button
                onClick={() => setSelectedResolution(RESOLUTION_STRATEGY.MERGE)}
                className={`p-3 rounded-lg border-2 transition-colors ${
                  selectedResolution === RESOLUTION_STRATEGY.MERGE
                    ? 'border-purple-500 bg-purple-50 dark:bg-purple-900/20'
                    : 'border-gray-200 dark:border-gray-700 hover:border-gray-300'
                }`}
              >
                <div className="font-medium text-gray-900 dark:text-white">Auto Merge</div>
                <div className="text-xs text-gray-500">Combine changes</div>
              </button>
            </div>
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-3">
            <button
              onClick={onCancel}
              className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleResolve}
              disabled={isResolving}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg transition-colors"
            >
              {isResolving ? 'Resolving...' : 'Apply Resolution'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ConflictResolutionDialog;
