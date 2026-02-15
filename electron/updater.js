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
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-updater error:', err);
    sendStatusToWindow(`Update error: ${err.message}`);
    sendEventToWindow('updater:event', {
      type: 'error',
      message: err.message,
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
 * Check for updates manually (shows dialogs)
 */
export function checkForUpdates() {
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Failed to check for updates:', err);
    if (mainWindow) {
      dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Update Check Failed',
        message: 'Could not check for updates.',
        detail: err.message,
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
