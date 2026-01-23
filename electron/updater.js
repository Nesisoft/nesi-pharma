/**
 * Electron Auto-Updater
 *
 * Handles automatic application updates using electron-updater.
 */

import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import { dialog } from 'electron';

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
  });

  autoUpdater.on('update-available', (info) => {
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

  autoUpdater.on('update-not-available', () => {
    sendStatusToWindow('Application is up to date.');
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-updater error:', err);
    sendStatusToWindow(`Update error: ${err.message}`);
  });

  autoUpdater.on('download-progress', (progressObj) => {
    const message = `Downloading: ${Math.round(progressObj.percent)}%`;
    sendStatusToWindow(message);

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
}

/**
 * Send update status to renderer
 */
function sendStatusToWindow(message) {
  console.log('Update status:', message);
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.send('updater:status', message);
  }
}

/**
 * Check for updates manually
 */
export function checkForUpdates() {
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Failed to check for updates:', err);
    dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Update Check Failed',
      message: 'Could not check for updates.',
      detail: err.message,
    });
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
