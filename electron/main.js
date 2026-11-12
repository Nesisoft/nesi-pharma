/**
 * Electron Main Process
 *
 * This is the main entry point for the Electron application.
 * It creates the browser window and manages the application lifecycle.
 */

import { app, BrowserWindow, shell, ipcMain, dialog, Tray, nativeImage, Notification, screen } from 'electron';
import { fileURLToPath } from 'url';
import path from 'path';
import net from 'net';
import crypto from 'crypto';
import { spawn, execSync } from 'child_process';
import fs from 'fs';
import { createMenu } from './menu.js';
import { initUpdater, checkForUpdates, checkForUpdatesSilent } from './updater.js';
import { loadWindowState, trackWindowState } from './windowState.js';
import { licenceServerUrl } from './licenceServer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Keep a global reference of the window object
let mainWindow = null;
let splashWindow = null;
let backendProcess = null;
let tray = null;

// Environment detection
const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const FRONTEND_PORT = process.env.FRONTEND_PORT || 5173;

/**
 * Where this copy keeps its data: the database, backups, safety copies, logs,
 * window state, and the renderer's localStorage (which holds the licence key).
 * - An installed app: %APPDATA%\Adurofie PMS.
 * - A development run (`npm run electron:dev`): %APPDATA%\Adurofie PMS (dev),
 *   so testing - a restore, say - can never touch the pharmacy data of an
 *   installed copy on the same PC. Decided by app.isPackaged, not NODE_ENV:
 *   an installed app must never switch folders because of an environment
 *   variable a developer left set.
 * - ADUROFIE_USER_DATA_DIR overrides both, e.g. a throwaway folder to try an
 *   installer build on a PC with real data.
 * Must run before anything reads userData, including the single-instance lock
 * (one lock per folder, so a development run and an installed copy can run
 * side by side, each with its own backend and database).
 */
const USER_DATA_OVERRIDE = process.env.ADUROFIE_USER_DATA_DIR?.trim() || null;

function configureUserDataPath() {
  if (USER_DATA_OVERRIDE) {
    app.setPath('userData', path.resolve(USER_DATA_OVERRIDE));
  } else if (!app.isPackaged) {
    app.setPath('userData', path.join(app.getPath('appData'), `${app.getName()} (dev)`));
  }
}
configureUserDataPath();

// A copy started with its own data folder is a test copy. Its updater would
// install an update over the real installation on this PC (the installer
// targets the installed location, not this copy) and close the pharmacy's
// running app, so only a normal installed copy checks for updates.
const updatesEnabled = !isDev && !USER_DATA_OVERRIDE;

/**
 * Backend networking
 *
 * The backend is a private child process of this app:
 * - it only listens on the loopback interface, so it is never reachable from
 *   the network (and never triggers a Windows Firewall prompt);
 * - the OS picks a free port at every launch (BACKEND_PORT can request a
 *   specific one; if it is busy, the OS picks one instead);
 * - the renderer asks for the actual URL at runtime (see preload.js), so no
 *   port is baked into the frontend build;
 * - a random instance id proves we are talking to the backend we spawned,
 *   never to another program or a stale backend from an older install;
 * - a random client token is required on every API request, so web pages
 *   open in a browser on this PC cannot use the API.
 */
const BACKEND_HOST = '127.0.0.1';
const PREFERRED_BACKEND_PORT = parsePort(process.env.BACKEND_PORT, 0);
// Development only: use a backend you started yourself (e.g. `npm run dev`
// in backend/) instead of spawning one, e.g. BACKEND_URL=http://127.0.0.1:3001
const EXTERNAL_BACKEND_URL = isDev ? process.env.BACKEND_URL : undefined;
const BACKEND_INSTANCE_ID = crypto.randomUUID();
const BACKEND_CLIENT_TOKEN = crypto.randomBytes(32).toString('hex');
const BACKEND_READY_TIMEOUT_MS = 60000;
// Short, so the backend is gone before the NSIS updater force-closes the app
const BACKEND_STOP_TIMEOUT_MS = 2000;
// Give up (and ask the user) after this many restarts without the backend
// staying up for BACKEND_STABLE_AFTER_MS
const MAX_CONSECUTIVE_BACKEND_RESTARTS = 3;
const BACKEND_STABLE_AFTER_MS = 2 * 60 * 1000;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
// Failures that mean "this port won't work" - retry on a port the OS picks.
// EACCES happens on Windows when Hyper-V/WSL/Docker reserve a port range.
const PORT_ERROR_CODES = new Set(['EADDRINUSE', 'EACCES', 'BACKEND_UNREACHABLE']);

