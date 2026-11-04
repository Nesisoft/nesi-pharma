import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, createAuditLog, roundMoney, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';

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
    const { branch_id, product_id, batch_number, reason } = req.body;
    const adjustment = parseNumber(req.body.adjustment_quantity);

    if (!product_id || !batch_number || req.body.adjustment_quantity === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product, batch number, and adjustment quantity are required'));
    }
    if (adjustment === null || adjustment === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Adjustment quantity must be a number other than zero'));
    }

    const targetBranch = branch_id || req.branchId;

    const updated = await db.transaction(async trx => {
      // Find existing inventory record
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.branch_id', targetBranch)
        .where('i.product_id', product_id)
        .where('i.batch_number', batch_number)
        .where('p.organization_id', req.organizationId)
        .select('i.*', 'p.name as product_name')
        .first();

      if (!inventory) {
        throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      }

      // Guarded update: refuses to take stock below zero
      const changed = await trx('inventory')
        .where('id', inventory.id)
        .where('quantity_in_stock', '>=', -adjustment)
        .update({
          quantity_in_stock: trx.raw('quantity_in_stock + ?', [adjustment]),
          updated_at: now()
        });

      if (changed === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Adjustment would result in negative stock');
      }

      const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', inventory.id).first('quantity_in_stock');
      const previousQuantity = parseFloat(newQuantity) - adjustment;

      // Record stock movement
      await trx('stock_movements').insert({
        id: generateId(),
        branch_id: targetBranch,
        product_id,
        batch_number,
        movement_type: 'adjustment',
        quantity: Math.abs(adjustment),
        previous_quantity: previousQuantity,
        new_quantity: newQuantity,
        reference_type: 'adjustment',
        reason: reason || 'Manual stock adjustment',
        created_by: req.user.id,
        created_at: now()
      });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: targetBranch,
        entityType: 'inventory',
        entityId: inventory.id,
        action: 'adjustment',
        description: `Stock adjustment for ${inventory.product_name} (${batch_number}): ${adjustment > 0 ? '+' : ''}${adjustment}`,
        oldValues: { quantity: previousQuantity },
        newValues: { quantity: newQuantity, reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return trx('inventory').where('id', inventory.id).first();
    });

    res.json(successResponse(updated));
  } catch (error) {
    handleRouteError(error, res, next);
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
      cost_price,
      selling_price,
      supplier_id,
      date_received,
      invoice_number
    } = req.body;
    const quantity = parseNumber(req.body.quantity);

    if (!product_id || !batch_number || !req.body.quantity) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Product, batch number, and quantity are required'));
    }
    if (quantity === null || quantity <= 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Quantity must be a number above zero'));
    }

    const targetBranch = branch_id || req.branchId;

    const { status, inventory } = await db.transaction(async trx => {
      // Verify product belongs to organization
      const product = await trx('products')
        .where('id', product_id)
        .where('organization_id', req.organizationId)
        .first();

      if (!product) {
        throw new ApiError(404, 'NOT_FOUND', 'Product not found');
      }

      // Check if batch already exists
      const existing = await trx('inventory')
        .where('branch_id', targetBranch)
        .where('product_id', product_id)
        .where('batch_number', batch_number)
        .first();

      let inventoryId;
      if (existing) {
        inventoryId = existing.id;
        await trx('inventory')
          .where('id', inventoryId)
          .update({
            quantity_in_stock: trx.raw('quantity_in_stock + ?', [quantity]),
            cost_price: cost_price || existing.cost_price,
            selling_price: selling_price || existing.selling_price,
            updated_at: now()
          });
      } else {
        inventoryId = generateId();
        await trx('inventory').insert({
          id: inventoryId,
          branch_id: targetBranch,
          product_id,
          batch_number,
          expiry_date: expiry_date || null,
          quantity_in_stock: quantity,
          cost_price: roundMoney(parseFloat(cost_price) || 0),
          selling_price: roundMoney(parseFloat(selling_price) || 0),
          supplier_id: supplier_id || null,
          date_received: date_received || now().split('T')[0],
          invoice_number: invoice_number || null,
          is_active: 1,
          created_at: now(),
          updated_at: now()
        });
      }
      const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', inventoryId).first('quantity_in_stock');

      // Log stock movement
      await trx('stock_movements').insert({
        id: generateId(),
        branch_id: targetBranch,
        product_id,
        batch_number,
        movement_type: 'in',
        quantity,
        previous_quantity: parseFloat(newQuantity) - quantity,
        new_quantity: newQuantity,
        reference_type: 'purchase',
        reason: 'Stock received',
        created_by: req.user.id,
        created_at: now()
      });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: targetBranch,
        entityType: 'inventory',
        entityId: inventoryId,
        action: 'receive',
        description: `Received stock for ${product.name} (${batch_number}): ${quantity} units`,
        newValues: { batch_number, quantity, cost_price, selling_price },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      // Return with product details
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', inventoryId)
        .select('i.*', 'p.name as product_name', 'p.generic_name', 'p.reorder_level')
        .first();

      return { status: existing ? 200 : 201, inventory };
    });

    res.status(status).json(successResponse(inventory));
  } catch (error) {
    handleRouteError(error, res, next);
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

    const previousQuantity = await db.transaction(async trx => {
      // Find inventory and verify ownership
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', id)
        .where('p.organization_id', req.organizationId)
        .select('i.*', 'p.name as product_name')
        .first();

      if (!inventory) {
        throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      }

      const previousQuantity = inventory.quantity_in_stock;

      // Set quantity to zero
      await trx('inventory').where('id', id).update({
        quantity_in_stock: 0,
        updated_at: now()
      });

      // Record stock movement
      await trx('stock_movements').insert({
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
      await createAuditLog(trx, {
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

      return previousQuantity;
    });

    res.json(successResponse({
      success: true,
      disposedQuantity: previousQuantity,
      message: `${previousQuantity} units disposed successfully`
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/inventory/:id/return - Mark inventory for return to supplier
router.post('/:id/return', requirePermission('inventory.adjust_stock'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason, quantity } = req.body;

    const requestedQuantity = quantity === undefined || quantity === null || quantity === '' ? null : parseNumber(quantity);
    if (requestedQuantity !== null && requestedQuantity <= 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Return quantity must be above zero'));
    }
    if (requestedQuantity === null && quantity !== undefined && quantity !== null && quantity !== '') {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Return quantity must be a number'));
    }

    const result = await db.transaction(async trx => {
      // Find inventory and verify ownership
      const inventory = await trx('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('i.id', id)
        .where('p.organization_id', req.organizationId)
        .select('i.*', 'p.name as product_name')
        .first();

      if (!inventory) {
        throw new ApiError(404, 'NOT_FOUND', 'Inventory record not found');
      }

      const returnQuantity = requestedQuantity ?? parseFloat(inventory.quantity_in_stock);

      // Guarded update: refuses to return more than is in stock
      const changed = await trx('inventory')
        .where('id', id)
        .where('quantity_in_stock', '>=', returnQuantity)
        .update({
          quantity_in_stock: trx.raw('quantity_in_stock - ?', [returnQuantity]),
          updated_at: now()
        });

      if (changed === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Return quantity exceeds available stock');
      }

      const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', id).first('quantity_in_stock');
      const previousQuantity = parseFloat(newQuantity) + returnQuantity;

      // Record stock movement
      await trx('stock_movements').insert({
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
      await createAuditLog(trx, {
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

      return { returnQuantity, newQuantity };
    });

    res.json(successResponse({
      success: true,
      returnedQuantity: result.returnQuantity,
      remainingStock: result.newQuantity,
      message: `${result.returnQuantity} units marked for return to supplier`
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
