/**
 * Settings > Cloud on the main PC (roadmap section 8, phase 3 steps 2 and 3):
 * joining the cloud with an invite code from Adurofie (services/cloudLink.js
 * says how). On the main PC only (not from the shop network, not on the
 * cloud), with settings.manage_cloud (administrators).
 *
 *   GET  /cloud             cloudOverview: whether the cloud is open, the
 *                           plan's Cloud Sync, branches without a code, and
 *                           whether this PC joined
 *   GET  /cloud/connection  is the cloud reachable with this PC's token?
 *   POST /cloud/invite      { invite }: what it joins (asks the cloud)
 *   POST /cloud/join        { invite }: send the data and join (a join that
 *                           got no answer: without invite, to try again)
 *   POST /cloud/stop        give up a join that got no answer
 *   POST /cloud/sync        send the waiting changes and fetch the cloud's now
 *                           (services/cloudSync.js does both every 15 s
 *                           anyway): { result, overview }
 *
 * And for every signed-in user, from any PC of the shop network:
 *   GET  /cloud/lock        whether products, packs, categories, branches,
 *                           recalls and the pharmacy's settings can be
 *                           changed from here (services/cloudFirst.js):
 *                           { throughCloud, locked, code, message }
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { mainPcOnly } from '../middleware/network.js';
import { successResponse, handleRouteError } from '../utils/helpers.js';
import { cloudOverview, cloudConnection, checkInviteCode, joinCloud, stopJoining } from '../services/cloudLink.js';
import { syncWithCloud } from '../services/cloudSync.js';
import { cloudFirstState } from '../services/cloudFirst.js';

const router = express.Router();

// Before the main PC's routes: the screens of every user and PC show it
router.get('/lock', authenticate, (req, res) => {
  res.json(successResponse(cloudFirstState()));
});

router.use(mainPcOnly);
router.use(authenticate);
router.use(tenantIsolation);
router.use(requirePermission('settings.manage_cloud'));

const ipOf = (req) => req.ip || req.socket?.remoteAddress || null;

router.get('/', async (req, res, next) => {
  try {
    res.json(successResponse(await cloudOverview(db, req.organizationId)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.get('/connection', async (req, res, next) => {
  try {
    res.json(successResponse(await cloudConnection()));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/invite', async (req, res, next) => {
  try {
    res.json(successResponse(await checkInviteCode(db, req.organizationId, req.body?.invite)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/join', async (req, res, next) => {
  try {
    const overview = await joinCloud(db, {
      organizationId: req.organizationId,
      invite: req.body?.invite || null,
      userId: req.user.id,
      ipAddress: ipOf(req),
    });
    res.json(successResponse(overview));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/stop', async (req, res, next) => {
  try {
    res.json(successResponse(await stopJoining(db, { organizationId: req.organizationId, userId: req.user.id, ipAddress: ipOf(req) })));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/sync', async (req, res, next) => {
  try {
    const result = await syncWithCloud({ force: true });
    res.json(successResponse({ result, overview: await cloudOverview(db, req.organizationId) }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
