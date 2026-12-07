/**
 * Electron Main Process
 *
 * This is the main entry point for the Electron application.
 * It creates the browser window and manages the application lifecycle.
 */

import {
  app,
  BrowserWindow,
  shell,
  ipcMain,
  dialog,
  Tray,
  Menu,
  nativeImage,
  Notification,
  screen,
  autoUpdater as nativeAutoUpdater,
  net as electronNet,
  session,
  safeStorage,
} from 'electron';
import { allowPermission } from './permissions.js';
import { fileURLToPath } from 'url';
import path from 'path';
import net from 'net';
import crypto from 'crypto';
import { spawn, execSync } from 'child_process';
import fs from 'fs';
import { createMenu } from './menu.js';
import { withDevTools } from './devTools.js';
import { isDevelopmentRun, externalBackendUrl } from './runMode.js';
import { backupFolders, describeBackup, restoreAtStartup } from './startupRestore.js';
import { initUpdater, checkForUpdates, checkForUpdatesSilent } from './updater.js';
import { loadWindowState, trackWindowState } from './windowState.js';
import { licenceServerUrl } from './licenceServer.js';
import { cloudServerUrl } from './cloudServer.js';
import { relayLicenceRequest } from './licenceRelay.js';
import { createCloseFlow, closingWindowText } from './closeFlow.js';
import { openFolderOnly } from './openFolder.js';
import {
  LOGIN_ITEM_ARGS,
  STILL_RUNNING_BALLOON,
  servesOtherPcs,
  readSavedSharing,
  startsHidden,
  canStartWithWindows,
  loginItemChange,
  trayStatus,
  quitWhileServingQuestion,
} from './mainPc.js';
import { createTillMode } from './tillMode.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The app's icon (windows, notifications, the tray): public/ in a development
// run; an installed app has only dist/ (Vite copies public/ there), and
// without it there was no tray icon at all, so the main PC of the shop network
// couldn't stay in the tray
const APP_ICON = [
  path.join(__dirname, '..', 'public', 'icon.png'),
  path.join(__dirname, '..', 'dist', 'icon.png'),
].find((file) => fs.existsSync(file)) || null;

// Keep a global reference of the window object
let mainWindow = null;
let splashWindow = null;
// The small window shown while closing waits for a backup or a restore
let closingWindow = null;
let closingView = null;
let backendProcess = null;
let tray = null;

// A development run, not an installed app (never decided by NODE_ENV: runMode.js)
const isDev = isDevelopmentRun({ isPackaged: app.isPackaged });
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
// Development runs only: use a backend you started yourself (e.g. `npm run dev`
// in backend/) instead of spawning one, e.g. BACKEND_URL=http://127.0.0.1:3001.
// An installed app ignores it (runMode.js).
const EXTERNAL_BACKEND_URL = externalBackendUrl({ isPackaged: app.isPackaged, env: process.env });
const BACKEND_INSTANCE_ID = crypto.randomUUID();
const BACKEND_CLIENT_TOKEN = crypto.randomBytes(32).toString('hex');
const BACKEND_READY_TIMEOUT_MS = 60000;
// A start that is updating the data (a long migration, the safety copy
// before it) says so with progress messages: each one gives it another
// BACKEND_READY_TIMEOUT_MS, up to this long in all
const BACKEND_UPDATE_TIMEOUT_MS = 15 * 60 * 1000;
// Short, so the backend is gone before the NSIS updater force-closes the app.
// This kill is what bounds a stop: the backend's own 1.5 s exit timer can't
// fire while a big backup step runs on its main thread.
const BACKEND_STOP_TIMEOUT_MS = 2000;
// A quit within this time of "Restart Now" is the update's (no backup at
// closing: the installer stops the app about a second later anyway)
const UPDATE_QUIT_WINDOW_MS = 10 * 1000;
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
// The running backend process has said it is ready (false while it starts)
let backendReady = false;
// The backend's backup or restore job, from its {type: 'job'} messages
let backendJob = { job: null, phase: null };
// Questions to the backend over IPC awaiting an answer, by id
const pendingBackendRequests = new Map();
let nextBackendRequestId = 0;
let backendRestartCount = 0;
let backendLogStream = null;
let backendLogFailed = false;
let isQuitting = false;
let updateQuitRequestedAt = 0;

