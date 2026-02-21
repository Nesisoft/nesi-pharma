/**
 * Electron Main Process
 *
 * This is the main entry point for the Electron application.
 * It creates the browser window and manages the application lifecycle.
 */

import { app, BrowserWindow, shell, ipcMain, dialog, Tray, nativeImage, Notification, screen } from 'electron';
import { fileURLToPath } from 'url';
import path from 'path';
import { spawn, execSync } from 'child_process';
import fs from 'fs';
import { createMenu } from './menu.js';
import { initUpdater, checkForUpdates, checkForUpdatesSilent } from './updater.js';
import { loadWindowState, trackWindowState } from './windowState.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Keep a global reference of the window object
let mainWindow = null;
let splashWindow = null;
let backendProcess = null;
let tray = null;

// Environment detection
const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const BACKEND_PORT = process.env.BACKEND_PORT || 3001;
const FRONTEND_PORT = process.env.FRONTEND_PORT || 5173;

/**
 * Get the path to the backend directory
 */
function getBackendPath() {
  if (isDev) {
    return path.join(__dirname, '..', 'backend');
  }
  // In production, backend is bundled in resources
  return path.join(process.resourcesPath, 'backend');
}

/**
 * Get the path to store application data
 */
function getDataPath() {
  const userDataPath = app.getPath('userData');
  const dataPath = path.join(userDataPath, 'data');

  // Ensure directory exists
  if (!fs.existsSync(dataPath)) {
    fs.mkdirSync(dataPath, { recursive: true });
  }

  return dataPath;
}

/**
 * Check if backend is responding
 */
