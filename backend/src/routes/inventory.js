import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, createAuditLog } from '../utils/helpers.js';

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

// GET /api/v1/inventory/low-stock - Get low stock items
router.get('/low-stock', async (req, res, next) => {
  try {
    const { branch_id, threshold } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereRaw('i.quantity_in_stock <= p.reorder_level');

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    // If custom threshold is provided, use it instead
    if (threshold) {
      query = db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1)
        .where('i.quantity_in_stock', '<=', parseInt(threshold));

      if (branchFilter) {
        query = query.where('i.branch_id', branchFilter);
      }
    }

    // Aggregate stock by product
    const rawItems = await query
      .select(
        'p.id as product_id',
        'p.name as product_name',
        'p.generic_name',
        'p.reorder_level',
        db.raw('SUM(i.quantity_in_stock) as total_stock')
      )
      .groupBy('p.id', 'p.name', 'p.generic_name', 'p.reorder_level')
      .orderBy('total_stock', 'asc');

    const items = rawItems.map(item => ({
      product_id: item.product_id,
      product_name: item.product_name,
      generic_name: item.generic_name,
      total_stock: parseInt(item.total_stock) || 0,
      reorder_level: item.reorder_level || 0,
      shortage: Math.max(0, (item.reorder_level || 0) - (parseInt(item.total_stock) || 0))
    }));

    res.json(successResponse(items));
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
router.post('/adjust', requirePermission('inventory.adjust_stock'), async (req, res, next) => {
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

    // Get product name for audit log
    const product = await db('products').where('id', product_id).first();

    // Audit log for stock adjustment
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: targetBranch,
      entityType: 'inventory',
      entityId: inventory.id,
      action: 'adjustment',
      description: `Stock adjustment for ${product?.name || 'product'} (${batch_number}): ${adjustment_quantity > 0 ? '+' : ''}${adjustment_quantity}`,
      oldValues: { quantity: previousQuantity },
      newValues: { quantity: newQuantity, reason },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    const updated = await db('inventory').where('id', inventory.id).first();

    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory - Create new inventory record (Add Stock)
router.post('/', requirePermission('inventory.add_stock'), async (req, res, next) => {
  try {
    const {
      branch_id,
      product_id,
      batch_number,
      expiry_date,
      quantity,
      cost_price,
      selling_price,
      supplier_id,
      date_received,
      invoice_number
    } = req.body;

    if (!product_id || !batch_number || !quantity) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product, batch number, and quantity are required'));
    }

    const targetBranch = branch_id || req.branchId;

    // Verify product belongs to organization
    const product = await db('products')
      .where('id', product_id)
      .where('organization_id', req.organizationId)
      .first();

    if (!product) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Product not found'));
    }

    // Check if batch already exists
    const existing = await db('inventory')
      .where('branch_id', targetBranch)
      .where('product_id', product_id)
      .where('batch_number', batch_number)
      .first();

    if (existing) {
      // Update existing batch
      const newQuantity = existing.quantity_in_stock + parseInt(quantity);
      await db('inventory')
        .where('id', existing.id)
        .update({
          quantity_in_stock: newQuantity,
          cost_price: cost_price || existing.cost_price,
          selling_price: selling_price || existing.selling_price,
          updated_at: now()
        });

      // Log stock movement
      await db('stock_movements').insert({
        id: generateId(),
        branch_id: targetBranch,
        product_id,
        batch_number,
        movement_type: 'in',
        quantity: parseInt(quantity),
        previous_quantity: existing.quantity_in_stock,
        new_quantity: newQuantity,
        reference_type: 'purchase',
        reason: 'Stock received',
        created_by: req.user.id,
        created_at: now()
      });

      const updated = await db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', existing.id)
        .select('i.*', 'p.name as product_name', 'p.generic_name', 'p.reorder_level')
        .first();

      return res.json(successResponse(updated, 'Stock updated for existing batch'));
    }

    // Create new inventory record
    const inventory = {
      id: generateId(),
      branch_id: targetBranch,
      product_id,
      batch_number,
      expiry_date: expiry_date || null,
      quantity_in_stock: parseInt(quantity),
      cost_price: parseFloat(cost_price) || 0,
      selling_price: parseFloat(selling_price) || 0,
      supplier_id: supplier_id || null,
      date_received: date_received || now().split('T')[0],
      invoice_number: invoice_number || null,
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    await db('inventory').insert(inventory);

    // Log stock movement
    await db('stock_movements').insert({
      id: generateId(),
      branch_id: targetBranch,
      product_id,
      batch_number,
      movement_type: 'in',
      quantity: parseInt(quantity),
      previous_quantity: 0,
      new_quantity: parseInt(quantity),
      reference_type: 'purchase',
      reason: 'Stock received',
      created_by: req.user.id,
      created_at: now()
    });

    // Return with product details
    const result = await db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.id', inventory.id)
      .select('i.*', 'p.name as product_name', 'p.generic_name', 'p.reorder_level')
      .first();

    // Audit log for stock received
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: targetBranch,
      entityType: 'inventory',
      entityId: inventory.id,
      action: 'receive',
      description: `Received stock for ${product.name} (${batch_number}): ${quantity} units`,
      newValues: { batch_number, quantity, cost_price, selling_price },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(result));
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

// PATCH /api/v1/inventory/:id - Update inventory record (e.g., apply discount)
router.patch('/:id', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { selling_price, notes } = req.body;

    // Find inventory and verify ownership
    const inventory = await db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.id', id)
      .where('p.organization_id', req.organizationId)
      .select('i.*', 'p.name as product_name')
      .first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }

    const oldPrice = inventory.selling_price;
    const updates = { updated_at: now() };

    if (selling_price !== undefined) {
      updates.selling_price = parseFloat(selling_price);
    }

    await db('inventory').where('id', id).update(updates);

    // Audit log for price change
    if (selling_price !== undefined && selling_price !== oldPrice) {
      await createAuditLog(db, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: inventory.branch_id,
        entityType: 'inventory',
        entityId: id,
        action: 'price_update',
        description: notes || `Price updated for ${inventory.product_name} (${inventory.batch_number})`,
        oldValues: { selling_price: oldPrice },
        newValues: { selling_price: parseFloat(selling_price) },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });
    }

    const updated = await db('inventory').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/:id/dispose - Dispose of expired/damaged inventory
router.post('/:id/dispose', requirePermission('inventory.adjust_stock'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    // Find inventory and verify ownership
    const inventory = await db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.id', id)
      .where('p.organization_id', req.organizationId)
      .select('i.*', 'p.name as product_name')
      .first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }

    const previousQuantity = inventory.quantity_in_stock;

    // Set quantity to zero
    await db('inventory').where('id', id).update({
      quantity_in_stock: 0,
      updated_at: now()
    });

    // Record stock movement
    await db('stock_movements').insert({
      id: generateId(),
      branch_id: inventory.branch_id,
      product_id: inventory.product_id,
      batch_number: inventory.batch_number,
      movement_type: 'out',
      quantity: previousQuantity,
      previous_quantity: previousQuantity,
      new_quantity: 0,
      reference_type: 'disposal',
      reason: reason || 'Disposed - expired/damaged',
      created_by: req.user.id,
      created_at: now()
    });

    // Audit log for disposal
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: inventory.branch_id,
      entityType: 'inventory',
      entityId: id,
      action: 'disposal',
      description: `Disposed ${previousQuantity} units of ${inventory.product_name} (${inventory.batch_number})`,
      oldValues: { quantity: previousQuantity },
      newValues: { quantity: 0, reason },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({
      success: true,
      disposedQuantity: previousQuantity,
      message: `${previousQuantity} units disposed successfully`
    }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/inventory/:id/return - Mark inventory for return to supplier
router.post('/:id/return', requirePermission('inventory.adjust_stock'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason, quantity } = req.body;

    // Find inventory and verify ownership
    const inventory = await db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('i.id', id)
      .where('p.organization_id', req.organizationId)
      .select('i.*', 'p.name as product_name')
      .first();

    if (!inventory) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Inventory record not found'));
    }

    const returnQuantity = quantity || inventory.quantity_in_stock;

    if (returnQuantity > inventory.quantity_in_stock) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Return quantity exceeds available stock'));
    }

    const previousQuantity = inventory.quantity_in_stock;
    const newQuantity = previousQuantity - returnQuantity;

    // Update inventory
    await db('inventory').where('id', id).update({
      quantity_in_stock: newQuantity,
      updated_at: now()
    });

    // Record stock movement
    await db('stock_movements').insert({
      id: generateId(),
      branch_id: inventory.branch_id,
      product_id: inventory.product_id,
      batch_number: inventory.batch_number,
      movement_type: 'out',
      quantity: returnQuantity,
      previous_quantity: previousQuantity,
      new_quantity: newQuantity,
      reference_type: 'return',
      reason: reason || 'Return to supplier',
      created_by: req.user.id,
      created_at: now()
    });

    // Audit log for return
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: inventory.branch_id,
      entityType: 'inventory',
      entityId: id,
      action: 'return',
      description: `Marked ${returnQuantity} units of ${inventory.product_name} (${inventory.batch_number}) for return to supplier`,
      oldValues: { quantity: previousQuantity },
      newValues: { quantity: newQuantity, reason },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse({
      success: true,
      returnedQuantity: returnQuantity,
      remainingStock: newQuantity,
      message: `${returnQuantity} units marked for return to supplier`
    }));
  } catch (error) {
    next(error);
  }
});

export default router;
