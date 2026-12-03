/**
 * The shop network (LAN, the multiPc plan feature; roadmap section 8)
 *
 * On the main PC, with settings.manage_network (administrators):
 *   GET    /network                 sharing, this PC's addresses and
 *                                    certificate, the PCs paired, the plan's
 *                                    PC limit and any pairing code waiting
 *   PUT    /network/sharing         { enabled, port? }: share on the shop
 *                                    network or stop (switching on needs the
 *                                    plan's Multi-PC)
 *   POST   /network/pairing-code    a code for one PC, 10 minutes
 *   DELETE /network/pairing-code    void it
 *   PATCH  /network/devices/:id     { name }
 *   DELETE /network/devices/:id     remove a PC: it stops at once
 *
 * From the shop network only, without signing in (the code is the proof;
 * services/networkPairing.js says how):
 *   POST /network/pair/start   { tillNonce }
 *   POST /network/pair/finish  { serverNonce, tillProof, name }
 *
 * From a paired PC, with its device token (middleware/network.js), without
 * signing in:
 *   GET  /network/device       { device, pharmacy, version }: still paired,
 *                               in the plan and on the same version
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { planIncludes } from '../middleware/features.js';
import { mainPcOnly, remoteAddress, appVersion } from '../middleware/network.js';
import { FEATURE_MODULES } from '../constants/features.js';
import { successResponse, errorResponse, handleRouteError, ApiError, createAuditLog } from '../utils/helpers.js';
import { getNetworkIdentity, formatFingerprint } from '../services/networkCertificate.js';
import {
  readSharingSettings,
  writeSharingSettings,
  startNetworkListener,
  stopNetworkListener,
  networkListenerState,
  networkAddresses,
  isUsablePort,
} from '../services/networkSharing.js';
import {
  createPairingCode,
  cancelPairingCode,
  pairingCodeStatus,
  startPairing,
  finishPairing,
  listDevices,
  revokeDevice,
  renameDevice,
  pcUsage,
  CODE_MINUTES,
} from '../services/networkPairing.js';

const router = express.Router();

// --- Pairing: from another PC on the shop network ---

function fromNetworkOnly(req, res, next) {
  if (req.fromNetwork) return next();
  return res.status(404).json(errorResponse('NOT_FOUND', `Route ${req.method} ${req.originalUrl} not found`));
}

router.post('/pair/start', fromNetworkOnly, (req, res, next) => {
  try {
    const answer = startPairing({ tillNonce: req.body?.tillNonce, fingerprint: getNetworkIdentity().fingerprint });
    res.json(successResponse({ ...answer, version: appVersion() }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/pair/finish', fromNetworkOnly, async (req, res, next) => {
  try {
    const { serverNonce, tillProof, name } = req.body || {};
    const paired = await finishPairing(db, {
      serverNonce,
      tillProof,
      name,
      fingerprint: getNetworkIdentity().fingerprint,
      address: remoteAddress(req),
      appVersion: String(req.headers['x-app-version'] || '').trim() || null,
    });
    res.status(201).json(successResponse({ ...paired, version: appVersion() }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// A paired PC checking it still works with the main PC, without signing in:
// middleware/network.js has already checked its device token, the plan and
// the version (or refused with DEVICE_NOT_PAIRED, NETWORK_NOT_IN_PLAN or
// APP_VERSION_DIFFERS, which the PC shows)
router.get('/device', fromNetworkOnly, async (req, res, next) => {
  try {
    const device = req.networkDevice;
    const organization = await db('organizations').where({ id: device.organization_id }).first('name');
    res.json(
      successResponse({
        device: { id: device.id, name: device.name },
        pharmacy: organization?.name || null,
        version: appVersion(),
      })
    );
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// --- Managing the shop network: on the main PC ---

router.use(mainPcOnly);
router.use(authenticate);
router.use(tenantIsolation);
router.use(requirePermission('settings.manage_network'));

const ipOf = (req) => req.ip || req.socket?.remoteAddress || null;

async function overview(organizationId) {
  const identity = getNetworkIdentity();
  const settings = readSharingSettings();
  const [inPlan, pcs, devices] = await Promise.all([
    planIncludes(db, organizationId, [FEATURE_MODULES.MULTI_PC]),
    pcUsage(db, organizationId),
    listDevices(db, organizationId, { fingerprint: identity.fingerprint }),
  ]);
  return {
    inPlan,
    sharing: { ...settings, ...networkListenerState(), port: networkListenerState().port ?? settings.port },
    addresses: networkAddresses(),
    certificate: { fingerprint: formatFingerprint(identity.fingerprint) },
    pcs,
    devices,
    pairing: pairingCodeStatus(),
    version: appVersion(),
  };
}

router.get('/', async (req, res, next) => {
  try {
    res.json(successResponse(await overview(req.organizationId)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.put('/sharing', async (req, res, next) => {
  try {
    const { enabled, port } = req.body || {};
    if (typeof enabled !== 'boolean') throw new ApiError(400, 'VALIDATION_ERROR', 'enabled must be true or false');
    const current = readSharingSettings();
    const nextPort = port === undefined || port === null ? current.port : Number(port);
    if (!isUsablePort(nextPort)) throw new ApiError(400, 'VALIDATION_ERROR', 'The port must be a whole number from 1024 to 65535');
    if (enabled && !(await planIncludes(db, req.organizationId, [FEATURE_MODULES.MULTI_PC]))) {
      throw new ApiError(
        403,
        'FEATURE_NOT_IN_PLAN',
        'Multi-PC (LAN) isn\'t included in your plan. Move to a plan that includes it in Settings > License.'
      );
    }
    writeSharingSettings({ enabled, port: nextPort });
    if (enabled) {
      await startNetworkListener({ port: nextPort });
    } else {
      cancelPairingCode();
      await stopNetworkListener();
    }
    if (enabled !== current.enabled || nextPort !== current.port) {
      await createAuditLog(db, {
        organizationId: req.organizationId,
        userId: req.user.id,
        entityType: 'network_sharing',
        action: 'update',
        description: enabled ? `Started sharing with the other PCs on the shop network (port ${nextPort})` : 'Stopped sharing with the other PCs on the shop network',
        oldValues: current,
        newValues: { enabled, port: nextPort },
        ipAddress: ipOf(req),
      });
    }
    res.json(successResponse(await overview(req.organizationId)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/pairing-code', async (req, res, next) => {
  try {
    if (!networkListenerState().running) {
      throw new ApiError(409, 'SHARING_OFF', 'Turn on sharing with the other PCs first.');
    }
    const code = await createPairingCode(db, { organizationId: req.organizationId, userId: req.user.id });
    res.status(201).json(
      successResponse({
        ...code,
        minutes: CODE_MINUTES,
        port: networkListenerState().port,
        addresses: networkAddresses(),
        certificate: { fingerprint: formatFingerprint(getNetworkIdentity().fingerprint) },
      })
    );
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.delete('/pairing-code', (req, res) => {
  cancelPairingCode();
  res.json(successResponse(pairingCodeStatus()));
});

router.patch('/devices/:id', async (req, res, next) => {
  try {
    await renameDevice(db, {
      organizationId: req.organizationId,
      id: req.params.id,
      name: req.body?.name,
      userId: req.user.id,
      ipAddress: ipOf(req),
    });
    res.json(successResponse(await overview(req.organizationId)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.delete('/devices/:id', async (req, res, next) => {
  try {
    await revokeDevice(db, { organizationId: req.organizationId, id: req.params.id, userId: req.user.id, ipAddress: ipOf(req) });
    res.json(successResponse(await overview(req.organizationId)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
