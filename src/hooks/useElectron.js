/**
 * useElectron Hook
 *
 * Provides access to Electron APIs when running as a desktop app.
 * Returns null/noop functions when running in a browser.
 */

import { useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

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
      alert(`Adurofie PMS Desktop\nVersion: ${version}\n\nA comprehensive pharmacy management system.`);
    });

    // Handle notification clicks (navigate to the specified path)
    api.onNotificationClicked((action) => {
      if (action && typeof action === 'string' && action.startsWith('/')) {
        navigate(action);
      }
    });

    // The main process restarts the backend automatically if it stops
    api.onBackendStatus((status) => {
      if (status?.state === 'restarting') {
        toast.loading('Reconnecting to the data service...', { id: 'backend-status' });
      } else if (status?.state === 'ready') {
        toast.success('Reconnected', { id: 'backend-status' });
      } else if (status?.state === 'failed') {
        toast.error('The data service stopped. Please restart Adurofie PMS.', {
          id: 'backend-status',
          duration: Infinity,
        });
      }
    });

    // Cleanup listeners
    return () => {
      api.removeAllListeners('menu:navigate');
      api.removeAllListeners('menu:newSale');
      api.removeAllListeners('menu:export');
      api.removeAllListeners('menu:checkUpdates');
      api.removeAllListeners('menu:about');
      api.removeAllListeners('notification:clicked');
      api.removeAllListeners('backend:status');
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

  // Show native notification
  const showNotification = useCallback(async (title, options = {}) => {
    if (api) {
      return api.showNotification({ title, ...options });
    }
    // Fallback to browser notification
    if ('Notification' in window && Notification.permission === 'granted') {
      const notification = new Notification(title, options);
      return { success: true, notification };
    }
    return { success: false, message: 'Notifications not available' };
  }, [api]);

  // Check if notifications are supported
  const isNotificationSupported = useCallback(async () => {
    if (api) {
      return api.isNotificationSupported();
    }
    return 'Notification' in window;
  }, [api]);

  // Get list of available printers
  const getPrinters = useCallback(async () => {
    if (api) {
      return api.getPrinters();
    }
    return { success: false, printers: [] };
  }, [api]);

  // Print silently to a specific printer (for thermal receipts)
  const printSilent = useCallback(async (options = {}) => {
    if (api) {
      return api.printSilent(options);
    }
    return { success: false, failureReason: 'Not running in Electron' };
  }, [api]);

  // Save file with native dialog
  const saveFile = useCallback(async (options = {}) => {
    if (api) {
      return api.saveFile(options);
    }
    // Fallback to browser download
    const { data, filename } = options;
    try {
      const blob = typeof data === 'string'
        ? new Blob([data], { type: 'application/octet-stream' })
        : new Blob([data]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }, [api]);

  // Write file directly to path (Electron only)
  const writeFile = useCallback(async (options = {}) => {
    if (api) {
      return api.writeFile(options);
    }
    return { success: false, error: 'Not running in Electron' };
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
    showNotification,
    isNotificationSupported,
    // New native print/file APIs
    getPrinters,
    printSilent,
    saveFile,
    writeFile,
  };
}

export default useElectron;
