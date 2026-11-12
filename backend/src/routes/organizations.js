import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { now, successResponse, errorResponse } from '../utils/helpers.js';
// Organizations are returned with the licence key masked for non-admins
import { organizationForViewer } from '../utils/licenceKey.js';

const router = express.Router();

// Apply authentication to all routes
router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/organizations/current - Get current user's organization
router.get('/current', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const organization = await db('organizations')
      .where('id', req.organizationId)
      .first();

    if (!organization) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Organization not found'));
    }

    res.json(successResponse(organizationForViewer(organization, req.user?.role)));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/organizations/current - Update current user's organization
router.put('/current', requirePermission('settings.edit_general'), async (req, res, next) => {
  try {

    const { name, email, phone, address } = req.body;

    const updates = {
      updated_at: now()
    };

    if (name) updates.name = name;
    if (email !== undefined) updates.email = email;
    if (phone !== undefined) updates.phone = phone;
    if (address !== undefined) updates.address = address;

    await db('organizations')
      .where('id', req.organizationId)
      .update(updates);

    const organization = await db('organizations')
      .where('id', req.organizationId)
      .first();

    res.json(successResponse(organizationForViewer(organization, req.user?.role)));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/organizations/:id
router.get('/:id', requirePermission('settings.view'), async (req, res, next) => {
  try {
    const { id } = req.params;

    // Users can only view their own organization
    if (id !== req.organizationId) {
      return res.status(403).json(errorResponse('FORBIDDEN', 'Access denied'));
    }

    const organization = await db('organizations')
      .where('id', id)
      .first();

    if (!organization) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Organization not found'));
    }

    res.json(successResponse(organizationForViewer(organization, req.user?.role)));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/organizations/:id
router.put('/:id', requirePermission('settings.edit_general'), async (req, res, next) => {
  try {
    const { id } = req.params;

    // Users can only update their own organization
    if (id !== req.organizationId) {
      return res.status(403).json(errorResponse('FORBIDDEN', 'Access denied'));
    }

    const { name, email, phone, address } = req.body;

    const updates = {
      updated_at: now()
    };

    if (name) updates.name = name;
    if (email !== undefined) updates.email = email;
    if (phone !== undefined) updates.phone = phone;
    if (address !== undefined) updates.address = address;

    await db('organizations')
      .where('id', id)
      .update(updates);

    const organization = await db('organizations')
      .where('id', id)
      .first();

    res.json(successResponse(organizationForViewer(organization, req.user?.role)));
  } catch (error) {
    next(error);
  }
});

export default router;