// The main PC of the shop network (electron/mainPc.js): the backend's last
// { enabled, running, port, error, inPlan } (null until it says)
let networkState = null;
// Windows started the app while this PC shares: no splash, no window until
// someone opens it from the tray (or the backend says it doesn't serve)
let startedHidden = false;
// Kept hidden at start: the saved size (maximizing would show the window,
// and its size is saved only once it has been shown) and the update check
let pendingWindowState = null;
let updateCheckWaiting = false;
let windowReadyToShow = false;
let stillRunningShown = false;

/**
 * Another PC on the shop network, using the main PC's data (LAN part 3,
 * electron/tillMode.js): main-pc.json in the data folder. No backend starts
 * here; the page's backend is a proxy to the main PC. Made in bootstrap
 * (safeStorage needs the app ready).
 */
let tillMode = null;

function makeTillMode() {
  return createTillMode({
    dataDir: getDataPath(),
    version: app.getVersion(),
    clientToken: BACKEND_CLIENT_TOKEN,
    // The device token, with Windows' DPAPI (this Windows user only)
    protect: {
      encrypt: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null),
      decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
    },
    onStatus: (status) => sendToRenderer('till:status', status),
    log: (message) => writeBackendLog(`[${new Date().toISOString()}] ${message}\n`),
  });
}

/** Only the main window's page may pair, retry or disconnect */
function fromMainWindow(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

/** The window again, now on the other data (the preload reads the new connection) */
function reloadMainWindow() {
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
  }, 100);
}

/**
 * Start as a PC that uses the main PC: the proxy, and the main PC asked once
 * so the window opens knowing whether it can work
 */
async function startTillMode() {
  sendSplashStatus('Connecting to the main PC...');
  for (;;) {
    try {
      await tillMode.start();
      backendBaseUrl = tillMode.baseUrl();
      backendPort = tillMode.port();
      return true;
    } catch (error) {
      // The proxy couldn't listen on this PC (almost never)
      writeBackendLog(`Could not start the connection to the main PC: ${error.message}\n`);
      if ((await showBackendErrorDialog(error, splashWindow)) !== 'retry') return false;
    }
  }
}

/**
 * The local pharmacy isn't set up (the first-run wizard): only then may a PC
 * with its own backend switch to the main PC's data
 */
