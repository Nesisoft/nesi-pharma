import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { now, successResponse, errorResponse } from '../utils/helpers.js';

const router = express.Router();

// Apply authentication to all routes
router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/organizations/current - Get current user's organization
router.get('/current', async (req, res, next) => {
  try {
    const organization = await db('organizations')
      .where('id', req.organizationId)
      .first();

    if (!organization) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Organization not found'));
    }

    res.json(successResponse(organization));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/organizations/current - Update current user's organization
router.put('/current', async (req, res, next) => {
  try {
    // Only admin can update organization
    if (req.user.role !== 'admin') {
      return res.status(403).json(errorResponse('FORBIDDEN', 'Only admin can update organization'));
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
      .where('id', req.organizationId)
      .update(updates);

    const organization = await db('organizations')
      .where('id', req.organizationId)
      .first();

    res.json(successResponse(organization));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/organizations/:id
router.get('/:id', async (req, res, next) => {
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

    res.json(successResponse(organization));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/organizations/:id
router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;

    // Users can only update their own organization
    if (id !== req.organizationId) {
      return res.status(403).json(errorResponse('FORBIDDEN', 'Access denied'));
    }

    // Only admin can update organization
    if (req.user.role !== 'admin') {
      return res.status(403).json(errorResponse('FORBIDDEN', 'Only admin can update organization'));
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

    res.json(successResponse(organization));
  } catch (error) {
    next(error);
  }
});

export default router;
