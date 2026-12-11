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
 * A PC that stopped syncing starts again (phase 5 step 3, services/cloudCopy.js):
 *   POST /cloud/take-copy   the cloud's copy in place of this PC's data (it
 *                           was restored from a backup, or joined again):
 *                           { rows, safetyCopy, overview }
 *   POST /cloud/join-again/check  { code }: which branch a new PC code from
 *                           the cloud's Settings > Branches joins it as
 *   POST /cloud/join-again  { code }: the cloud no longer knows this PC: join
 *                           again as that branch's PC, then take the cloud's
 *                           copy: { branch, rows, safetyCopy, overview }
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
import { takeCloudCopy, checkJoinAgain, joinAgain } from '../services/cloudCopy.js';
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

const actorOf = (req) => ({ organizationId: req.organizationId, userId: req.user.id, branchId: req.branchId || null, ipAddress: ipOf(req) });

router.post('/take-copy', async (req, res, next) => {
  try {
    const taken = await takeCloudCopy(db, actorOf(req));
    res.json(successResponse({ ...taken, overview: await cloudOverview(db, req.organizationId) }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/join-again/check', async (req, res, next) => {
  try {
    res.json(successResponse(await checkJoinAgain({ code: req.body?.code })));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

router.post('/join-again', async (req, res, next) => {
  try {
    const { branchId: _branchId, ...actor } = actorOf(req);
    const joined = await joinAgain(db, { ...actor, code: req.body?.code });
    res.json(successResponse({ ...joined, overview: await cloudOverview(db, req.organizationId) }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
