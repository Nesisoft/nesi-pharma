import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/inventory
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { branch_id, product_id, low_stock, expiring_soon } = req.query;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .select('i.*', 'p.name as product_name', 'p.generic_name', 'p.reorder_level');

    if (branch_id) {
      query = query.where('i.branch_id', branch_id);
    } else if (req.branchId) {
      query = query.where('i.branch_id', req.branchId);
    }

    if (product_id) query = query.where('i.product_id', product_id);

    if (low_stock === 'true') {
      query = query.whereRaw('i.quantity_in_stock <= p.reorder_level');
    }

    if (expiring_soon === 'true') {
      const thirtyDaysFromNow = new Date();
      thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);
      query = query.where('i.expiry_date', '<=', thirtyDaysFromNow.toISOString().split('T')[0]);
    }

    const total = await query.clone().count('* as count').first();
    const inventory = await query.orderBy('p.name').limit(limit).offset(offset);

    res.json(paginatedResponse(inventory, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/:id
router.get('/:id', async (req, res, next) => {
  try {
    const inventory = await db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.id', req.params.id)
      .where('p.organization_id', req.organizationId)
      .select('i.*', 'p.name as product_name', 'p.generic_name')
      .first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }

    res.json(successResponse(inventory));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/adjust - Stock adjustment
router.post('/adjust', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { branch_id, product_id, batch_number, adjustment_quantity, reason } = req.body;

    if (!product_id || !batch_number || adjustment_quantity === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product, batch number, and adjustment quantity are required'));
    }

    const targetBranch = branch_id || req.branchId;

    // Find existing inventory record
    const inventory = await db('inventory')
      .where('branch_id', targetBranch)
      .where('product_id', product_id)
      .where('batch_number', batch_number)
      .first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }

    const previousQuantity = inventory.quantity_in_stock;
    const newQuantity = previousQuantity + adjustment_quantity;

    if (newQuantity < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Adjustment would result in negative stock'));
    }

    // Update inventory
    await db('inventory')
      .where('id', inventory.id)
      .update({
        quantity_in_stock: newQuantity,
        updated_at: now()
      });

    // Record stock movement
    await db('stock_movements').insert({
      id: generateId(),
      branch_id: targetBranch,
      product_id,
      batch_number,
      movement_type: 'adjustment',
      quantity: Math.abs(adjustment_quantity),
      previous_quantity: previousQuantity,
      new_quantity: newQuantity,
      reference_type: 'adjustment',
      reason: reason || 'Manual stock adjustment',
      created_by: req.user.id,
      created_at: now()
    });

    const updated = await db('inventory').where('id', inventory.id).first();

    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/inventory/product/:productId - Get all batches for a product
router.get('/product/:productId', async (req, res, next) => {
  try {
    const { productId } = req.params;
    const { branch_id, include_zero_stock } = req.query;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.product_id', productId)
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .select('i.*');

    if (branch_id) {
      query = query.where('i.branch_id', branch_id);
    } else if (req.branchId) {
      query = query.where('i.branch_id', req.branchId);
    }

    if (include_zero_stock !== 'true') {
      query = query.where('i.quantity_in_stock', '>', 0);
    }

    const inventory = await query.orderBy('i.expiry_date', 'asc');

    res.json(successResponse(inventory));
  } catch (error) {
    next(error);
  }
});

export default router;
