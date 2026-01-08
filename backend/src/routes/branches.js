import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/branches
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { is_active } = req.query;

    let query = db('branches').where('organization_id', req.organizationId);

    if (is_active !== undefined) {
      query = query.where('is_active', parseInt(is_active));
    }

    const total = await query.clone().count('* as count').first();
    const branches = await query.orderBy('name').limit(limit).offset(offset);

    res.json(paginatedResponse(branches, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/branches/:id
router.get('/:id', async (req, res, next) => {
  try {
    const branch = await db('branches')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!branch) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Branch not found'));
    }

    res.json(successResponse(branch));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/branches
router.post('/', requireRole('admin'), async (req, res, next) => {
  try {
    const { name, address, phone, email, is_main } = req.body;

    if (!name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Branch name is required'));
    }

    const branch = {
      id: generateId(),
      organization_id: req.organizationId,
      name,
      address: address || null,
      phone: phone || null,
      email: email || null,
      is_active: 1,
      is_main: is_main ? 1 : 0,
      created_at: now()
    };

    await db('branches').insert(branch);

    res.status(201).json(successResponse(branch));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/branches/:id
router.put('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, address, phone, email, is_active, is_main } = req.body;

    const existing = await db('branches')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Branch not found'));
    }

    const updates = {};
    if (name !== undefined) updates.name = name;
    if (address !== undefined) updates.address = address;
    if (phone !== undefined) updates.phone = phone;
    if (email !== undefined) updates.email = email;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;
    if (is_main !== undefined) updates.is_main = is_main ? 1 : 0;

    await db('branches').where('id', id).update(updates);

    const branch = await db('branches').where('id', id).first();

    res.json(successResponse(branch));
  } catch (error) {
    next(error);
  }
});

export default router;