let backendPort = null;
let backendBaseUrl = null;
let backendStopping = false;
let backendReadyAt = 0;
let backendRestartCount = 0;
let backendLogStream = null;
let backendLogFailed = false;
let isQuitting = false;

function parsePort(value, fallback) {
  const port = Number.parseInt(value, 10);
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : fallback;
}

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
 * Backend output goes to <userData>/logs/backend.log - packaged apps have no
 * console, so this is the only way to diagnose problems on customer PCs.
 */
function getLogsPath() {
  return path.join(app.getPath('userData'), 'logs');
}

function getBackendLogFile() {
  return path.join(getLogsPath(), 'backend.log');
}

function writeBackendLog(text) {
  if (isDev) {
    process.stdout.write(text);
  }

  if (backendLogFailed) {
    return;
  }
  try {
    if (!backendLogStream) {
      const logFile = getBackendLogFile();
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG_BYTES) {
        fs.renameSync(logFile, path.join(path.dirname(logFile), 'backend.old.log'));
      }
      backendLogStream = fs.createWriteStream(logFile, { flags: 'a' });
      // e.g. disk full or file locked - never let logging crash the app
      backendLogStream.on('error', (error) => {
        console.error('Backend log disabled:', error);
        backendLogFailed = true;
      });
    }
    backendLogStream.write(text);
  } catch (error) {
    console.error('Could not write backend log:', error);
    backendLogFailed = true;
  }
}

/**
 * Get the Node.js executable that runs the backend
 * (bundled with the installer; system Node.js as a fallback)
 */
function getNodeExecutable() {
  if (isDev) {
    return 'node';
  }

  const bundledNode = path.join(
    process.resourcesPath,
    'node',
    process.platform === 'win32' ? 'node.exe' : 'node'
  );
  if (fs.existsSync(bundledNode)) {
    return bundledNode;
  }

  console.log('Bundled Node.js not found, trying system Node.js');
  try {
    const systemNode = execSync(process.platform === 'win32' ? 'where node' : 'which node', { encoding: 'utf8' })
      .split('\n')[0]
      .trim();
    if (systemNode && fs.existsSync(systemNode)) {
      return systemNode;
    }
  } catch {
    // Not on PATH - handled below
  }

  throw new Error(
    'Adurofie PMS requires Node.js to be installed on your system.\n\n' +
    'Please download and install Node.js from https://nodejs.org/ and restart Adurofie PMS.'
  );
}

/**
 * Check whether a TCP port is free on the backend host
 */
function isPortAvailable(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => tester.close(() => resolve(true)));
    tester.listen(port, BACKEND_HOST);
  });
}

/**
 * Check that the backend answering at baseUrl is the one we spawned
 * (or, for an external development backend, that it answers at all)
 */
async function isBackendHealthy(baseUrl, expectedInstanceId) {
  try {
    const response = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) {
      return false;
    }
    if (!expectedInstanceId) {
      return true;
    }
    const body = await response.json();
    return body?.instance === expectedInstanceId;
  } catch {
    return false;
  }
}

/**
 * Spawn the backend and resolve with the port it is listening on.
 *
 * The backend reports readiness (or a startup error) over the IPC channel,
 * so there is no polling and no guessing which program owns a port.
 */
