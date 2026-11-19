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
const { apiUrl, clientToken } = ipcRenderer.sendSync('backend:getConnection');

// Expose protected methods to the renderer process
contextBridge.exposeInMainWorld('electronAPI', {
  // Backend connection
  apiUrl,
  apiClientToken: clientToken,
  getBackendInfo: () => ipcRenderer.invoke('backend:info'),
  onBackendStatus: (callback) => {
    ipcRenderer.on('backend:status', (event, status) => callback(status));
  },

  // App information
  getVersion: () => ipcRenderer.invoke('app:version'),
  getPaths: () => ipcRenderer.invoke('app:paths'),

  // Shell operations
  openPath: (path) => ipcRenderer.invoke('shell:openPath', path),

  // File dialogs
  showSaveDialog: (options) => ipcRenderer.invoke('dialog:save', options),
  showOpenDialog: (options) => ipcRenderer.invoke('dialog:open', options),

  // Printing
  print: (options) => ipcRenderer.invoke('print:page', options),
  printToPDF: (options) => ipcRenderer.invoke('print:pdf', options),
  getPrinters: () => ipcRenderer.invoke('print:getPrinters'),
  printSilent: (options) => ipcRenderer.invoke('print:silent', options),

  // File operations
  saveFile: (options) => ipcRenderer.invoke('file:save', options),
  writeFile: (options) => ipcRenderer.invoke('file:write', options),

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

// Expose a minimal node API for checking environment
contextBridge.exposeInMainWorld('nodeEnv', {
  isProduction: process.env.NODE_ENV === 'production',
  isDevelopment: process.env.NODE_ENV !== 'production',
});

console.log('Preload script loaded successfully');
