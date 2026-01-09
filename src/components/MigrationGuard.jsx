/**
 * Migration Guard Component - Phase 3
 *
 * Wraps the application and checks if data migration is needed.
 * Shows the migration prompt if local data exists but hasn't been migrated.
 */

import { useState, useEffect } from 'react';
import {
  isMigrationComplete,
  isMigrationNeeded,
} from '../utils/migrateToBackend';
import { isBackendAvailable } from '../api/client';
import MigrationPrompt from './MigrationPrompt';

const MigrationGuard = ({ children }) => {
  const [status, setStatus] = useState('checking'); // checking, needed, not_needed, skipped
  const [backendAvailable, setBackendAvailable] = useState(false);

  useEffect(() => {
    const checkMigration = async () => {
      // First check if backend is available
      const available = await isBackendAvailable();
      setBackendAvailable(available);

      if (!available) {
        // If backend is not available, skip migration check
        // App will work in offline mode with IndexedDB
        setStatus('not_needed');
        return;
      }

      // Check if migration has already been completed
      if (isMigrationComplete()) {
        setStatus('not_needed');
        return;
      }

      // Check if there's data to migrate
      const needed = await isMigrationNeeded();
      setStatus(needed ? 'needed' : 'not_needed');
    };

    checkMigration();
  }, []);

  // Handle migration complete
  const handleMigrationComplete = () => {
    setStatus('not_needed');
    // Force a page reload to ensure fresh data from backend
    window.location.reload();
  };

  // Handle skip (user can use offline mode)
  const handleSkip = () => {
    setStatus('skipped');
  };

  // Show loading while checking
  if (status === 'checking') {
    return (
      <div className="min-h-screen bg-gray-100 dark:bg-gray-900 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full mx-auto mb-4" />
          <p className="text-gray-600 dark:text-gray-400">
            Checking system status...
          </p>
        </div>
      </div>
    );
  }

  // Show migration prompt if needed
  if (status === 'needed' && backendAvailable) {
    return (
      <MigrationPrompt
        onComplete={handleMigrationComplete}
        onSkip={handleSkip}
      />
    );
  }

  // Render children (the app) if not needed or skipped
  return children;
};

export default MigrationGuard;