function spawnBackend(nodeExecutable, port) {
  return new Promise((resolve, reject) => {
    const backendPath = getBackendPath();
    const entryFile = path.join(backendPath, 'src', 'index.js');
    if (!fs.existsSync(entryFile)) {
      reject(new Error(`Backend entry file not found:\n${entryFile}`));
      return;
    }

    const dataPath = getDataPath();
    // Note: Always use 'development' NODE_ENV for desktop app since it uses SQLite
    // The 'production' knex config is for MySQL server deployments
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      HOST: BACKEND_HOST,
      PORT: String(port),
      BACKEND_INSTANCE_ID,
      BACKEND_CLIENT_TOKEN,
      DB_PATH: path.join(dataPath, 'pharmacy.db'),
      DATA_DIR: dataPath,
      // The backend re-checks the licence with the licence server
      // (backend/src/services/licenceCheck.js): the address the renderer
      // was built with
      LICENSE_API_URL: licenceServerUrl({ isPackaged: app.isPackaged, env: process.env }),
      // Trust the Windows certificate store too, as the renderer does: antivirus
      // HTTPS scanning, common on pharmacy PCs, signs with its own certificate,
      // which Node's built-in list doesn't have
      NODE_USE_SYSTEM_CA: '1',
    };

    writeBackendLog(
      `\n[${new Date().toISOString()}] Starting backend (${nodeExecutable}) from ${backendPath}, ` +
      `data: ${dataPath}, requested port: ${port || 'any free port'}\n`
    );

    let child;
    try {
      child = spawn(nodeExecutable, [path.join('src', 'index.js')], {
        cwd: backendPath,
        env,
        // 'ipc' gives us child.send()/'message' and lets the backend notice
        // (via 'disconnect') when this app exits, even if it crashes
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        // Don't flash a console window for node.exe on Windows
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }

    backendProcess = child;
    let settled = false;
    let ready = false;
    let recentStderr = '';

    const timer = setTimeout(() => {
      fail(new Error(`The backend did not start within ${BACKEND_READY_TIMEOUT_MS / 1000} seconds.`));
      child.kill();
    }, BACKEND_READY_TIMEOUT_MS);

    function succeed(actualPort) {
      if (settled) return;
      settled = true;
      ready = true;
      clearTimeout(timer);
      resolve(actualPort);
    }

    function fail(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    }

    child.stdout.on('data', (data) => writeBackendLog(data.toString()));
    child.stderr.on('data', (data) => {
      const text = data.toString();
      writeBackendLog(text);
      recentStderr = (recentStderr + text).slice(-2000);
    });

    child.on('message', async (message) => {
      if (message?.type === 'ready') {
        if (await isBackendHealthy(`http://${BACKEND_HOST}:${message.port}`, BACKEND_INSTANCE_ID)) {
          succeed(message.port);
        } else {
          // Something else answers on that port (possible on Windows when
          // another program holds it on all interfaces)
          const error = new Error(`The backend started on port ${message.port}, but could not be reached there.`);
          error.code = 'BACKEND_UNREACHABLE';
          fail(error);
          child.kill();
        }
      } else if (message?.type === 'error') {
        const error = new Error(message.message || 'The backend failed to start.');
        error.code = message.code;
        fail(error);
      }
    });

    child.on('error', (error) => fail(error));

    child.on('exit', (code, signal) => {
      writeBackendLog(`[${new Date().toISOString()}] Backend exited (code: ${code}, signal: ${signal})\n`);
      if (backendProcess === child) {
        backendProcess = null;
      }
      if (ready) {
        handleUnexpectedBackendExit(nodeExecutable, code);
      } else {
        fail(new Error(recentStderr.trim() || `The backend exited with code ${code} before it was ready.`));
      }
    });
  });
}

/**
 * Start the Express backend server and remember its URL
 */
async function startBackend() {
  if (EXTERNAL_BACKEND_URL) {
    const baseUrl = EXTERNAL_BACKEND_URL.replace(/\/+$/, '').replace(/\/api\/v1$/, '');
    if (!(await isBackendHealthy(baseUrl))) {
      throw new Error(`No backend is responding at ${baseUrl} (set by BACKEND_URL).`);
    }
    backendBaseUrl = baseUrl;
    console.log(`Using external backend at ${backendBaseUrl}`);
    return;
  }

  const nodeExecutable = getNodeExecutable();
  let port = PREFERRED_BACKEND_PORT;
  if (port !== 0 && !(await isPortAvailable(port))) {
    writeBackendLog(`Port ${port} is used by another program - using a free port instead\n`);
    port = 0;
  }

  try {
    backendPort = await spawnBackend(nodeExecutable, port);
  } catch (error) {
    if (!PORT_ERROR_CODES.has(error.code) || port === 0) {
      throw error;
    }
    // e.g. another program grabbed the port between our check and the bind
    writeBackendLog(`Port ${port} did not work (${error.code}) - retrying on a free port\n`);
    backendPort = await spawnBackend(nodeExecutable, 0);
  }

  backendBaseUrl = `http://${BACKEND_HOST}:${backendPort}`;
  backendReadyAt = Date.now();
  console.log(`Backend ready at ${backendBaseUrl}`);
}

/**
 * Restart the backend if it dies while the app is running
 */
async function handleUnexpectedBackendExit(nodeExecutable, code) {
  if (isQuitting || backendStopping) {
    return;
  }

  // A backend that ran for a while before dying gets a fresh set of retries
  if (Date.now() - backendReadyAt > BACKEND_STABLE_AFTER_MS) {
    backendRestartCount = 0;
  }
  sendToRenderer('backend:status', { state: 'restarting' });

  for (;;) {
    if (backendRestartCount >= MAX_CONSECUTIVE_BACKEND_RESTARTS) {
      sendToRenderer('backend:status', { state: 'failed' });
      const choice = await showBackendErrorDialog(
        new Error(`The backend keeps stopping unexpectedly (last exit code: ${code}).`),
        mainWindow
      );
      if (choice !== 'retry') {
        app.quit();
        return;
      }
      backendRestartCount = 0;
      sendToRenderer('backend:status', { state: 'restarting' });
    }

    // Back off 1s, 2s, 4s... so a crash loop doesn't spin the CPU
    backendRestartCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (backendRestartCount - 1)));
    if (isQuitting) {
      return;
    }

    try {
      // Reuse the same port so the URL the renderer already has stays valid
      let port;
      try {
        port = await spawnBackend(nodeExecutable, backendPort);
      } catch (error) {
        if (!PORT_ERROR_CODES.has(error.code)) {
          throw error;
        }
        port = await spawnBackend(nodeExecutable, 0);
      }

      const portChanged = port !== backendPort;
      backendPort = port;
      backendBaseUrl = `http://${BACKEND_HOST}:${backendPort}`;
      backendReadyAt = Date.now();
      sendToRenderer('backend:status', { state: 'ready' });
      if (portChanged && mainWindow && !mainWindow.isDestroyed()) {
        // The preload reads the backend URL when the page loads
        mainWindow.webContents.reload();
      }
      return;
    } catch (error) {
      writeBackendLog(`Backend restart failed: ${error.message}\n`);
    }
  }
}

