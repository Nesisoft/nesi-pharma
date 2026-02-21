/**
 * Electron Auto-Updater
 *
 * Handles automatic application updates using electron-updater.
 * Sends structured events to the renderer for UI display.
 */

import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import { dialog, ipcMain } from 'electron';

let mainWindow = null;
let isManualCheck = false;

/**
 * Initialize the auto-updater
 */
export function initUpdater(window) {
  mainWindow = window;

  // Configure updater
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  // Event handlers
  autoUpdater.on('checking-for-update', () => {
    sendStatusToWindow('Checking for updates...');
    sendEventToWindow('updater:event', { type: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    sendStatusToWindow(`Update available: v${info.version}`);
    sendEventToWindow('updater:event', {
      type: 'available',
      version: info.version,
      releaseDate: info.releaseDate,
      releaseNotes: info.releaseNotes,
    });

    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Update Available',
      message: `A new version (${info.version}) is available.`,
      detail: 'Would you like to download it now?',
      buttons: ['Download', 'Later'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) {
        autoUpdater.downloadUpdate();
      }
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    sendStatusToWindow('Application is up to date.');
    sendEventToWindow('updater:event', {
      type: 'not-available',
      version: info.version,
    });

    // Show confirmation dialog only for manual checks
    if (isManualCheck && mainWindow) {
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'No Updates Available',
        message: 'You are running the latest version.',
        detail: `Current version: v${info.version}`,
        buttons: ['OK'],
      });
    }
    isManualCheck = false;
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-updater error:', err);
    const friendlyMessage = getUpdateErrorMessage(err);
    sendStatusToWindow(`Update error: ${friendlyMessage}`);
    sendEventToWindow('updater:event', {
      type: 'error',
      message: friendlyMessage,
    });
  });

  autoUpdater.on('download-progress', (progressObj) => {
    const message = `Downloading: ${Math.round(progressObj.percent)}%`;
    sendStatusToWindow(message);
    sendEventToWindow('updater:event', {
      type: 'progress',
      percent: progressObj.percent,
      bytesPerSecond: progressObj.bytesPerSecond,
      transferred: progressObj.transferred,
      total: progressObj.total,
    });

    // Update window progress bar
    if (mainWindow) {
      mainWindow.setProgressBar(progressObj.percent / 100);
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    // Clear progress bar
    if (mainWindow) {
      mainWindow.setProgressBar(-1);
    }

    sendStatusToWindow(`Update v${info.version} ready to install`);
    sendEventToWindow('updater:event', {
      type: 'downloaded',
      version: info.version,
    });

    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Update Ready',
      message: `Version ${info.version} has been downloaded.`,
      detail: 'The application will restart to apply the update.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) {
        autoUpdater.quitAndInstall();
      }
    });
  });

  // IPC handlers for renderer-triggered update actions
  ipcMain.handle('updater:download', () => {
    autoUpdater.downloadUpdate();
    return { success: true };
  });

  ipcMain.handle('updater:install', () => {
    autoUpdater.quitAndInstall();
    return { success: true };
  });
}

/**
 * Send update status message to renderer
 */
function sendStatusToWindow(message) {
  console.log('Update status:', message);
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.send('updater:status', message);
  }
}

/**
 * Send structured event to renderer
 */
function sendEventToWindow(channel, data) {
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.send(channel, data);
  }
}

/**
 * Get a user-friendly error message from updater errors
 */
function getUpdateErrorMessage(err) {
  const msg = err.message || String(err);

  if (msg.includes('404') || msg.includes('Not Found')) {
    return 'No published releases found. Updates will be available once a release is published on GitHub.';
  }
  if (msg.includes('net::') || msg.includes('ENOTFOUND') || msg.includes('ECONNREFUSED') || msg.includes('network')) {
    return 'Network error. Please check your internet connection and try again.';
  }
  if (msg.includes('403') || msg.includes('Forbidden')) {
    return 'Access denied when checking for updates. The repository may be private.';
  }
  if (msg.includes('ENOENT') || msg.includes('Cannot find')) {
    return 'Update configuration error. Please contact support.';
  }

  // Truncate excessively long messages (e.g., raw HTTP response dumps)
  if (msg.length > 200) {
    const firstLine = msg.split('\n')[0];
    return firstLine.length > 200 ? firstLine.slice(0, 200) + '...' : firstLine;
  }

  return msg;
}

/**
 * Check for updates manually (shows dialogs)
 */
export function checkForUpdates() {
  isManualCheck = true;
  autoUpdater.checkForUpdates().catch((err) => {
    isManualCheck = false;
    console.error('Failed to check for updates:', err);
    const friendlyMessage = getUpdateErrorMessage(err);
    if (mainWindow) {
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Update Check',
        message: 'Could not check for updates.',
        detail: friendlyMessage,
      });
    }
  });
}

/**
 * Check for updates silently (on startup)
 */
export function checkForUpdatesSilent() {
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Silent update check failed:', err);
  });
}
