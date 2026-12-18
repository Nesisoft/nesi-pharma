/**
 * The cloud server (roadmap section 8: a database per pharmacy, owner's
 * decision 2026-12-07): the desktop app's API (apiRoutes.js) for every
 * pharmacy that joined the cloud, each in its own PostgreSQL database. Each
 * request says its pharmacy with its pharmacy code (X-Pharmacy-Code,
 * middleware/pharmacyContext.js), and runs on that pharmacy's database.
 *
 * Run with DB_CLIENT=postgres, PHARMACY_DIRECTORY_URL (the directory
 * database; the pharmacies' databases are on the same server), HOST and PORT:
 * `npm run cloud` in backend/.
 *
 * Pharmacies are added from their desktop backups with the command line
 * (scripts/cloud-pharmacy.js, services/cloudPharmacies.js). At each start,
 * once it listens, every pharmacy's database is brought up to this version,
 * one after another; a pharmacy's request that comes first does its own.
 *
 * The app in a browser (phase 2 step 4): the web build (`npm run build:cloud`
 * at the top of the repository, into dist-cloud/; CLOUD_WEB_DIR names another
 * folder) is served at /, so the API is on the same address. Its sign-in asks
 * for the pharmacy code as well as the username and password, and every
 * request then sends the code. There is no first-run wizard here: a pharmacy
 * joins from its main PC's backup. Each pharmacy's plan comes from its main
 * PC's licence (services/entitlement.js); activating a licence, its checks
 * and backups stay on the main PC (middleware/network.js mainPcOnly).
 *
 * A pharmacy's main PC joins with an invite code from Adurofie and then syncs
 * with its device token (phase 3; routes/cloudJoin.js). The admin platform's
 * server sends signed commands to /api/v1/admin (phase 5 step 2;
 * routes/cloudAdmin.js, services/adminCommands.js: ADMIN_COMMAND_PUBLIC_KEYS). Each pharmacy's
 * record of changes is pruned 10 minutes after the start, then every hour
 * (services/outboxPruning.js). The proxy in front (TRUST_PROXY) and the
 * limits on requests per address come first (middleware/requestLimits.js).
 */
import fs from 'fs';
import path from 'path';
import express from 'express';
import { fileURLToPath, pathToFileURL } from 'url';
import { isCloudServer, closeConnections } from './config/database.js';
import { migrateDirectory } from './db/directory/directory.js';
import { prepareEveryPharmacy } from './services/cloudPharmacies.js';
import { startOutboxPruning } from './services/outboxPruning.js';
import { pharmacyContext } from './middleware/pharmacyContext.js';
import { joinRouter, syncRouter } from './routes/cloudJoin.js';
import { adminRouter } from './routes/cloudAdmin.js';
import { adminCommandKeys, MAX_COMMAND_BYTES } from './services/adminCommands.js';
import { mountApiRoutes, addApiErrorHandlers } from './apiRoutes.js';
import { addRequestLimits, trustProxySetting, requestLimitSettings } from './middleware/requestLimits.js';
import { successResponse, errorResponse } from './utils/helpers.js';
import { requestLogger, createLogger, flushLogs } from './utils/logger.js';

const log = createLogger('cloud');

// The desktop's own: its backups (a database file), its shop network and
// joining the cloud (Settings > Cloud on the main PC)
export const DESKTOP_ONLY_ROUTES = Object.freeze(['backups', 'network', 'cloud']);

/** The web build's folder: CLOUD_WEB_DIR, else dist-cloud/ at the top of the repository */
export function webAppFolder(env = process.env) {
  return env.CLOUD_WEB_DIR ? path.resolve(env.CLOUD_WEB_DIR) : fileURLToPath(new URL('../../dist-cloud', import.meta.url));
}

/**
 * The cloud server's Express app (not listening yet). webDir: the web build
 * to serve at / (default webAppFolder(); not served when it has no
 * index.html). adminKeys: the admin platform's public keys (default
 * ADMIN_COMMAND_PUBLIC_KEYS; a key that can't be read stops it here).
 * trustProxy and limits: the proxy in front and the limits on requests
 * (default TRUST_PROXY and the RATE_LIMIT_ settings; middleware/requestLimits.js,
 * a setting it can't use stops it here too).
 */