/**
 * Stop the backend server gracefully (it closes the database cleanly),
 * killing it if it does not exit in time
 */
function stopBackend() {
  const child = backendProcess;
  if (!child) {
    return Promise.resolve();
  }

  console.log('Stopping backend server...');
  backendStopping = true;

  return new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      console.warn('Backend did not stop in time, killing it');
      child.kill('SIGKILL');
      setTimeout(resolve, 1000);
    }, BACKEND_STOP_TIMEOUT_MS);

    child.once('exit', () => {
      clearTimeout(forceTimer);
      resolve();
    });

    try {
      if (child.connected) {
        child.send({ type: 'shutdown' });
      } else {
        child.kill();
      }
    } catch {
      child.kill();
    }
  }).finally(() => {
    backendStopping = false;
  });
}

/**
 * Explain a backend failure and let the user retry, open the logs or quit.
 * Resolves with 'retry' or 'quit'.
 */
async function showBackendErrorDialog(error, parentWindow) {
  const options = {
    type: 'error',
    title: 'Adurofie PMS',
    message: 'Adurofie PMS could not start its data service.',
    detail: `${error.message}\n\nLog file: ${getBackendLogFile()}`,
    buttons: ['Retry', 'Open Logs Folder', 'Quit'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  };

  for (;;) {
    const parent = parentWindow && !parentWindow.isDestroyed() ? parentWindow : null;
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);

    if (response === 1) {
      fs.mkdirSync(getLogsPath(), { recursive: true });
      await shell.openPath(getLogsPath());
      continue;
    }
    return response === 0 ? 'retry' : 'quit';
  }
}