async function checkBackendHealth() {
  try {
    const response = await fetch(`http://localhost:${BACKEND_PORT}/api/v1/health`);
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Wait for backend to be ready
 */
async function waitForBackend(maxAttempts = 30, interval = 1000) {
  for (let i = 0; i < maxAttempts; i++) {
    if (await checkBackendHealth()) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  return false;
}

/**
 * Start the Express backend server
 */
async function startBackend() {
  // First check if backend is already running (from previous session or external)
  const alreadyRunning = await checkBackendHealth();
  if (alreadyRunning) {
    console.log('Backend already running on port ' + BACKEND_PORT + ', using existing instance');
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const backendPath = getBackendPath();
    const dataPath = getDataPath();

    console.log(`Starting backend from: ${backendPath}`);
    console.log(`Data directory: ${dataPath}`);

    // Verify backend path exists
    if (!fs.existsSync(backendPath)) {
      const error = new Error(`Backend directory not found: ${backendPath}`);
      console.error(error.message);
      dialog.showErrorBox('Backend Error', `Backend directory not found:\n${backendPath}`);
      reject(error);
      return;
    }

    // Check for backend entry file
    const entryFile = path.join(backendPath, 'src', 'index.js');
    if (!fs.existsSync(entryFile)) {
      const error = new Error(`Backend entry file not found: ${entryFile}`);
      console.error(error.message);
      dialog.showErrorBox('Backend Error', `Backend entry file not found:\n${entryFile}`);
      reject(error);
      return;
    }

    // Set environment variables for the backend
    // Note: Always use 'development' NODE_ENV for desktop app since it uses SQLite
    // The 'production' knex config is for MySQL server deployments
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      PORT: BACKEND_PORT,
      DB_PATH: path.join(dataPath, 'pharmacy.db'),
      DATA_DIR: dataPath,
    };

    // Determine the Node executable to use
    let nodeExecutable = 'node';

    if (isDev) {
      nodeExecutable = 'node';
    } else {
      // In production, first try bundled Node.js, then fall back to system Node.js
      const bundledNode = path.join(
        process.resourcesPath,
        'node',
        process.platform === 'win32' ? 'node.exe' : 'node'
      );

      if (fs.existsSync(bundledNode)) {
        nodeExecutable = bundledNode;
        console.log('Using bundled Node.js');
      } else {
        // Fall back to system Node.js
        console.log('Bundled Node.js not found, trying system Node.js');
        try {
          if (process.platform === 'win32') {
            nodeExecutable = execSync('where node', { encoding: 'utf8' }).split('\n')[0].trim();
          } else {
            nodeExecutable = execSync('which node', { encoding: 'utf8' }).trim();
          }

          if (!nodeExecutable || !fs.existsSync(nodeExecutable)) {
            throw new Error('Node.js executable not found');
          }
        } catch (nodeError) {
          const error = new Error('Node.js is required to run the backend server');
          console.error(error.message, nodeError);
          dialog.showErrorBox(
            'Node.js Required',
            'Adurofie PMS requires Node.js to be installed on your system.\n\n' +
            'Please download and install Node.js from:\nhttps://nodejs.org/\n\n' +
            'After installing Node.js, restart Adurofie PMS.'
          );
          reject(error);
          return;
        }
      }
    }

    console.log(`Using Node executable: ${nodeExecutable}`);

    const backendEntry = path.join('src', 'index.js');

    try {
      backendProcess = spawn(nodeExecutable, [backendEntry], {
        cwd: backendPath,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (spawnError) {
      console.error('Failed to spawn backend process:', spawnError);
      dialog.showErrorBox('Backend Error', `Failed to start backend:\n${spawnError.message}`);
      reject(spawnError);
      return;
    }

    let startupError = '';

    backendProcess.stdout.on('data', (data) => {
      console.log(`Backend: ${data}`);
    });

    backendProcess.stderr.on('data', (data) => {
      const msg = data.toString();
      console.error(`Backend Error: ${msg}`);
      startupError += msg;
    });

    backendProcess.on('error', (error) => {
      console.error('Failed to start backend:', error);
      dialog.showErrorBox('Backend Error', `Failed to start backend process:\n${error.message}`);
      reject(error);
    });

    backendProcess.on('close', (code) => {
      console.log(`Backend process exited with code ${code}`);
      if (code !== 0 && code !== null && startupError) {
        dialog.showErrorBox('Backend Crashed', `Backend exited with code ${code}:\n${startupError.slice(0, 500)}`);
      }
      backendProcess = null;
    });

    // Wait for backend to be ready via health check
    waitForBackend(30, 1000).then((isReady) => {
      if (isReady) {
        console.log('Backend is ready and responding');
        resolve();
      } else {
        console.warn('Backend did not respond in time');
        if (startupError) {
          dialog.showErrorBox('Backend Error', `Backend failed to start:\n${startupError.slice(0, 500)}`);
        }
        resolve(); // Continue anyway to show UI
      }
    });
  });
}

/**
 * Stop the backend server
 */
function stopBackend() {
  if (backendProcess) {
    console.log('Stopping backend server...');
    backendProcess.kill('SIGTERM');
    backendProcess = null;
  }
}

/**
 * Create the splash screen window
 */
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 400,
    height: 340,
    frame: false,
    transparent: false,
    resizable: false,
    center: true,
    skipTaskbar: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'splashPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    icon: path.join(__dirname, '..', 'public', 'icon.png'),
  });

  splashWindow.loadFile(path.join(__dirname, 'splash.html'));

  splashWindow.on('closed', () => {
    splashWindow = null;
  });
}

/**
 * Send status message to splash screen
 */
function sendSplashStatus(message) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.send('splash:status', message);
  }
}

/**
 * Close splash screen and show main window
 */
function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.close();
    splashWindow = null;
  }
}

/**
 * Create the main application window
 */
