/**
 * Electron Main Process
 *
 * This is the main entry point for the Electron application.
 * It creates the browser window and manages the application lifecycle.
 */

import { app, BrowserWindow, shell, ipcMain, dialog } from 'electron';
import { fileURLToPath } from 'url';
import path from 'path';
import { spawn } from 'child_process';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Keep a global reference of the window object
let mainWindow = null;
let backendProcess = null;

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
 * Start the Express backend server
 */
async function startBackend() {
  return new Promise((resolve, reject) => {
    const backendPath = getBackendPath();
    const dataPath = getDataPath();

    console.log(`Starting backend from: ${backendPath}`);
    console.log(`Data directory: ${dataPath}`);

    // Set environment variables for the backend
    const env = {
      ...process.env,
      NODE_ENV: isDev ? 'development' : 'production',
      PORT: BACKEND_PORT,
      DB_PATH: path.join(dataPath, 'pharmacy.db'),
      DATA_DIR: dataPath,
    };

    // In development, use node to run the backend
    if (isDev) {
      backendProcess = spawn('node', ['src/index.js'], {
        cwd: backendPath,
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } else {
      // In production, run the bundled backend
      const backendEntry = path.join(backendPath, 'src', 'index.js');
      backendProcess = spawn(process.execPath, [backendEntry], {
        cwd: backendPath,
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    }

    backendProcess.stdout.on('data', (data) => {
      console.log(`Backend: ${data}`);
      // Check if server is ready
      if (data.toString().includes('Server running')) {
        resolve();
      }
    });

    backendProcess.stderr.on('data', (data) => {
      console.error(`Backend Error: ${data}`);
    });

    backendProcess.on('error', (error) => {
      console.error('Failed to start backend:', error);
      reject(error);
    });

    backendProcess.on('close', (code) => {
      console.log(`Backend process exited with code ${code}`);
      backendProcess = null;
    });

    // Timeout after 30 seconds
    setTimeout(() => {
      resolve(); // Resolve anyway to allow window to open
    }, 30000);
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
 * Create the main application window
 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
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

  // Show window when ready
  mainWindow.once('ready-to-show', () => {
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
}

/**
 * App lifecycle events
 */
app.whenReady().then(async () => {
  console.log('PharmaPMS Desktop starting...');

  // Setup IPC handlers
  setupIpcHandlers();

  try {
    // Start the backend server
    await startBackend();
    console.log('Backend server started');
  } catch (error) {
    console.error('Failed to start backend:', error);
    // Continue anyway - user might want to configure settings
  }

  // Create the main window
  createWindow();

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
