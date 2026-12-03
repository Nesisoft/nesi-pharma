/**
 * The main PC sharing its backend with the other PCs of the pharmacy (LAN,
 * the multiPc plan feature; roadmap section 8).
 *
 * The backend always listens on 127.0.0.1 for the app's own window. While
 * sharing is on it also listens on the shop network: HTTPS with this PC's
 * certificate (services/networkCertificate.js) on a fixed port (DEFAULT_PORT
 * unless changed), on every network the PC is on. Requests that arrive there
 * are marked req.fromNetwork, and middleware/network.js lets through only the
 * paired PCs (and pairing itself), with the same routes and sign-in as the
 * main PC's own window.
 *
 * Sharing is a setting of this PC (network-sharing.json in the data folder:
 * { enabled, port }), not of the pharmacy's data, like the backup folders: a
 * backup restored on another PC doesn't share from there. NETWORK_HOST (tests:
 * 127.0.0.1) listens on one address only.
 */
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';
import { getDatabaseFile } from '../config/database.js';
import { getNetworkIdentity } from './networkCertificate.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('network-sharing');
export const SHARING_FILE = 'network-sharing.json';
export const DEFAULT_PORT = 47821;

let handler = null;
let server = null;
let state = { running: false, port: null, error: null };
// Told when the setting or the listener changes (src/index.js tells the
// desktop app, which keeps running in the tray while sharing)
const changeListeners = new Set();
// No data folder (an in-memory database: tests): kept for this run
let memorySettings = null;

function dataFolder() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const file = getDatabaseFile();
  return file ? path.dirname(file) : null;
}

function settingsFile() {
  const folder = dataFolder();
  return folder ? path.join(folder, SHARING_FILE) : null;
}

/**
 * listener() after each change of the setting or the listener (it reads the
 * new state itself). Returns a function that stops telling it.
 */
export function onSharingChange(listener) {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function changed() {
  for (const listener of [...changeListeners]) {
    try {
      listener();
    } catch (error) {
      log.warn({ err: error }, 'A sharing change listener failed');
    }
  }
}

/** A port the shop network may use: 1024 to 65535 */
export function isUsablePort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

/** { enabled, port }: this PC's sharing setting */
export function readSharingSettings() {
  const defaults = { enabled: false, port: DEFAULT_PORT };
  const file = settingsFile();
  let saved = memorySettings;
  if (file) {
    try {
      saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    } catch (error) {
      log.warn({ err: error, file }, 'Could not read the sharing setting: sharing stays off');
      saved = null;
    }
  }
  return {
    enabled: saved?.enabled === true,
    port: isUsablePort(saved?.port) ? saved.port : defaults.port,
  };
}

export function writeSharingSettings({ enabled, port }) {
  const value = { enabled: enabled === true, port: isUsablePort(port) ? port : DEFAULT_PORT };
  const file = settingsFile();
  if (!file) {
    memorySettings = value;
    changed();
    return value;
  }
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2));
  fs.renameSync(temporary, file);
  changed();
  return value;
}

/** The app (src/index.js) or a test's app: what the network listener serves */
export function setNetworkHandler(app) {
  handler = app;
}

/** { running, port, error } of the network listener */
export function networkListenerState() {
  return { ...state };
}

/** This PC's addresses on its networks (IPv4, not loopback): [{ address, network }] */
export function networkAddresses() {
  const addresses = [];
  for (const [network, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push({ address: entry.address, network });
    }
  }
  return addresses;
}

function refusal(error, port) {
  if (error.code === 'EADDRINUSE') return `Port ${port} is already used by another program on this PC. Choose another port.`;
  if (error.code === 'EACCES') return `Windows didn't let Adurofie use port ${port}. Choose another port.`;
  return error.message;
}

/** Stop listening on the shop network (the PCs connected stop at once) */
export async function stopNetworkListener() {
  const closing = server;
  server = null;
  state = { running: false, port: null, error: null };
  if (!closing) {
    changed();
    return;
  }
  await new Promise((resolve) => {
    closing.close(() => resolve());
    closing.closeAllConnections?.();
  });
  log.info('Stopped sharing on the shop network');
  changed();
}

/**
 * Listen on the shop network on `port`. Never throws: a port in use leaves
 * { running: false, error } for Settings to show.
 */
export async function startNetworkListener({ port = readSharingSettings().port } = {}) {
  if (!handler) throw new Error('setNetworkHandler() first');
  if (server && state.running && state.port === port) return networkListenerState();
  await stopNetworkListener();
  const { certificate, privateKey } = getNetworkIdentity();
  const listening = https.createServer({ cert: certificate, key: privateKey, minVersion: 'TLSv1.2' }, (req, res) => {
    req.fromNetwork = true;
    handler(req, res);
  });
  // A PC that drops the connection half-way through the handshake
  listening.on('tlsClientError', () => {});
  server = listening;
  await new Promise((resolve) => {
    const failed = (error) => {
      if (server === listening) server = null;
      state = { running: false, port: null, error: refusal(error, port) };
      log.warn({ err: error, port }, 'Could not share on the shop network');
      resolve();
    };
    listening.once('error', failed);
    listening.listen(port, process.env.NETWORK_HOST || undefined, () => {
      listening.off('error', failed);
      listening.on('error', (error) => log.error({ err: error }, 'Network listener error'));
      state = { running: true, port: listening.address().port, error: null };
      log.info({ port: state.port }, 'Sharing on the shop network');
      resolve();
    });
  });
  changed();
  return networkListenerState();
}

/** At start: share if this PC's setting says so */
export async function startSharingIfOn() {
  const settings = readSharingSettings();
  if (!settings.enabled) return networkListenerState();
  return startNetworkListener({ port: settings.port });
}

/** Forget the setting kept in memory (tests) */
export function resetSharingForTests() {
  memorySettings = null;
}
