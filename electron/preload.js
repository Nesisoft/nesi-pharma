/**
 * Electron Preload Script
 *
 * This script runs in the renderer process before the web page loads.
 * It provides a secure bridge between the renderer and main process.
 *
 * SECURITY: Only expose specific APIs through contextBridge.
 * Never expose the entire ipcRenderer or other Node.js APIs.
 */

const { contextBridge, ipcRenderer } = require('electron');

// The backend port is chosen by the main process at startup, so the API URL
// is resolved here (once per page load) instead of being baked into the build.
// The client token must accompany every API request (see backend/src/index.js).
const { apiUrl, clientToken, tillMode } = ipcRenderer.sendSync('backend:getConnection');

// Expose protected methods to the renderer process
contextBridge.exposeInMainWorld('electronAPI', {
  // Backend connection
  apiUrl,
  apiClientToken: clientToken,
  getBackendInfo: () => ipcRenderer.invoke('backend:info'),
  onBackendStatus: (callback) => {
    ipcRenderer.on('backend:status', (event, status) => callback(status));
  },

  // Another PC on the shop network, using the main PC's data (LAN part 3)
  tillMode: tillMode === true,
  getTillInfo: () => ipcRenderer.invoke('till:info'),
  getTillStatus: () => ipcRenderer.invoke('till:getStatus'),
  retryMainPc: () => ipcRenderer.invoke('till:retry'),
  // { address, code, name } -> { ok, info } | { ok: false, code, message }; the window reloads once paired
  pairWithMainPc: (details) => ipcRenderer.invoke('till:pair', details),
  disconnectFromMainPc: () => ipcRenderer.invoke('till:disconnect'),
  // Returns a function that stops listening
  onTillStatus: (callback) => {
    const listener = (event, status) => callback(status);
    ipcRenderer.on('till:status', listener);
    return () => ipcRenderer.removeListener('till:status', listener);
  },

  // App information
  getVersion: () => ipcRenderer.invoke('app:version'),
  getPaths: () => ipcRenderer.invoke('app:paths'),

  // Open a folder in File Explorer (folders only: a file could be a program)
  openPath: (path) => ipcRenderer.invoke('shell:openPath', path),

  // File dialogs
  showSaveDialog: (options) => ipcRenderer.invoke('dialog:save', options),
  showOpenDialog: (options) => ipcRenderer.invoke('dialog:open', options),

  // Printing
  print: (options) => ipcRenderer.invoke('print:page', options),
  printToPDF: (options) => ipcRenderer.invoke('print:pdf', options),
  getPrinters: () => ipcRenderer.invoke('print:getPrinters'),
  printSilent: (options) => ipcRenderer.invoke('print:silent', options),

  // Save a file where the user chooses in the Save dialog (the page never
  // picks the path itself)
  saveFile: (options) => ipcRenderer.invoke('file:save', options),

  // Auto-updater
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  // Returns a function that stops listening
  onUpdaterEvent: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('updater:event', listener);
    return () => ipcRenderer.removeListener('updater:event', listener);
  },
  // Where the update is: { phase: 'idle' | 'downloading' | 'downloaded' | 'failed', version, percent, message }
  getUpdateState: () => ipcRenderer.invoke('updater:state'),

  // Native notifications
  showNotification: (options) => ipcRenderer.invoke('notification:show', options),
  isNotificationSupported: () => ipcRenderer.invoke('notification:isSupported'),
  onNotificationClicked: (callback) => {
    ipcRenderer.on('notification:clicked', (event, action) => callback(action));
  },

  // Menu event listeners
  onMenuNavigate: (callback) => {
    ipcRenderer.on('menu:navigate', (event, path) => callback(path));
  },
  onMenuNewSale: (callback) => {
    ipcRenderer.on('menu:newSale', () => callback());
  },
  onMenuExport: (callback) => {
    ipcRenderer.on('menu:export', () => callback());
  },
  onMenuCheckUpdates: (callback) => {
    ipcRenderer.on('menu:checkUpdates', () => callback());
  },
  onMenuAbout: (callback) => {
    ipcRenderer.on('menu:about', () => callback());
  },
  onUpdaterStatus: (callback) => {
    ipcRenderer.on('updater:status', (event, message) => callback(message));
  },

  // Remove listeners (for cleanup)
  removeAllListeners: (channel) => {
    ipcRenderer.removeAllListeners(channel);
  },

  // Platform detection
  platform: process.platform,
  isElectron: true,
});

console.log('Preload script loaded successfully');