function createWindow() {
  // Load saved window state
  const windowState = loadWindowState();

  // Validate that the saved position is still on a visible display
  let { x, y, width, height } = windowState;
  if (x !== undefined && y !== undefined) {
    const displays = screen.getAllDisplays();
    const isOnScreen = displays.some(display => {
      const bounds = display.bounds;
      return x >= bounds.x && x < bounds.x + bounds.width &&
             y >= bounds.y && y < bounds.y + bounds.height;
    });
    if (!isOnScreen) {
      x = undefined;
      y = undefined;
    }
  }

  mainWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: 1024,
    minHeight: 768,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    icon: path.join(__dirname, '..', 'public', 'icon.png'),
    show: false, // Don't show until ready
    titleBarStyle: 'default',
    autoHideMenuBar: false,
  });

  // Restore maximized state
  if (windowState.isMaximized) {
    mainWindow.maximize();
  }

  // Track window state changes for persistence
  trackWindowState(mainWindow);

  // Show window when ready and close splash
  mainWindow.once('ready-to-show', () => {
    closeSplash();
    mainWindow.show();
    if (isDev) {
      mainWindow.webContents.openDevTools();
    }
  });

  // Load the app
  if (isDev) {
    // In development, load from Vite dev server
    mainWindow.loadURL(`http://localhost:${FRONTEND_PORT}`);
  } else {
    // In production, load from built files
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // Handle external links
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Handle window close
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * IPC Handlers
 */
function setupIpcHandlers() {
  // Get app version
  ipcMain.handle('app:version', () => {
    return app.getVersion();
  });

  // Get app paths
  ipcMain.handle('app:paths', () => {
    return {
      userData: app.getPath('userData'),
      documents: app.getPath('documents'),
      downloads: app.getPath('downloads'),
      data: getDataPath(),
    };
  });

  // Open folder in file explorer
  ipcMain.handle('shell:openPath', async (event, filePath) => {
    return shell.openPath(filePath);
  });

  // Show save dialog
  ipcMain.handle('dialog:save', async (event, options) => {
    return dialog.showSaveDialog(mainWindow, options);
  });

  // Show open dialog
  ipcMain.handle('dialog:open', async (event, options) => {
    return dialog.showOpenDialog(mainWindow, options);
  });

  // Print current window
  ipcMain.handle('print:page', async (event, options = {}) => {
    return mainWindow.webContents.print(options);
  });

  // Print to PDF
  ipcMain.handle('print:pdf', async (event, options = {}) => {
    const pdfData = await mainWindow.webContents.printToPDF(options);
    return pdfData;
  });

  // Get list of available printers
  ipcMain.handle('print:getPrinters', async () => {
    try {
      const printers = await mainWindow.webContents.getPrintersAsync();
      return {
        success: true,
        printers: printers.map(p => ({
          name: p.name,
          displayName: p.displayName || p.name,
          description: p.description,
          status: p.status,
          isDefault: p.isDefault,
        })),
      };
    } catch (error) {
      console.error('Failed to get printers:', error);
      return { success: false, error: error.message };
    }
  });

  // Print silently to a specific printer (for thermal receipt printers)
  ipcMain.handle('print:silent', async (event, options = {}) => {
    try {
      const { printerName, html, pageSize } = options;

      // Create a hidden window for printing
      const printWindow = new BrowserWindow({
        show: false,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
        },
      });

      // Load the HTML content
      await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

      // Wait for content to be ready
      await new Promise(resolve => setTimeout(resolve, 200));

      // Print options for thermal receipt printer
      const printOptions = {
        silent: true,
        printBackground: true,
        deviceName: printerName,
        ...(pageSize && {
          pageSize: pageSize, // e.g., { width: 80000, height: 297000 } in microns for 80mm
        }),
      };

      // Execute print
      const success = await new Promise((resolve) => {
        printWindow.webContents.print(printOptions, (success, failureReason) => {
          resolve({ success, failureReason });
        });
      });

      // Close the hidden print window
      printWindow.close();

      return success;
    } catch (error) {
      console.error('Silent print failed:', error);
      return { success: false, failureReason: error.message };
    }
  });

  // Save file to disk with native dialog
  ipcMain.handle('file:save', async (event, options = {}) => {
    try {
      const { data, filename, filters, title, defaultPath } = options;

      // Show save dialog
      const result = await dialog.showSaveDialog(mainWindow, {
        title: title || 'Save File',
        defaultPath: defaultPath || filename,
        filters: filters || [
          { name: 'All Files', extensions: ['*'] },
        ],
      });

      if (result.canceled || !result.filePath) {
        return { success: false, canceled: true };
      }

      // Convert data to buffer if it's a base64 string
      let fileData = data;
      if (typeof data === 'string' && data.startsWith('data:')) {
        // Handle data URL (base64)
        const base64Data = data.split(',')[1];
        fileData = Buffer.from(base64Data, 'base64');
      } else if (typeof data === 'string') {
        // Plain string content
        fileData = Buffer.from(data, 'utf-8');
      } else if (Array.isArray(data)) {
        // Uint8Array from PDF
        fileData = Buffer.from(data);
      }

      // Write file to disk
      fs.writeFileSync(result.filePath, fileData);

      return {
        success: true,
        filePath: result.filePath,
      };
    } catch (error) {
      console.error('File save failed:', error);
      return { success: false, error: error.message };
    }
  });

  // Save file directly without dialog (for auto-save/temp files)
  ipcMain.handle('file:write', async (event, options = {}) => {
    try {
      const { filePath, data } = options;

      let fileData = data;
      if (typeof data === 'string' && data.startsWith('data:')) {
        const base64Data = data.split(',')[1];
        fileData = Buffer.from(base64Data, 'base64');
      } else if (typeof data === 'string') {
        fileData = Buffer.from(data, 'utf-8');
      } else if (Array.isArray(data)) {
        fileData = Buffer.from(data);
      }

      fs.writeFileSync(filePath, fileData);

      return { success: true, filePath };
    } catch (error) {
      console.error('File write failed:', error);
      return { success: false, error: error.message };
    }
  });

  // Check for updates
  ipcMain.handle('updater:check', async () => {
    if (!isDev) {
      checkForUpdates();
      return { success: true };
    }
    return { success: false, message: 'Updates not available in development' };
  });

  // Native notifications
  ipcMain.handle('notification:show', async (event, options) => {
    if (!Notification.isSupported()) {
      console.warn('Notifications are not supported on this system');
      return { success: false, reason: 'not_supported' };
    }

    try {
      const notification = new Notification({
        title: options.title || 'Adurofie PMS',
        body: options.body || '',
        icon: options.icon || path.join(__dirname, '..', 'public', 'icon.png'),
        silent: options.silent || false,
        urgency: options.urgency || 'normal', // 'normal', 'critical', 'low'
        timeoutType: options.requireInteraction ? 'never' : 'default',
      });

      notification.on('click', () => {
        // Focus the main window when notification is clicked
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
        // Send click event to renderer
        if (mainWindow && options.clickAction) {
          mainWindow.webContents.send('notification:clicked', options.clickAction);
        }
      });

      notification.show();
      return { success: true };
    } catch (error) {
      console.error('Error showing notification:', error);
      return { success: false, reason: error.message };
    }
  });

  // Check if notifications are supported
  ipcMain.handle('notification:isSupported', () => {
    return Notification.isSupported();
  });
}

