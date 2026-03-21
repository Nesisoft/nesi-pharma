import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, createAuditLog } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/products
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { category_id, is_active, search, barcode } = req.query;

    let query = db('products').where('organization_id', req.organizationId);

    if (category_id) query = query.where('category_id', category_id);
    if (is_active !== undefined) query = query.where('is_active', parseInt(is_active));
    if (barcode) query = query.where('barcode', barcode);
    if (search) {
      query = query.where(function() {
        this.where('name', 'like', `%${search}%`)
          .orWhere('generic_name', 'like', `%${search}%`)
          .orWhere('barcode', 'like', `%${search}%`);
      });
    }

    const total = await query.clone().count('* as count').first();
    const products = await query.orderBy('name').limit(limit).offset(offset);

    res.json(paginatedResponse(products, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/products/:id
router.get('/:id', async (req, res, next) => {
  try {
    const product = await db('products')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!product) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    // Get barcodes
    const barcodes = await db('product_barcodes')
      .where('product_id', product.id);

    res.json(successResponse({ ...product, barcodes }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/products
router.post('/', requirePermission('products.create'), async (req, res, next) => {
  try {
    const {
      name, generic_name, brand, barcode, description, dosage_form,
      strength, unit_of_measure, reorder_level, requires_prescription, category_id
    } = req.body;

    if (!name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product name is required'));
    }

    const product = {
      id: generateId(),
      organization_id: req.organizationId,
      category_id: category_id || null,
      name,
      generic_name: generic_name || null,
      brand: brand || null,
      barcode: barcode || null,
      description: description || null,
      dosage_form: dosage_form || null,
      strength: strength || null,
      unit_of_measure: unit_of_measure || null,
      reorder_level: reorder_level || 10,
      requires_prescription: requires_prescription || false,
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    await db('products').insert(product);

    // Add primary barcode if provided
    if (barcode) {
      await db('product_barcodes').insert({
        id: generateId(),
        product_id: product.id,
        barcode,
        is_primary: 1,
        created_at: now()
      });
    }

    // Audit log for product creation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'product',
      entityId: product.id,
      action: 'create',
      description: `Created product ${product.name}`,
      newValues: { name: product.name, generic_name: product.generic_name, barcode: product.barcode },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(product));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/products/:id
router.put('/:id', requirePermission('products.edit'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      name, generic_name, brand, barcode, description, dosage_form,
      strength, unit_of_measure, reorder_level, requires_prescription, category_id, is_active
    } = req.body;

    const existing = await db('products')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    const updates = { updated_at: now() };
    if (name !== undefined) updates.name = name;
    if (generic_name !== undefined) updates.generic_name = generic_name;
    if (brand !== undefined) updates.brand = brand;
    if (barcode !== undefined) updates.barcode = barcode;
    if (description !== undefined) updates.description = description;
    if (dosage_form !== undefined) updates.dosage_form = dosage_form;
    if (strength !== undefined) updates.strength = strength;
    if (unit_of_measure !== undefined) updates.unit_of_measure = unit_of_measure;
    if (reorder_level !== undefined) updates.reorder_level = reorder_level;
    if (requires_prescription !== undefined) updates.requires_prescription = requires_prescription;
    if (category_id !== undefined) updates.category_id = category_id;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;

    await db('products').where('id', id).update(updates);

    const product = await db('products').where('id', id).first();

    // Audit log for product update
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'product',
      entityId: id,
      action: 'update',
      description: `Updated product ${existing.name}`,
      oldValues: { name: existing.name, reorder_level: existing.reorder_level, is_active: existing.is_active },
      newValues: updates,
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse(product));
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/products/:id (soft delete)
router.delete('/:id', requirePermission('products.delete'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('products')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    await db('products').where('id', id).update({
      is_active: 0,
      deleted_at: now(),
      updated_at: now()
    });

    // Audit log for product deletion
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'product',
      entityId: id,
      action: 'delete',
      description: `Deleted product ${existing.name}`,
      oldValues: { name: existing.name, is_active: 1 },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({ message: 'Product deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
