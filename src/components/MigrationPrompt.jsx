/**
 * Migration Prompt Component - Phase 3
 *
 * Shows a migration prompt when existing data needs to be migrated
 * to the backend database.
 */

import { useState, useEffect, useCallback } from 'react';
import {
  migrateToBackend,
  getLocalDataCounts,
  getTotalLocalRecords,
  verifyMigration,
  isMigrationComplete,
} from '../utils/migrateToBackend';
import Button from './common/Button';
import Card from './common/Card';
import Alert from './common/Alert';

const MigrationPrompt = ({ onComplete, onSkip }) => {
  const [stage, setStage] = useState('prepare'); // prepare, migrating, verifying, complete, error
  const [localCounts, setLocalCounts] = useState({});
  const [totalRecords, setTotalRecords] = useState(0);
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);

  // Load local data counts on mount
  useEffect(() => {
    const loadCounts = async () => {
      const counts = await getLocalDataCounts();
      setLocalCounts(counts);
      const total = await getTotalLocalRecords();
      setTotalRecords(total);
    };
    loadCounts();
  }, []);

  // Handle migration progress
  const handleProgress = useCallback((progressData) => {
    setProgress(progressData);
  }, []);

  // Start migration
  const handleStartMigration = async () => {
    setStage('migrating');
    setError(null);

    try {
      const migrationResults = await migrateToBackend(handleProgress);
      setResults(migrationResults);

      // Verify migration
      setStage('verifying');
      const verification = await verifyMigration();

      if (verification.verified) {
        setStage('complete');
      } else {
        setStage('complete'); // Still show complete but with warnings
        console.warn('Migration verification found discrepancies:', verification);
      }
    } catch (err) {
      console.error('Migration error:', err);
      setError(err.message);
      setStage('error');
    }
  };

  // Retry migration
  const handleRetry = () => {
    setStage('prepare');
    setError(null);
    setProgress(null);
    setResults(null);
  };

  // Calculate progress percentage
  const getProgressPercentage = () => {
    if (!progress) return 0;
    const tableProgress = (progress.tableIndex / progress.totalTables) * 100;
    const recordProgress = progress.totalRecords > 0
      ? (progress.recordsProcessed / progress.totalRecords) * (100 / progress.totalTables)
      : 0;
    return Math.min(tableProgress + recordProgress, 100);
  };

  // Get non-empty tables for display
  const nonEmptyTables = Object.entries(localCounts)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);

  return (
    <div className="min-h-screen bg-gray-100 dark:bg-gray-900 flex items-center justify-center p-4">
      <Card className="max-w-2xl w-full">
        {/* Header */}
        <div className="text-center mb-6">
          <div className="w-16 h-16 bg-blue-100 dark:bg-blue-900 rounded-full flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            Database Migration Required
          </h1>
          <p className="text-gray-600 dark:text-gray-400 mt-2">
            Your data needs to be migrated to the new backend database system.
          </p>
        </div>

        {/* Prepare Stage */}
        {stage === 'prepare' && (
          <>
            <Alert variant="info" className="mb-4">
              <p className="font-medium">What will happen:</p>
              <ul className="list-disc list-inside mt-2 text-sm">
                <li>Your existing data will be copied to the backend database</li>
                <li>Local data will be preserved as a cache</li>
                <li>This process may take a few minutes</li>
                <li>Do not close the application during migration</li>
              </ul>
            </Alert>

            {/* Data Summary */}
            {totalRecords > 0 && (
              <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4 mb-4">
                <h3 className="font-medium text-gray-900 dark:text-white mb-2">
                  Data to Migrate: {totalRecords.toLocaleString()} records
                </h3>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  {nonEmptyTables.slice(0, 8).map(([table, count]) => (
                    <div key={table} className="flex justify-between text-gray-600 dark:text-gray-400">
                      <span className="capitalize">{table.replace(/_/g, ' ')}</span>
                      <span className="font-medium">{count.toLocaleString()}</span>
                    </div>
                  ))}
                  {nonEmptyTables.length > 8 && (
                    <div className="col-span-2 text-gray-500 text-center">
                      ...and {nonEmptyTables.length - 8} more tables
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex gap-3">
              <Button
                variant="primary"
                className="flex-1"
                onClick={handleStartMigration}
              >
                Start Migration
              </Button>
              {onSkip && (
                <Button
                  variant="secondary"
                  onClick={onSkip}
                >
                  Skip for Now
                </Button>
              )}
            </div>
          </>
        )}

        {/* Migrating Stage */}
        {stage === 'migrating' && (
          <>
            <div className="mb-6">
              {/* Progress bar */}
              <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-4 mb-2">
                <div
                  className="bg-blue-600 h-4 rounded-full transition-all duration-300"
                  style={{ width: `${getProgressPercentage()}%` }}
                />
              </div>

              {/* Progress text */}
              {progress && (
                <div className="text-center">
                  <p className="text-lg font-medium text-gray-900 dark:text-white">
                    {progress.status}
                  </p>
                  <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                    Table {progress.tableIndex + 1} of {progress.totalTables}
                  </p>
                </div>
              )}
            </div>

            <Alert variant="warning">
              Please do not close the application while migration is in progress.
            </Alert>
          </>
        )}

        {/* Verifying Stage */}
        {stage === 'verifying' && (
          <div className="text-center">
            <div className="animate-spin w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full mx-auto mb-4" />
            <p className="text-lg font-medium text-gray-900 dark:text-white">
              Verifying migration...
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Checking data integrity
            </p>
          </div>
        )}

        {/* Complete Stage */}
        {stage === 'complete' && results && (
          <>
            <div className="text-center mb-6">
              <div className="w-16 h-16 bg-green-100 dark:bg-green-900 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-8 h-8 text-green-600 dark:text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                Migration Complete!
              </h2>
            </div>

            {/* Results Summary */}
            <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4 mb-4">
              <div className="grid grid-cols-2 gap-4 text-center">
                <div>
                  <p className="text-3xl font-bold text-green-600 dark:text-green-400">
                    {results.totalImported.toLocaleString()}
                  </p>
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    Records Migrated
                  </p>
                </div>
                {results.totalSkipped > 0 && (
                  <div>
                    <p className="text-3xl font-bold text-yellow-600 dark:text-yellow-400">
                      {results.totalSkipped.toLocaleString()}
                    </p>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      Records Skipped
                    </p>
                  </div>
                )}
              </div>
            </div>

            {results.errors.length > 0 && (
              <Alert variant="warning" className="mb-4">
                <p className="font-medium">Some records could not be migrated:</p>
                <p className="text-sm mt-1">
                  {results.totalSkipped} records were skipped. This may be due to data format issues.
                  You can continue using the application.
                </p>
              </Alert>
            )}

            <Button
              variant="primary"
              className="w-full"
              onClick={onComplete}
            >
              Continue to Application
            </Button>
          </>
        )}

        {/* Error Stage */}
        {stage === 'error' && (
          <>
            <div className="text-center mb-6">
              <div className="w-16 h-16 bg-red-100 dark:bg-red-900 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-8 h-8 text-red-600 dark:text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </div>
              <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                Migration Failed
              </h2>
            </div>

            <Alert variant="danger" className="mb-4">
              <p className="font-medium">Error:</p>
              <p className="text-sm mt-1">{error}</p>
            </Alert>

            <div className="flex gap-3">
              <Button
                variant="primary"
                className="flex-1"
                onClick={handleRetry}
              >
                Try Again
              </Button>
              {onSkip && (
                <Button
                  variant="secondary"
                  onClick={onSkip}
                >
                  Skip for Now
                </Button>
              )}
            </div>
          </>
        )}
      </Card>
    </div>
  );
};

export default MigrationPrompt;
