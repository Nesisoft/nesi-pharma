/**
 * useElectron Hook
 *
 * Provides access to Electron APIs when running as a desktop app.
 * Returns null/noop functions when running in a browser.
 */

import { useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

/**
 * Check if running in Electron
 */
export function isElectron() {
  return typeof window !== 'undefined' && window.electronAPI?.isElectron === true;
}

/**
 * Get the Electron API (or null if not in Electron)
 */
export function getElectronAPI() {
  if (isElectron()) {
    return window.electronAPI;
  }
  return null;
}

/**
 * Hook for Electron integration
 */
export function useElectron() {
  const navigate = useNavigate();
  const api = getElectronAPI();

  // Setup menu navigation listener
  useEffect(() => {
    if (!api) return;

    // Navigation from menu
    api.onMenuNavigate((path) => {
      navigate(path);
    });

    // New sale shortcut
    api.onMenuNewSale(() => {
      navigate('/pos');
    });

    // Export data
    api.onMenuExport(() => {
      // Navigate to reports/export or trigger export modal
      navigate('/reports');
    });

    // Check updates from menu
    api.onMenuCheckUpdates(() => {
      api.checkForUpdates();
    });

    // About dialog
    api.onMenuAbout(async () => {
      const version = await api.getVersion();
      alert(`PharmaPMS Desktop\nVersion: ${version}\n\nA comprehensive pharmacy management system.`);
    });

    // Cleanup listeners
    return () => {
      api.removeAllListeners('menu:navigate');
      api.removeAllListeners('menu:newSale');
      api.removeAllListeners('menu:export');
      api.removeAllListeners('menu:checkUpdates');
      api.removeAllListeners('menu:about');
    };
  }, [api, navigate]);

  // Print function
  const print = useCallback(async (options = {}) => {
    if (api) {
      return api.print(options);
    }
    // Fallback to browser print
    window.print();
  }, [api]);

  // Print to PDF
  const printToPDF = useCallback(async (options = {}) => {
    if (api) {
      return api.printToPDF(options);
    }
    return null;
  }, [api]);

  // Show save dialog
  const showSaveDialog = useCallback(async (options = {}) => {
    if (api) {
      return api.showSaveDialog(options);
    }
    return { canceled: true };
  }, [api]);

  // Show open dialog
  const showOpenDialog = useCallback(async (options = {}) => {
    if (api) {
      return api.showOpenDialog(options);
    }
    return { canceled: true };
  }, [api]);

  // Open path in file explorer
  const openPath = useCallback(async (path) => {
    if (api) {
      return api.openPath(path);
    }
    return '';
  }, [api]);

  // Get app version
  const getVersion = useCallback(async () => {
    if (api) {
      return api.getVersion();
    }
    return '1.0.0';
  }, [api]);

  // Get app paths
  const getPaths = useCallback(async () => {
    if (api) {
      return api.getPaths();
    }
    return null;
  }, [api]);

  // Check for updates
  const checkForUpdates = useCallback(async () => {
    if (api) {
      return api.checkForUpdates();
    }
    return { success: false, message: 'Not running in Electron' };
  }, [api]);

  return {
    isElectron: !!api,
    platform: api?.platform || 'web',
    print,
    printToPDF,
    showSaveDialog,
    showOpenDialog,
    openPath,
    getVersion,
    getPaths,
    checkForUpdates,
  };
}

export default useElectron;
