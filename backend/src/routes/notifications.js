import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { loadPermissions } from '../middleware/permissions.js';
import { successResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
router.use(loadPermissions);

// Note: Notifications table doesn't exist yet.
// These are stub endpoints that return empty results to prevent frontend errors.
// A notifications table and full implementation can be added later.

// GET /api/v1/notifications - List notifications
router.get('/', async (req, res, next) => {
  try {
    // Return empty array since notifications table doesn't exist yet
    res.json(successResponse([]));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/unread-count - Get unread count
router.get('/unread-count', async (req, res, next) => {
  try {
    res.json(successResponse({ count: 0 }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications - Create notification (stub)
router.post('/', async (req, res, next) => {
  try {
    // Just acknowledge the request without storing
    res.status(201).json(successResponse({ id: null, message: 'Notification system not yet implemented' }));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/notifications/:id - Update notification (stub)
router.put('/:id', async (req, res, next) => {
  try {
    res.json(successResponse({ success: true }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/mark-all-read - Mark all as read (stub)
router.post('/mark-all-read', async (req, res, next) => {
  try {
    res.json(successResponse({ success: true, count: 0 }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/cleanup - Delete old notifications (stub)
router.post('/cleanup', async (req, res, next) => {
  try {
    res.json(successResponse({ deleted: 0 }));
  } catch (error) {
    next(error);
  }
});

export default router;
