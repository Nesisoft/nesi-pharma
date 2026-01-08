import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/customers
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { search, is_active } = req.query;

    let query = db('customers').where('organization_id', req.organizationId);

    if (is_active !== undefined) {
      query = query.where('is_active', parseInt(is_active));
    }

    if (search) {
      query = query.where(function() {
        this.where('full_name', 'like', `%${search}%`)
          .orWhere('phone', 'like', `%${search}%`)
          .orWhere('email', 'like', `%${search}%`);
      });
    }

    const total = await query.clone().count('* as count').first();
    const customers = await query.orderBy('full_name').limit(limit).offset(offset);

    res.json(paginatedResponse(customers, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/customers/:id
router.get('/:id', async (req, res, next) => {
  try {
    const customer = await db('customers')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!customer) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    res.json(successResponse(customer));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/customers
router.post('/', async (req, res, next) => {
  try {
    const { full_name, phone, email, address, date_of_birth, gender, notes } = req.body;

    if (!full_name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Customer name is required'));
    }

    const customer = {
      id: generateId(),
      organization_id: req.organizationId,
      full_name,
      phone: phone || null,
      email: email?.toLowerCase() || null,
      address: address || null,
      date_of_birth: date_of_birth || null,
      gender: gender || null,
      notes: notes || null,
      loyalty_points: 0,
      total_purchases: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    await db('customers').insert(customer);

    res.status(201).json(successResponse(customer));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/customers/:id
router.put('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { full_name, phone, email, address, date_of_birth, gender, notes, is_active } = req.body;

    const existing = await db('customers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    const updates = { updated_at: now() };
    if (full_name !== undefined) updates.full_name = full_name;
    if (phone !== undefined) updates.phone = phone;
    if (email !== undefined) updates.email = email?.toLowerCase();
    if (address !== undefined) updates.address = address;
    if (date_of_birth !== undefined) updates.date_of_birth = date_of_birth;
    if (gender !== undefined) updates.gender = gender;
    if (notes !== undefined) updates.notes = notes;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;

    await db('customers').where('id', id).update(updates);

    const customer = await db('customers').where('id', id).first();

    res.json(successResponse(customer));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/customers/:id (soft delete)
router.delete('/:id', async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('customers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    await db('customers').where('id', id).update({ is_active: 0, updated_at: now() });

    res.json(successResponse({ message: 'Customer deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
