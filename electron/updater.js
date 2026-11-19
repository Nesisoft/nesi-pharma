/**
 * Electron Auto-Updater
 *
 * Handles automatic application updates using electron-updater.
 * Sends structured events to the renderer for UI display.
 */

import pkg from 'electron-updater';
const { autoUpdater } = pkg;
import { dialog, ipcMain } from 'electron';
import { installUpdateWhenSafe, liveWindow } from './updateInstall.js';
import { createUpdateFlow } from './updateFlow.js';

// The main window, asked for each time: it is gone once the app has closed
// it, while a download may still be running
let getWindow = () => null;
let hooks = {
  // The backend's backup or restore job ({ job, phase })
  getJob: () => ({ job: null, phase: null }),
  // The app is closing (it may be backing up with its window hidden)
  isClosing: () => false,
  // Called just before quitAndInstall()
  onInstall: () => {},
};
let isManualCheck = false;
// Ask, download once, ask to restart (electron/updateFlow.js)
let flow = null;

function currentWindow() {
  return liveWindow(getWindow);
}

// A message box over the main window, or on its own if there is none
function showMessage(options) {
  const win = currentWindow();
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}

/**
 * Install the downloaded update now, unless a restore is running (see
 * electron/updateInstall.js)
 */
function installUpdate() {
  return installUpdateWhenSafe({
    getJob: hooks.getJob,
    postpone: (notice) =>
      showMessage({ type: 'info', title: notice.title, message: notice.message, detail: notice.detail, buttons: ['OK'] }),
    markUpdateQuit: hooks.onInstall,
    quitAndInstall: () => autoUpdater.quitAndInstall(),
  });
}

/**
 * Initialize the auto-updater. windowGetter returns the main window (or
 * null); options: { getJob, isClosing, onInstall } (see hooks above).
 */
export function initUpdater(windowGetter, options = {}) {
  getWindow = windowGetter;
  hooks = { ...hooks, ...options };

  // Configure updater
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  flow = createUpdateFlow({
    askDownload: (version) =>
      showMessage({
        type: 'info',
        title: 'Update Available',
        message: `A new version (${version}) is available.`,
        detail:
          'Would you like to download it now? It downloads in the background: you can keep working, and the bar at the top of the window shows how far it has got.',
        buttons: ['Download', 'Later'],
        defaultId: 0,
      }).then(({ response }) => response === 0),
    askInstall: (version) =>
      showMessage({
        type: 'info',
        title: 'Update Ready',
        message: `Version ${version} has been downloaded.`,
        detail: 'The application will restart to apply the update.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
      }).then(({ response }) => response === 0),
    download: () => autoUpdater.downloadUpdate(),
    install: () => installUpdate(),
    tell: (message) => showMessage({ type: 'info', title: 'Update Downloading', message, buttons: ['OK'] }),
    // The window's update bar mirrors this (src/components/layout/UpdateBar.jsx)
    notify: (state) => sendEventToWindow('updater:event', { type: 'state', ...state }),
  });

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

    // One question and one download per update; no questions while the app
    // is closing (it asks again at the next start)
    flow.available(info.version, { manual: isManualCheck, ask: !hooks.isClosing() });
    isManualCheck = false;
  });

  autoUpdater.on('update-not-available', (info) => {
    sendStatusToWindow('Application is up to date.');
    sendEventToWindow('updater:event', {
      type: 'not-available',
      version: info.version,
    });

    // Show confirmation dialog only for manual checks
    if (isManualCheck && currentWindow()) {
      showMessage({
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
    // A download that failed can be started again
    flow.failed(friendlyMessage);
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

    // The taskbar button's progress, and the window's update bar
    currentWindow()?.setProgressBar(progressObj.percent / 100);
    flow.progress(progressObj.percent);
  });

  autoUpdater.on('update-downloaded', (info) => {
    // Clear progress bar
    currentWindow()?.setProgressBar(-1);

    sendStatusToWindow(`Update v${info.version} ready to install`);
    sendEventToWindow('updater:event', {
      type: 'downloaded',
      version: info.version,
    });

    // Closing: autoInstallOnAppQuit installs it as the app quits
    flow.downloaded(info.version, { ask: !hooks.isClosing() });
  });

  // IPC handlers for renderer-triggered update actions
  // The update bar's "Try again": never a second download at once
  ipcMain.handle('updater:download', () => ({ success: flow.startDownload() }));

  // The update bar asks where the update is when the window (re)loads
  ipcMain.handle('updater:state', () => flow.getState());

  ipcMain.handle('updater:install', async () => {
    const result = await installUpdate();
    return result.installed ? { success: true } : { success: false, postponed: true, message: result.message };
  });
}

/**
 * Send update status message to renderer
 */
function sendStatusToWindow(message) {
  console.log('Update status:', message);
  currentWindow()?.webContents.send('updater:status', message);
}

/**
 * Send structured event to renderer
 */
function sendEventToWindow(channel, data) {
  currentWindow()?.webContents.send(channel, data);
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
    if (currentWindow()) {
      showMessage({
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