/**
 * Create system tray icon
 */
function createTray() {
  // Look for tray icon in various locations
  const iconPaths = [
    path.join(__dirname, '..', 'public', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(process.resourcesPath || '', 'icon.png'),
  ];

  let iconPath = iconPaths.find(p => fs.existsSync(p));

  if (!iconPath) {
    console.log('No tray icon found, skipping tray creation');
    return;
  }

  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Adurofie PMS');

  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
      }
    }
  });
}

/**
 * App lifecycle events
 */
app.whenReady().then(async () => {
  console.log('Adurofie PMS Desktop starting...');

  // Setup IPC handlers
  setupIpcHandlers();

  // Show splash screen while loading
  createSplashWindow();

  try {
    // Start the backend server
    sendSplashStatus('Starting backend server...');
    await startBackend();
    sendSplashStatus('Backend server ready');
    console.log('Backend server started');
  } catch (error) {
    console.error('Failed to start backend:', error);
    sendSplashStatus('Backend startup failed, continuing...');
    // Continue anyway - user might want to configure settings
  }

  // Create the main window
  sendSplashStatus('Loading application...');
  createWindow();

  // Setup application menu
  createMenu(mainWindow);

  // Initialize auto-updater (only in production)
  if (!isDev) {
    initUpdater(mainWindow);
    // Check for updates silently on startup (after 10 seconds)
    setTimeout(() => {
      checkForUpdatesSilent();
    }, 10000);
  }

  // Create system tray (optional)
  createTray();

  // On macOS, re-create window when dock icon is clicked
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Quit when all windows are closed (except on macOS)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    stopBackend();
    app.quit();
  }
});

// Cleanup before quit
app.on('before-quit', () => {
  stopBackend();
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  dialog.showErrorBox('Error', `An unexpected error occurred: ${error.message}`);
});
