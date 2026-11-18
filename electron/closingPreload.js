/**
 * Preload for the closing window (closing.html): what closing is waiting for,
 * and its "Close now" / "Close anyway" button.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('closingAPI', {
  // view: { title, detail, button, note, windowTitle, stage }
  onView: (callback) => {
    ipcRenderer.on('closing:view', (event, view) => callback(view));
  },
  closeNow: () => ipcRenderer.send('closing:close-now'),
});
