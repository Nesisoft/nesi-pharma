/**
 * Electron Application Menu
 *
 * Defines the native menu bar for the desktop application.
 */

import { app, Menu, shell } from 'electron';
import { devToolsAllowed } from './devTools.js';

const isMac = process.platform === 'darwin';

/**
 * isPackaged: an installed app (app.isPackaged unless a test says otherwise)
 * has no Toggle Developer Tools item (electron/devTools.js)
 * onQuit: File > Exit (main.js warns first on the main PC of the shop
 * network, electron/mainPc.js); without it Exit just quits
 */
export function createMenu(mainWindow, { isPackaged = app.isPackaged, onQuit = null } = {}) {
  const template = [
    // App Menu (macOS only)
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),

    // File Menu
    {
      label: 'File',
      submenu: [
        {
          label: 'New Sale',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            mainWindow.webContents.send('menu:newSale');
          }
        },
        { type: 'separator' },
        {
          label: 'Export Data...',
          accelerator: 'CmdOrCtrl+E',
          click: () => {
            mainWindow.webContents.send('menu:export');
          }
        },
        {
          label: 'Print...',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            mainWindow.webContents.print();
          }
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : onQuit ? { label: 'Exit', click: () => onQuit() } : { role: 'quit' }
      ]
    },

    // Edit Menu
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [
          { role: 'pasteAndMatchStyle' },
          { role: 'delete' },
          { role: 'selectAll' },
        ] : [
          { role: 'delete' },
          { type: 'separator' },
          { role: 'selectAll' }
        ])
      ]
    },

    // View Menu
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        ...(devToolsAllowed({ isPackaged }) ? [{ role: 'toggleDevTools' }] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },

    // Go Menu
    {
      label: 'Go',
      submenu: [
        {
          label: 'Dashboard',
          accelerator: 'CmdOrCtrl+1',
          click: () => mainWindow.webContents.send('menu:navigate', '/')
        },
        {
          label: 'Point of Sale',
          accelerator: 'CmdOrCtrl+2',
          click: () => mainWindow.webContents.send('menu:navigate', '/pos')
        },
        {
          label: 'Inventory',
          accelerator: 'CmdOrCtrl+3',
          click: () => mainWindow.webContents.send('menu:navigate', '/inventory')
        },
        {
          label: 'Customers',
          accelerator: 'CmdOrCtrl+4',
          click: () => mainWindow.webContents.send('menu:navigate', '/customers')
        },
        {
          label: 'Reports',
          accelerator: 'CmdOrCtrl+5',
          click: () => mainWindow.webContents.send('menu:navigate', '/reports')
        },
        { type: 'separator' },
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => mainWindow.webContents.send('menu:navigate', '/settings')
        }
      ]
    },

    // Window Menu
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [
          { type: 'separator' },
          { role: 'front' },
          { type: 'separator' },
          { role: 'window' }
        ] : [
          { role: 'close' }
        ])
      ]
    },

    // Help Menu
    {
      label: 'Help',
      submenu: [
        {
          label: 'User Guide',
          click: () => {
            shell.openExternal('https://docs.nesisoft.com/pharmapms');
          }
        },
        {
          label: 'Report an Issue',
          click: () => {
            shell.openExternal('https://github.com/nesisoft/nesi-pharma/issues');
          }
        },
        { type: 'separator' },
        {
          label: 'Check for Updates...',
          click: () => {
            mainWindow.webContents.send('menu:checkUpdates');
          }
        },
        { type: 'separator' },
        {
          label: 'About Adurofie PMS',
          click: () => {
            mainWindow.webContents.send('menu:about');
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  return menu;
}
