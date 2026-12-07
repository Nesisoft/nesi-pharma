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
 * Still to come (roadmap section 8): the sign-in page with the code and the
 * plans from each main PC's licence (phase 2 step 4), sync (phase 3), and
 * what hosting needs (HTTPS, the online view's CORS, limits: phase 5).
 */
import express from 'express';
import { pathToFileURL } from 'url';
import { isCloudServer, closeConnections } from './config/database.js';
import { migrateDirectory } from './db/directory/directory.js';
import { prepareEveryPharmacy } from './services/cloudPharmacies.js';
import { pharmacyContext } from './middleware/pharmacyContext.js';
import { mountApiRoutes, addApiErrorHandlers } from './apiRoutes.js';
import { requestLogger, createLogger, flushLogs } from './utils/logger.js';

const log = createLogger('cloud');

// The desktop's own: its backups (a database file) and its shop network
export const DESKTOP_ONLY_ROUTES = Object.freeze(['backups', 'network']);

/** The cloud server's Express app (not listening yet) */
export function createCloudApp() {
  if (!isCloudServer) {
    throw new Error('Not the cloud server: set DB_CLIENT=postgres and PHARMACY_DIRECTORY_URL');
  }
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));
  app.use(requestLogger);

  // Needs no pharmacy
  app.get('/api/v1/health', (req, res) => {
    res.json({ success: true, message: 'Adurofie PMS cloud is running', timestamp: new Date().toISOString() });
  });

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

  const stop = async (signal) => {
    log.info({ signal }, 'Cloud server stopping');
    server.close();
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
