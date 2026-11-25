/**
 * The signed-in user's notifications (migration 036): the bell, the
 * Notifications page and the hourly alert check (services/alertCheck.js).
 * A user only ever sees and changes their own.
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { loadPermissions } from '../middleware/permissions.js';
import { successResponse, ApiError, handleRouteError, now } from '../utils/helpers.js';
import { intParam } from '../services/reportPeriods.js';
import { checkAlerts, notificationToApi, ALERT_TYPES } from '../services/alertCheck.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('notifications'));
router.use(loadPermissions);

const TYPES = new Set(Object.values(ALERT_TYPES));

const own = (req) => db('notifications').where({ user_id: req.user.id, organization_id: req.organizationId });

// GET /api/v1/notifications?limit=50&unread_only=true&type=stock_out - newest first
router.get('/', async (req, res, next) => {
  try {
    const limit = intParam(req.query.limit, { name: 'limit', min: 1, max: 100, fallback: 50 });
    const query = own(req);
    if (req.query.unread_only === 'true') query.whereNull('read_at');
    const type = req.query.type ? String(req.query.type) : '';
    if (type) {
      if (!TYPES.has(type)) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown notification type');
      query.where('type', type);
    }
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'asc').limit(limit);
    res.json(successResponse(rows.map(notificationToApi)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/notifications/unread-count
router.get('/unread-count', async (req, res, next) => {
  try {
    const { count } = await own(req).whereNull('read_at').count('* as count').first();
    res.json(successResponse({ count: Number(count) || 0 }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/notifications/check - the alert check; body: the levels of
// Settings > Notifications ({ stock, expiry, cashSessions }). Answers the
// notifications it wrote ({ created }), for the app to show.
router.post('/check', async (req, res, next) => {
  try {
    res.json(successResponse(await checkAlerts(db, req, req.body)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/notifications/mark-all-read
router.post('/mark-all-read', async (req, res, next) => {
  try {
    const count = await own(req).whereNull('read_at').update({ read: true, read_at: now() });
    res.json(successResponse({ count }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/notifications/cleanup { days_old } - deletes the user's
// notifications older than days_old days (1-365, default 30)
router.post('/cleanup', async (req, res, next) => {
  try {
    const daysOld = intParam(req.body?.days_old, { name: 'days_old', min: 1, max: 365, fallback: 30 });
    const cutoff = new Date(Date.now() - daysOld * 86400000).toISOString();
    const deleted = await own(req).where('created_at', '<', cutoff).delete();
    res.json(successResponse({ deleted }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/notifications/:id { read } - marks one read (or unread)
router.put('/:id', async (req, res, next) => {
  try {
    const read = req.body?.read !== false;
    const updated = await own(req).where('id', req.params.id).update({ read, read_at: read ? now() : null });
    if (!updated) throw new ApiError(404, 'NOT_FOUND', 'Notification not found');
    const row = await own(req).where('id', req.params.id).first();
    res.json(successResponse(notificationToApi(row)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
