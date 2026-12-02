import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, handleRouteError } from '../utils/helpers.js';
import { nocase, parseListQuery, applySort, parseActiveFilter, whereSearch } from '../utils/listQuery.js';
import { assertWithinLimit } from '../services/planLimits.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

const BRANCH_SORTS = {
  name: { columns: [nocase('name'), 'id'], order: 'asc' },
  created_at: { columns: ['created_at', 'id'], order: 'asc' },
};

// GET /api/v1/branches - the organization's branches, 100 per page by
// default. ?search= (name, address, phone), ?status=active|inactive|all or
// ?is_active=1|0
router.get('/', async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: BRANCH_SORTS, defaultSort: 'name', defaultLimit: 100 });

    const query = db('branches').where('organization_id', req.organizationId);
    const active = parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    whereSearch(query, ['name', 'address', 'phone'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const branches = await applySort(query, BRANCH_SORTS, list).limit(list.limit).offset(list.offset);

    res.json(paginatedResponse(branches, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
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

    // Within the plan's branch limit, checked in the same transaction
    await db.transaction(async (trx) => {
      await assertWithinLimit(trx, req.organizationId, 'branches');
      await trx('branches').insert(branch);
    });

    res.status(201).json(successResponse(branch));
  } catch (error) {
    handleRouteError(error, res, next);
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

    // Switching a branch back on counts against the plan's branch limit
    const reactivates = is_active !== undefined && Boolean(is_active) && Number(existing.is_active) !== 1;
    await db.transaction(async (trx) => {
      if (reactivates) await assertWithinLimit(trx, req.organizationId, 'branches');
      await trx('branches').where('id', id).update(updates);
    });

    const branch = await db('branches').where('id', id).first();

    res.json(successResponse(branch));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
