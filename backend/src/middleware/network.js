/**
 * Requests from the shop network (LAN, the multiPc plan feature):
 * services/networkSharing.js marks them req.fromNetwork. Requests from the
 * main PC's own window never are, and pass straight through.
 *
 * - The health check (version only) and pairing (services/networkPairing.js)
 *   are open to any PC on the network.
 * - Everything else needs a paired PC's device token (X-Device-Token), paired
 *   with this main PC's current certificate, while the pharmacy's plan
 *   includes Multi-PC (LAN), from a PC on the same version (major.minor) as
 *   the main PC (X-App-Version). Users then sign in as on the main PC.
 * - mainPcOnly: what only makes sense on the main PC itself (its backups and
 *   their folders, the licence bound to it, sharing and pairing), so refused
 *   on the cloud server too (roadmap section 8).
 */
import db, { isCloudServer } from '../config/database.js';
import { getNetworkIdentity } from '../services/networkCertificate.js';
import { deviceForToken, noteDeviceSeen } from '../services/networkPairing.js';
import { planIncludes } from './features.js';
import { FEATURE_MODULES } from '../constants/features.js';
import { errorResponse } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('network');

export const OPEN_ON_NETWORK = new Set(['/api/v1/network/pair/start', '/api/v1/network/pair/finish']);

/** The app's version (the desktop app passes APP_VERSION), or null */
export const appVersion = () => (process.env.APP_VERSION || '').trim() || null;

/** Do two app versions agree on major.minor? Either unknown: yes */
export function sameAppRelease(a, b) {
  const release = (version) => String(version).trim().split('.').slice(0, 2).join('.');
  if (!a || !b) return true;
  return release(a) === release(b);
}

/** The address a request came from, without IPv6's ::ffff: for IPv4 */
export function remoteAddress(req) {
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null;
}

/**
 * Lets through only what the shop network may reach (see above). conn: the
 * database (tests pass theirs).
 */
export function networkGate(conn = db) {
  return async function gate(req, res, next) {
    if (!req.fromNetwork || req.method === 'OPTIONS') return next();
    if (req.method === 'GET' && req.path === '/api/v1/health') {
      return res.json({ success: true, app: 'adurofie-pms', version: appVersion() });
    }
    if (OPEN_ON_NETWORK.has(req.path)) return next();
    try {
      const device = await deviceForToken(conn, req.headers['x-device-token']);
      if (!device || device.certificate_fingerprint !== getNetworkIdentity().fingerprint) {
        return res
          .status(401)
          .json(
            errorResponse(
              'DEVICE_NOT_PAIRED',
              'This PC isn\'t paired with the main PC (any more). Pair it again with a code from the main PC\'s Settings.'
            )
          );
      }
      if (!(await planIncludes(conn, device.organization_id, [FEATURE_MODULES.MULTI_PC]))) {
        return res
          .status(403)
          .json(
            errorResponse(
              'NETWORK_NOT_IN_PLAN',
              'The pharmacy\'s plan doesn\'t include Multi-PC (LAN), so only the main PC can be used. An administrator can change the plan in Settings > License on the main PC.'
            )
          );
      }
      const sent = String(req.headers['x-app-version'] || '').trim() || null;
      if (!sameAppRelease(sent, appVersion())) {
        return res
          .status(409)
          .json(
            errorResponse(
              'APP_VERSION_DIFFERS',
              `This PC has Adurofie PMS ${sent} and the main PC has ${appVersion()}. Update the older one so both have the same version.`
            )
          );
      }
      req.networkDevice = device;
      noteDeviceSeen(conn, device, { address: remoteAddress(req), appVersion: sent }).catch((error) =>
        log.warn({ err: error }, 'Could not note when a PC was last seen')
      );
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Refuses requests from the shop network, and every request on the cloud
 * server: only the main PC may do this
 */
export function mainPcOnly(req, res, next) {
  if (isCloudServer) {
    return res
      .status(403)
      .json(errorResponse('MAIN_PC_ONLY', "This is done on the pharmacy's main PC (the desktop app), not on the cloud."));
  }
  if (!req.fromNetwork) return next();
  return res.status(403).json(errorResponse('MAIN_PC_ONLY', 'This can only be done on the main PC.'));
}
