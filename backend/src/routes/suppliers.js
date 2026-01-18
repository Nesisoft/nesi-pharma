import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, createAuditLog } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/suppliers
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { search, is_active } = req.query;

    let query = db('suppliers').where('organization_id', req.organizationId);

    if (is_active !== undefined) {
      query = query.where('is_active', parseInt(is_active));
    }

    if (search) {
      query = query.where(function() {
        this.where('name', 'like', `%${search}%`)
          .orWhere('contact_person', 'like', `%${search}%`)
          .orWhere('phone', 'like', `%${search}%`);
      });
    }

    const total = await query.clone().count('* as count').first();
    const suppliers = await query.orderBy('name').limit(limit).offset(offset);

    res.json(paginatedResponse(suppliers, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id
router.get('/:id', async (req, res, next) => {
  try {
    const supplier = await db('suppliers')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    // Get account balance
    const account = await db('supplier_accounts')
      .where('supplier_id', supplier.id)
      .first();

    res.json(successResponse({ ...supplier, account }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/suppliers
router.post('/', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { name, contact_person, phone, email, address, notes, payment_terms } = req.body;

    if (!name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier name is required'));
    }

    const supplier = {
      id: generateId(),
      organization_id: req.organizationId,
      name,
      contact_person: contact_person || null,
      phone: phone || null,
      email: email?.toLowerCase() || null,
      address: address || null,
      notes: notes || null,
      payment_terms: payment_terms || null,
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    await db('suppliers').insert(supplier);

    // Create supplier account
    await db('supplier_accounts').insert({
      id: generateId(),
      organization_id: req.organizationId,
      supplier_id: supplier.id,
      total_invoiced: 0,
      total_paid: 0,
      balance_due: 0,
      created_at: now(),
      updated_at: now()
    });

    // Audit log for supplier creation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'supplier',
      entityId: supplier.id,
      action: 'create',
      description: `Created supplier ${supplier.name}`,
      newValues: { name: supplier.name, contact_person: supplier.contact_person, phone: supplier.phone },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(supplier));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/suppliers/:id
router.put('/:id', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, contact_person, phone, email, address, notes, payment_terms, is_active } = req.body;

    const existing = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    const updates = { updated_at: now() };
    if (name !== undefined) updates.name = name;
    if (contact_person !== undefined) updates.contact_person = contact_person;
    if (phone !== undefined) updates.phone = phone;
    if (email !== undefined) updates.email = email?.toLowerCase();
    if (address !== undefined) updates.address = address;
    if (notes !== undefined) updates.notes = notes;
    if (payment_terms !== undefined) updates.payment_terms = payment_terms;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;

    await db('suppliers').where('id', id).update(updates);

    const supplier = await db('suppliers').where('id', id).first();

    res.json(successResponse(supplier));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/suppliers/:id (soft delete)
router.delete('/:id', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    await db('suppliers').where('id', id).update({ is_active: 0, updated_at: now() });

    res.json(successResponse({ message: 'Supplier deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