/**
 * Start the backend, asking the user what to do if it fails.
 * Resolves with true once the backend is ready, false if the user quits.
 */
async function startBackendWithRetry() {
  for (;;) {
    try {
      sendSplashStatus('Starting backend server...');
      await startBackend();
      return true;
    } catch (error) {
      console.error('Failed to start backend:', error);
      writeBackendLog(`Backend failed to start: ${error.message}\n`);
      sendSplashStatus('Backend startup failed');
      // The splash window is "always on top", so attach the dialog to it
      if ((await showBackendErrorDialog(error, splashWindow)) !== 'retry') {
        return false;
      }
    }
  }
}

/**
 * Open web/mail links in the user's browser or mail app. Anything else
 * (file:, custom protocols) is ignored - shell.openExternal would run it.
 */
function openExternalSafely(url) {
  try {
    if (['https:', 'http:', 'mailto:', 'tel:'].includes(new URL(url).protocol)) {
      shell.openExternal(url);
    }
  } catch {
    // Not a valid URL
  }
}

/**
 * Send an event to the renderer if the main window is alive
 */
function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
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
    openExternalSafely(url);
    return { action: 'deny' };
  });

  // Never let the window leave the app: a plain <a href="/page"> or a file
  // dropped on the window would otherwise replace it with a blank page.
  // Web links open in the system browser instead.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow.webContents.getURL();
    const target = new URL(url);
    const isSamePage = target.origin === new URL(current).origin &&
      target.pathname === new URL(current).pathname;
    if (isSamePage) {
      return; // hash-route changes and reloads
    }
    event.preventDefault();
    openExternalSafely(url);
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
  // Backend API URL and client token - read synchronously by the preload
  // script before the page's own scripts run (the port is only known at runtime)
  ipcMain.on('backend:getConnection', (event) => {
    event.returnValue = {
      apiUrl: backendBaseUrl ? `${backendBaseUrl}/api/v1` : null,
      clientToken: EXTERNAL_BACKEND_URL ? null : BACKEND_CLIENT_TOKEN,
    };
  });

  // Backend connection details (for diagnostics / support screens)
  ipcMain.handle('backend:info', () => {
    return {
      apiUrl: backendBaseUrl ? `${backendBaseUrl}/api/v1` : null,
      port: backendPort,
      external: Boolean(EXTERNAL_BACKEND_URL),
      logFile: getBackendLogFile(),
    };
  });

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
    if (updatesEnabled) {
      checkForUpdates();
      return { success: true };
    }
    return { success: false, message: 'Updates are off in development and test copies' };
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
 * Bring the existing main window to the front
 */
function focusMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

/**
 * App lifecycle events
 */
async function bootstrap() {
  console.log('Adurofie PMS Desktop starting...');

  // Setup IPC handlers
  setupIpcHandlers();

  // Show splash screen while loading
  createSplashWindow();

  // Start the backend server (asks the user to retry or quit on failure)
  const backendReady = await startBackendWithRetry();
  if (!backendReady) {
    app.quit();
    return;
  }
  sendSplashStatus('Backend server ready');

  // Create the main window
  sendSplashStatus('Loading application...');
  createWindow();

  // Setup application menu
  createMenu(mainWindow);

  // Initialize auto-updater (installed copies only, see updatesEnabled)
  if (updatesEnabled) {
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
}

// Only one copy of the app may run: a second copy would start a second
// backend against the same database. Launching again just focuses the window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusMainWindow);
  app.whenReady().then(bootstrap);
}

// Quit when all windows are closed (except on macOS)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Stop the backend before quitting so the database is closed cleanly and
// node.exe is not left running (an orphaned backend would also block
// installing updates). Quitting resumes once it has exited.
app.on('before-quit', (event) => {
  isQuitting = true;
  if (backendProcess) {
    event.preventDefault();
    stopBackend().finally(() => app.quit());
  }
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  dialog.showErrorBox('Error', `An unexpected error occurred: ${error.message}`);
});
