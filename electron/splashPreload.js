/**
 * Splash Screen Preload Script
 * Minimal preload for the splash screen window.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('splashAPI', {
  onStatus: (callback) => {
    ipcRenderer.on('splash:status', (event, message) => callback(message));
  },
  getVersion: () => ipcRenderer.invoke('app:version'),
});