async function localPharmacyIsSetUp() {
  if (!backendBaseUrl) return false;
  const answer = await electronNet.fetch(`${backendBaseUrl}/api/v1/setup/status`, {
    headers: { 'X-Client-Token': BACKEND_CLIENT_TOKEN },
  });
  const body = await answer.json();
  return body?.data?.initialized !== false;
}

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
    // The desktop app's database is always its SQLite file (DB_CLIENT, never
    // a DB_CLIENT or DATABASE_URL left in the PC's environment). NODE_ENV no
    // longer picks the database; it still sets the log format and lets the
    // Vite dev server's page through CORS
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      DB_CLIENT: 'sqlite',
      HOST: BACKEND_HOST,
      PORT: String(port),
      BACKEND_INSTANCE_ID,
      BACKEND_CLIENT_TOKEN,
      // The other PCs on the shop network must have the same version
      // (backend/src/middleware/network.js)
      APP_VERSION: app.getVersion(),
      DB_PATH: path.join(dataPath, 'pharmacy.db'),
      DATA_DIR: dataPath,
      // The backend re-checks the licence with the licence server
      // (backend/src/services/licenceCheck.js): the address the renderer
      // was built with
      LICENSE_API_URL: licenceServerUrl({ isPackaged: app.isPackaged, env: process.env }),
      // The cloud the main PC joins (backend/src/services/cloudLink.js):
      // none in an installed app until it is hosted; empty means none
      ADUROFIE_CLOUD_URL: cloudServerUrl({ isPackaged: app.isPackaged, env: process.env }) || '',
      // The backend's licence requests come back here to be sent with
      // Electron's network stack, so Windows' proxy settings apply
      // (electron/licenceRelay.js)
      ADUROFIE_NET_RELAY: '1',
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
    backendReady = false;
    let settled = false;
    let ready = false;
    let recentStderr = '';

    const startedAt = Date.now();
    let updating = false;
    let timer = null;
    // (Re)start the wait for 'ready'; never past BACKEND_UPDATE_TIMEOUT_MS
    function armTimer() {
      clearTimeout(timer);
      const left = BACKEND_UPDATE_TIMEOUT_MS - (Date.now() - startedAt);
      timer = setTimeout(() => {
        fail(new Error(
          updating
            ? `Updating your data did not finish within ${BACKEND_UPDATE_TIMEOUT_MS / 60000} minutes. Your data is safe: the update carries on where it stopped the next time the app opens.`
            : `The backend did not start within ${BACKEND_READY_TIMEOUT_MS / 1000} seconds.`
        ));
        child.kill();
      }, Math.max(0, Math.min(BACKEND_READY_TIMEOUT_MS, left)));
    }
    armTimer();

    function succeed(actualPort) {
      if (settled) return;
      settled = true;
      ready = true;
      if (backendProcess === child) {
        backendReady = true;
      }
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
      if (message?.type === 'licence-fetch') {
        // A licence check or the free plan: sent with net.fetch (proxy-aware)
        const result = await relayLicenceRequest(message, {
          licenceServer: licenceServerUrl({ isPackaged: app.isPackaged, env: process.env }),
          fetchImpl: (...args) => electronNet.fetch(...args),
        });
        if (child.connected) child.send(result);
        return;
      }
      if (message?.type === 'progress') {
        // A long migration at start-up (backend/src/db/migrations): keep
        // waiting while it reports, and show how far it is
        if (!settled) {
          updating = true;
          armTimer();
          const percent = message.total > 0 ? Math.min(100, Math.floor((message.done / message.total) * 100)) : null;
          sendSplashStatus(`${message.label || 'Updating your data...'}${percent === null ? '' : ` ${percent}%`} Please don't turn off the PC.`);
        }
      } else if (message?.type === 'job') {
        // A backup or restore started, changed phase or ended (also while
        // the backend starts: the safety copy before an update)
        if (backendProcess === child) {
          setBackendJob(message);
        }
        if (!settled) armTimer();
      } else if (message?.type === 'close-backup-stage' || message?.type === 'close-backup-result') {
        handleBackendAnswer(child, message);
      } else if (message?.type === 'network') {
        // Sharing with the other PCs switched on or off (electron/mainPc.js)
        if (backendProcess === child) {
          setNetworkState(message);
        }
      } else if (message?.type === 'ready') {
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
      settleBackendRequests(child);
      if (backendProcess === child) {
        backendProcess = null;
        backendReady = false;
        setBackendJob({ job: null, phase: null });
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
  // Closing (also while it waits for a backup or a restore): the app is
  // about to quit, so don't restart the backend or reload the window
  if (isQuitting || backendStopping || closeFlow.isClosing()) {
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
    if (isQuitting || closeFlow.isClosing()) {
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
 * The backend's job ({type: 'job', job, phase}): a backup, a restore
 * ('checking', 'replacing', 'finishing'), the safety copy before an update...
 * Closing and installing an update depend on it.
 */
function setBackendJob({ job = null, phase = null } = {}) {
  backendJob = { job, phase };
  closeFlow.jobChanged(backendJob);
}

/**
 * Ask the running backend something over IPC ({...message, id}) and resolve
 * with its {type: '<x>-result', id} answer. Never rejects: resolves with
 * { reason: 'backend-exited' } if the backend exits first. onStage gets its
 * {type: '<x>-stage', id} messages meanwhile.
 */
function askBackend(message, { onStage } = {}) {
  const child = backendProcess;
  if (!child || !child.connected) {
    return Promise.resolve({ ran: false, reason: 'backend-exited' });
  }
  nextBackendRequestId += 1;
  const id = `request-${nextBackendRequestId}`;
  return new Promise((resolve) => {
    pendingBackendRequests.set(id, { child, resolve, onStage });
    try {
      child.send({ ...message, id });
    } catch {
      pendingBackendRequests.delete(id);
      resolve({ ran: false, reason: 'backend-exited' });
    }
  });
}

function handleBackendAnswer(child, message) {
  const pending = pendingBackendRequests.get(message.id);
  if (!pending || pending.child !== child) {
    return;
  }
  if (message.type.endsWith('-stage')) {
    const { type: _type, id: _id, stage, ...details } = message;
    pending.onStage?.(stage, details);
    return;
  }
  pendingBackendRequests.delete(message.id);
  pending.resolve(message);
}

function settleBackendRequests(child) {
  for (const [id, pending] of pendingBackendRequests) {
    if (pending.child === child) {
      pendingBackendRequests.delete(id);
      pending.resolve({ ran: false, reason: 'backend-exited' });
    }
  }
}

/**
 * Explain a backend failure and let the user retry, restore a backup, open
 * the logs or quit. Resolves with 'retry' or 'quit'.
 */
async function showBackendErrorDialog(error, parentWindow) {
  const advice = error.code === 'DATABASE_TOO_NEW'
    ? 'If an older version of Adurofie was installed over a newer one, install the latest version instead: a backup only has what was saved before it was made.'
    : 'If the data on this PC is damaged, you can restore a backup. The data that is there now is kept as a safety copy.';
  const options = {
    type: 'error',
    title: 'Adurofie PMS',
    message: 'Adurofie PMS could not start its data service.',
    detail: `${error.message}\n\n${advice}\n\nLog file: ${getBackendLogFile()}`,
    buttons: ['Retry', 'Restore from a Backup...', 'Open Logs Folder', 'Quit'],
    defaultId: 0,
    cancelId: 3,
    noLink: true,
  };

  for (;;) {
    const parent = parentWindow && !parentWindow.isDestroyed() ? parentWindow : null;
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);

    if (response === 1) {
      if (await restoreBackupAtStartup(parent)) return 'retry';
      continue;
    }
    if (response === 2) {
      fs.mkdirSync(getLogsPath(), { recursive: true });
      await shell.openPath(getLogsPath());
      continue;
    }
    return response === 0 ? 'retry' : 'quit';
  }
}

/**
 * The backend that failed to start says so, then exits: wait for that (and
 * stop it after a few seconds) before touching its files
 */
async function stopFailedBackend(timeoutMs = 5000) {
  const child = backendProcess;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      setTimeout(resolve, 2000);
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Choose a backup and put it in place of this PC's data while the backend
 * is stopped (electron/startupRestore.js). Resolves with true when it was
 * restored, so the backend can start on it.
 */
async function restoreBackupAtStartup(parent) {
  const show = (options) => (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  const dataDir = getDataPath();
  const { backups } = backupFolders(dataDir);
  const chooser = {
    title: 'Choose the backup to restore',
    defaultPath: fs.existsSync(backups) ? backups : dataDir,
    buttonLabel: 'Choose',
    filters: [{ name: 'Adurofie backups', extensions: ['db'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile'],
  };
  const picked = parent ? await dialog.showOpenDialog(parent, chooser) : await dialog.showOpenDialog(chooser);
  if (picked.canceled || !picked.filePaths?.length) return false;

  const file = picked.filePaths[0];
  const info = describeBackup(file);
  let made = '';
  try {
    made = info ? `${info.label}, made ${info.createdAt.toLocaleString()}` : `Last changed ${fs.statSync(file).mtime.toLocaleString()}`;
  } catch {
    made = '';
  }
  const { response } = await show({
    type: 'warning',
    title: 'Adurofie PMS',
    message: 'Replace the data on this PC with this backup?',
    detail:
      `${path.basename(file)}${made ? `\n${made}` : ''}\n\n` +
      'Sales and changes saved after this backup was made will be gone from this PC. ' +
      'The data that is there now is not deleted: it is kept as a safety copy, which you can restore in Settings > Backup & Restore.',
    buttons: ['Restore', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return false;

  await stopFailedBackend();
  try {
    const { keptAs } = restoreAtStartup({ dataDir, backupFile: file });
    writeBackendLog(`[${new Date().toISOString()}] Restored ${path.basename(file)} at startup; the data before is kept as ${keptAs || '(there was none)'}\n`);
    sendSplashStatus('Starting with the restored data...');
    return true;
  } catch (restoreError) {
    writeBackendLog(`[${new Date().toISOString()}] Restore at startup failed: ${restoreError.message}\n`);
    await show({
      type: 'error',
      title: 'Adurofie PMS',
      message: 'The backup was not restored.',
      detail: restoreError.message,
      buttons: ['OK'],
      noLink: true,
    });
    return false;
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
      if (closeFlow.isClosing()) {
        // The splash screen was closed: the backend was stopped on purpose
        return false;
      }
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
    webPreferences: withDevTools({
      preload: path.join(__dirname, 'splashPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    }, { isPackaged: app.isPackaged }),
    icon: APP_ICON || undefined,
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
 * The closing window (electron/closing.html): what closing is waiting for,
 * with "Close now" / "Close anyway". Created the first time it is needed, so
 * a close with nothing to wait for shows no window at all.
 */
function showClosingWindow(view) {
  closingView = { ...view, ...closingWindowText(view) };
  if (closingWindow && !closingWindow.isDestroyed()) {
    sendClosingView();
    if (!closingWindow.isVisible()) {
      closingWindow.show();
    }
    return;
  }

  closingWindow = new BrowserWindow({
    width: 460,
    height: 270,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    center: true,
    // In the taskbar, titled with what it waits for
    skipTaskbar: false,
    alwaysOnTop: true,
    show: false,
    title: closingView.windowTitle,
    backgroundColor: '#1e40af',
    webPreferences: withDevTools({
      preload: path.join(__dirname, 'closingPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    }, { isPackaged: app.isPackaged }),
    icon: APP_ICON || undefined,
  });
  const win = closingWindow;
  win.loadFile(path.join(__dirname, 'closing.html'));
  win.webContents.on('did-finish-load', sendClosingView);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });
  // Alt+F4 on this window: the same as its button (a restore isn't left
  // before "Close anyway" is offered)
  win.on('close', (event) => {
    if (!closeFlow.isApproved()) {
      event.preventDefault();
      closeFlow.closeNow();
    }
  });
  win.on('query-session-end', () => closeFlow.sessionEnding());
  win.on('session-end', () => closeFlow.sessionEnding({ final: true }));
  win.on('closed', () => {
    if (closingWindow === win) {
      closingWindow = null;
    }
  });
}

function sendClosingView() {
  if (closingWindow && !closingWindow.isDestroyed() && closingView) {
    closingWindow.setTitle(closingView.windowTitle);
    closingWindow.webContents.send('closing:view', closingView);
  }
}

function hideClosingWindow() {
  if (closingWindow && !closingWindow.isDestroyed()) {
    closingWindow.hide();
  }
}

function focusClosingWindow() {
  if (closingWindow && !closingWindow.isDestroyed() && closingWindow.isVisible()) {
    closingWindow.focus();
    return true;
  }
  return false;
}

/**
 * Closing while a restore is still checking its backup: nothing has been
 * changed yet, so closing would cancel it
 */
async function askAboutRestoreCheck() {
  const options = {
    type: 'question',
    title: 'Adurofie PMS',
    message: 'A backup is being checked before it is restored.',
    detail: 'Nothing has been changed yet. If you close Adurofie now, the restore is cancelled and your data stays as it is.',
    buttons: ['Keep Adurofie open', 'Cancel the restore and close'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return response === 1 ? 'cancel-and-close' : 'keep-open';
}

/**
 * Every way of closing the app goes through this (electron/closeFlow.js):
 * the backup at closing, waiting for a restore, and never holding up an
 * update or Windows shutting down
 */
const closeFlow = createCloseFlow({
  getBackend: () => ({ running: Boolean(backendProcess), ready: Boolean(backendProcess) && backendReady }),
  getJob: () => backendJob,
  requestCloseBackup: ({ onStage }) => askBackend({ type: 'close-backup' }, { onStage }),
  showClosingWindow,
  hideClosingWindow,
  focusClosingWindow,
  hideMainWindow: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  },
  showMainWindow: focusMainWindow,
  askAboutRestoreCheck,
  stopBackend,
  // The main PC: closing the window leaves Adurofie in the tray (there must
  // be a tray icon to open it again from)
  keepRunningInTray: () => servesOtherPcs(networkState) && Boolean(tray),
  hideToTray,
  onApprove: () => {
    isQuitting = true;
  },
  quit: () => app.quit(),
  log: (message) => writeBackendLog(`[${new Date().toISOString()}] ${message}\n`),
});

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
    // No developer tools in an installed app (electron/devTools.js)
    webPreferences: withDevTools({
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    }, { isPackaged: app.isPackaged }),
    icon: APP_ICON || undefined,
    show: false, // Don't show until ready
    titleBarStyle: 'default',
    autoHideMenuBar: false,
  });

  if (keepHiddenAtStart()) {
    // Applied when it is first shown (focusMainWindow)
    pendingWindowState = windowState;
  } else {
    applyWindowState(windowState);
  }

  // Show window when ready and close splash
  mainWindow.once('ready-to-show', () => {
    windowReadyToShow = true;
    closeSplash();
    if (keepHiddenAtStart()) {
      return;
    }
    if (pendingWindowState) {
      // Started by Windows, but this PC doesn't serve the other PCs after all
      focusMainWindow();
    } else {
      mainWindow.show();
    }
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

  // The X, Alt+F4 and Ctrl+W: the close flow decides (a backup first, a
  // restore to wait for) and closes the app itself when it is done
  mainWindow.on('close', (event) => {
    if (!closeFlow.request('window')) {
      event.preventDefault();
    }
  });

  // Windows is shutting down, restarting or logging off. Never hold it up:
  // no backup at closing (a PC switched off with Adurofie open is backed up
  // a few minutes after Adurofie next opens), and the backend is asked to
  // stop at once (SQLite's journal keeps the data whole if Windows is faster)
  mainWindow.on('query-session-end', () => closeFlow.sessionEnding());
  mainWindow.on('session-end', () => {
    closeFlow.sessionEnding({ final: true });
    try {
      if (backendProcess?.connected) backendProcess.send({ type: 'shutdown' });
    } catch {
      // Windows ends the process anyway
    }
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
    const usesMainPc = Boolean(tillMode?.isOn());
    event.returnValue = {
      apiUrl: backendBaseUrl ? `${backendBaseUrl}/api/v1` : null,
      clientToken: EXTERNAL_BACKEND_URL && !usesMainPc ? null : BACKEND_CLIENT_TOKEN,
      // This PC uses the main PC's data (the page hides what only the main PC does)
      tillMode: usesMainPc,
    };
  });

  // Backend connection details (for diagnostics / support screens)
  ipcMain.handle('backend:info', () => {
    return {
      apiUrl: backendBaseUrl ? `${backendBaseUrl}/api/v1` : null,
      port: backendPort,
      external: Boolean(EXTERNAL_BACKEND_URL),
      tillMode: Boolean(tillMode?.isOn()),
      logFile: getBackendLogFile(),
    };
  });

  // --- Using the main PC's data (LAN part 3, electron/tillMode.js) ---

  // The main PC, this PC's name there and the last status
  ipcMain.handle('till:info', () => tillMode.info());
  ipcMain.handle('till:getStatus', () => tillMode.status());
  ipcMain.handle('till:retry', (event) => (fromMainWindow(event) ? tillMode.retry() : null));

  // Pair with the main PC (the first-run wizard, or pairing again), then
  // reload the window on the main PC's data. A PC whose own pharmacy is set
  // up never switches over: its data would sit unused.
  ipcMain.handle('till:pair', async (event, { address, code, name } = {}) => {
    if (!fromMainWindow(event)) return { ok: false, code: 'FORBIDDEN', message: 'Not allowed' };
    try {
      if (!tillMode.isOn() && (await localPharmacyIsSetUp())) {
        return {
          ok: false,
          code: 'PHARMACY_SET_UP',
          message: 'This PC already has its own pharmacy set up, so it can\'t use the main PC\'s data instead.',
        };
      }
      const paired = await tillMode.pair({ address, code, name });
      if (!tillMode.isOn()) {
        await stopBackend();
        backendProcess = null;
        if (!(await startTillMode())) {
          app.quit();
          return { ok: false, code: 'MAIN_PC_UNREACHABLE', message: 'Could not start the connection to the main PC' };
        }
      }
      reloadMainWindow();
      return { ok: true, info: paired };
    } catch (error) {
      writeBackendLog(`[${new Date().toISOString()}] Pairing with the main PC failed: ${error.code || ''} ${error.message}\n`);
      return { ok: false, code: error.code || 'PAIRING_FAILED', message: error.message };
    }
  });

  // Stop using the main PC: this PC's own data again (its own backend)
  ipcMain.handle('till:disconnect', async (event) => {
    if (!fromMainWindow(event) || !tillMode.isOn()) return { ok: false };
    await tillMode.disconnect();
    backendBaseUrl = null;
    backendPort = null;
    if (!(await startBackendWithRetry())) {
      app.quit();
      return { ok: false };
    }
    reloadMainWindow();
    return { ok: true };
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

  // Open a folder in File Explorer: folders only (electron/openFolder.js),
  // since opening a file would run its program
  ipcMain.handle('shell:openPath', async (event, folderPath) =>
    openFolderOnly(folderPath, { stat: (target) => fs.promises.stat(target), openPath: (target) => shell.openPath(target) })
  );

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

      // Create a hidden window for printing: the receipt is plain HTML, so
      // it runs no scripts and can't navigate or open windows
      const printWindow = new BrowserWindow({
        show: false,
        webPreferences: withDevTools({
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          javascript: false,
        }, { isPackaged: app.isPackaged }),
      });
      printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printWindow.webContents.on('will-navigate', (navigation) => navigation.preventDefault());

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

  // (No file:write: the page used to be able to write any file anywhere
  // without a dialog, and nothing used it. Files are saved through file:save,
  // where the user picks the place.)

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
        icon: options.icon || APP_ICON || undefined,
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

  // "Close now" / "Close anyway" in the closing window
  ipcMain.on('closing:close-now', (event) => {
    if (closingWindow && !closingWindow.isDestroyed() && event.sender === closingWindow.webContents) {
      closeFlow.closeNow();
    }
  });
}

/**
 * Create system tray icon. Its menu opens or quits Adurofie, and says
 * whether this PC is sharing with the other PCs (electron/mainPc.js).
 */
function createTray() {
  const iconPath = APP_ICON;

  if (!iconPath) {
    console.log('No tray icon found, skipping tray creation');
    return;
  }

  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  updateTray();

  tray.on('click', openFromTray);
}

/** The tray's tooltip and menu, from the sharing state */
function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const { tooltip, line } = trayStatus(networkState);
  tray.setToolTip(tooltip);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Adurofie PMS', click: openFromTray },
    ...(line ? [{ type: 'separator' }, { label: line, enabled: false }] : []),
    { type: 'separator' },
    { label: 'Quit Adurofie PMS', click: () => quitAdurofie() },
  ]));
}

function openFromTray() {
  // Closing: the main window is hidden on purpose
  if (closeFlow.focus()) {
    return;
  }
  focusMainWindow();
}

/**
 * The main PC's window closed: hide it, Adurofie keeps running in the tray
 * (the close flow decides, electron/closeFlow.js)
 */
function hideToTray() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  if (!stillRunningShown && tray && !tray.isDestroyed()) {
    stillRunningShown = true;
    try {
      tray.displayBalloon(STILL_RUNNING_BALLOON);
    } catch (error) {
      console.warn('Could not show the tray notice:', error);
    }
  }
}

/**
 * The tray's Quit and File > Exit. On the main PC it first warns that the
 * other PCs stop; then the close flow closes as usual (the backup at closing).
 */
async function quitAdurofie() {
  if (servesOtherPcs(networkState) && !closeFlow.isClosing()) {
    const options = quitWhileServingQuestion();
    const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (response !== 1) return;
  }
  app.quit();
}

/**
 * The backend's sharing state (sent at start and after each change): the
 * tray, starting with Windows, and showing a window kept hidden at start
 * when this PC turns out not to serve the other PCs
 */
function setNetworkState(message) {
  networkState = {
    enabled: message.enabled === true,
    running: message.running === true,
    port: message.port ?? null,
    error: message.error || null,
    inPlan: message.inPlan === true,
  };
  updateTray();
  applyLoginItem();
  if (startedHidden && !servesOtherPcs(networkState) && windowReadyToShow && !closeFlow.isClosing()) {
    focusMainWindow();
  }
}

/**
 * Start with Windows (in the tray) while this PC serves the other PCs, and
 * not otherwise. Installed copies only: a development run or a test copy
 * would replace the installed app's entry (electron/mainPc.js).
 */
function applyLoginItem() {
  const allowed = canStartWithWindows({ isPackaged: app.isPackaged, userDataOverride: USER_DATA_OVERRIDE });
  if (!allowed) return;
  try {
    const current = app.getLoginItemSettings({ args: LOGIN_ITEM_ARGS }).openAtLogin;
    const change = loginItemChange({ allowed, serving: servesOtherPcs(networkState), current });
    if (!change) return;
    app.setLoginItemSettings(change);
    writeBackendLog(`[${new Date().toISOString()}] Start with Windows: ${change.openAtLogin ? 'on' : 'off'}\n`);
  } catch (error) {
    writeBackendLog(`[${new Date().toISOString()}] Could not change starting with Windows: ${error?.message || error}\n`);
  }
}

/** Kept hidden: started by Windows, while this PC serves (or hasn't said yet) */
function keepHiddenAtStart() {
  return startedHidden && (networkState === null || servesOtherPcs(networkState));
}

/** The saved size and place, and saving them from now on */
function applyWindowState(windowState) {
  if (windowState.isMaximized) {
    mainWindow.maximize();
  }
  trackWindowState(mainWindow);
}

/**
 * Bring the existing main window to the front
 */
function focusMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    startedHidden = false;
    if (pendingWindowState) {
      const windowState = pendingWindowState;
      pendingWindowState = null;
      applyWindowState(windowState);
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (updateCheckWaiting) {
      updateCheckWaiting = false;
      setTimeout(() => checkForUpdatesSilent(), 10000);
    }
  }
}

/**
 * App lifecycle events
 */
async function bootstrap() {
  console.log('Adurofie PMS Desktop starting...');

  // The camera (video only) and the clipboard for the app's own pages, nothing
  // else (electron/permissions.js): Electron would otherwise grant every request
  const devServerOrigin = isDev ? `http://localhost:${FRONTEND_PORT}` : null;
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const allowed = allowPermission(permission, details, { pageUrl: webContents.getURL(), devServerOrigin });
    if (!allowed) console.log(`Refused a page's request for "${permission}"`);
    callback(allowed);
  });

  // Setup IPC handlers
  tillMode = makeTillMode();
  setupIpcHandlers();

  // This PC uses the main PC's data (main-pc.json): no backend of its own
  const usesMainPc = tillMode.isConfigured();

  // Windows started the app (the login item) and this PC shares with the
  // other PCs: start in the tray, without the splash screen or the window
  startedHidden = !usesMainPc && startsHidden({ argv: process.argv, saved: readSavedSharing(getDataPath()) });

  // Show splash screen while loading
  if (!startedHidden) {
    createSplashWindow();
  }

  // Start the backend server (asks the user to retry or quit on failure),
  // or the connection to the main PC
  const started = usesMainPc ? await startTillMode() : await startBackendWithRetry();
  if (closeFlow.isClosing()) {
    // The splash screen was closed while the backend started
    return;
  }
  if (!started) {
    app.quit();
    return;
  }
  sendSplashStatus('Backend server ready');

  // Create the main window
  sendSplashStatus('Loading application...');
  createWindow();

  // Setup application menu (File > Exit warns on the main PC, like the tray)
  createMenu(mainWindow, { onQuit: quitAdurofie });

  // Initialize auto-updater (installed copies only, see updatesEnabled)
  if (updatesEnabled) {
    initUpdater(() => mainWindow, {
      getJob: () => backendJob,
      isClosing: () => closeFlow.isClosing(),
      // "Restart Now": the quit that follows installs the update
      onInstall: () => {
        updateQuitRequestedAt = Date.now();
      },
    });
    try {
      // electron-updater emits this on Electron's own autoUpdater just
      // before it quits to install (kept in case "Restart Now" ever
      // reaches quitAndInstall another way)
      nativeAutoUpdater.on('before-quit-for-update', () => {
        updateQuitRequestedAt = Date.now();
      });
    } catch (error) {
      console.warn('Could not watch for update installs:', error);
    }
    // Check for updates silently on startup (after 10 seconds). Started in
    // the tray: once someone opens the window, so its questions aren't
    // asked of an empty screen.
    setTimeout(() => {
      if (keepHiddenAtStart()) {
        updateCheckWaiting = true;
      } else {
        checkForUpdatesSilent();
      }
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
  // While closing, the main window may be hidden on purpose: show the
  // closing window instead
  app.on('second-instance', () => {
    if (!closeFlow.focus()) focusMainWindow();
  });
  app.whenReady().then(bootstrap);
}

// Quit when all windows are closed (except on macOS)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// File > Exit, the last window closing, "Restart Now" for an update. The close
// flow backs up first if needed (not for an update), then stops the backend so
// the database is closed cleanly and node.exe is not left running (an
// orphaned backend would also block installing updates), and quits again.
// Not emitted when Windows shuts down or logs off (see 'session-end').
app.on('before-quit', (event) => {
  const source = Date.now() - updateQuitRequestedAt < UPDATE_QUIT_WINDOW_MS ? 'update' : 'quit';
  if (!closeFlow.request(source)) {
    event.preventDefault();
  }
});

// A PC using the main PC: stop the checks and the proxy
app.on('will-quit', () => {
  tillMode?.stop().catch(() => {});
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  dialog.showErrorBox('Error', `An unexpected error occurred: ${error.message}`);
});