export function createCloudApp({
  webDir = webAppFolder(),
  adminKeys = adminCommandKeys(),
  trustProxy = trustProxySetting(),
  limits = requestLimitSettings(),
} = {}) {
  if (!isCloudServer) {
    throw new Error('Not the cloud server: set DB_CLIENT=postgres and PHARMACY_DIRECTORY_URL');
  }
  const app = express();
  app.disable('x-powered-by');
  // Before anything reads a request: a flood is turned away before its body
  // is parsed or each request logged
  addRequestLimits(app, { trustProxy, limits });
  // A command's signature covers its bytes: read as they are, before the
  // JSON parser (which then leaves them)
  app.use('/api/v1/admin', express.raw({ type: () => true, limit: MAX_COMMAND_BYTES }));
  app.use(express.json({ limit: '10mb' }));
  app.use(requestLogger);

  // Need no pharmacy. ip: the caller's address as the cloud sees it; not your
  // own public address: TRUST_PROXY doesn't match the proxies in front
  app.get('/api/v1/health', (req, res) => {
    res.json({ success: true, cloud: true, message: 'Adurofie PMS cloud is running', timestamp: new Date().toISOString(), ip: req.ip });
  });
  // The app asks this first (whether to show the first-run wizard): here it
  // learns it is on the cloud, so its sign-in asks for the pharmacy code
  app.get('/api/v1/setup/status', (req, res) => {
    res.json(successResponse({ status: 'READY', initialized: true, cloud: true }));
  });
  app.use('/api/v1/setup', (req, res) => {
    res
      .status(404)
      .json(errorResponse('NOT_ON_CLOUD', "The first-run setup is in the desktop app only. A pharmacy joins the cloud from its main PC's backup."));
  });

  if (webDir && fs.existsSync(path.join(webDir, 'index.html'))) {
    app.use(
      express.static(webDir, {
        index: 'index.html',
        // A new version's page at once; its files have new names
        setHeaders: (res, file) => {
          if (path.basename(file) === 'index.html') res.setHeader('Cache-Control', 'no-cache');
        },
      })
    );
  } else {
    log.info({ webDir }, 'No web build to serve (npm run build:cloud): the API only');
  }

  // A pharmacy's PCs: joining with an invite code, then syncing with the
  // PC's device token (routes/cloudJoin.js), never the pharmacy code
  app.use('/api/v1/join', joinRouter());
  app.use('/api/v1/sync', syncRouter());
  // The admin platform's server: signed commands, never a pharmacy's
  app.use('/api/v1/admin', adminRouter({ keys: adminKeys }));

  // Every other request runs in its pharmacy's database
  app.use('/api/v1', pharmacyContext());
  mountApiRoutes(app, { leaveOut: DESKTOP_ONLY_ROUTES });
  addApiErrorHandlers(app, log);
  return app;
}

/** Bring the directory up to date, then listen on HOST:PORT */
export async function startCloudServer({ host = process.env.HOST || '127.0.0.1', port = Number(process.env.PORT) || 3002 } = {}) {
  await migrateDirectory();
  const app = createCloudApp();
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(port, host, () => resolve(listening));
    listening.once('error', reject);
  });
  const address = server.address();
  log.info({ host: address.address, port: address.port }, 'Cloud server started');

  // Every pharmacy's database up to this version, one after another
  prepareEveryPharmacy({
    onPharmacy: (result) => {
      if (!result.ok) log.error({ pharmacy: result.code, error: result.error }, "A pharmacy's database could not be updated or checked");
    },
  })
    .then((results) => {
      log.info({ pharmacies: results.length, failed: results.filter((result) => !result.ok).length }, 'Pharmacy databases updated');
    })
    .catch((error) => log.error({ err: error }, 'Could not update the pharmacy databases'));

  // The record of changes the PCs fetch from no longer keeps what none needs
  const stopPruning = startOutboxPruning({ log });

  const stop = async (signal) => {
    log.info({ signal }, 'Cloud server stopping');
    server.close();
    await stopPruning();
    await closeConnections();
    await flushLogs();
    process.exit(0);
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startCloudServer().catch((error) => {
    log.fatal({ err: error }, 'The cloud server could not start');
    process.exitCode = 1;
  });
}
