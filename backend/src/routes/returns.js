import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber, createAuditLog } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/returns
router.get('/', requirePermission('sales.process_refund', 'sales.view'), async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { branch_id, sale_id, date_from, date_to } = req.query;

    let query = db('returns as r')
      .join('sales as s', 'r.sale_id', 's.id')
      .leftJoin('users as u', 'r.processed_by', 'u.id')
      .select('r.*', 's.sale_number', 'u.full_name as processed_by_name');

    if (branch_id) {
      query = query.where('r.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('r.branch_id', req.branchId);
    }

    if (sale_id) query = query.where('r.sale_id', sale_id);
    if (date_from) query = query.where('r.return_date', '>=', date_from);
    if (date_to) query = query.where('r.return_date', '<=', date_to);

    const total = await query.clone().count('* as count').first();
    const returns = await query.orderBy('r.return_date', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(returns, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/returns/:id
router.get('/:id', requirePermission('sales.process_refund', 'sales.view'), async (req, res, next) => {
  try {
    const returnRecord = await db('returns as r')
      .join('sales as s', 'r.sale_id', 's.id')
      .leftJoin('users as u', 'r.processed_by', 'u.id')
      .where('r.id', req.params.id)
      .select('r.*', 's.sale_number', 'u.full_name as processed_by_name')
      .first();

    if (!returnRecord) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Return not found'));
    }

    // Get items
    const items = await db('return_items as ri')
      .join('products as p', 'ri.product_id', 'p.id')
      .where('ri.return_id', returnRecord.id)
      .select('ri.*', 'p.name as product_name');

    res.json(successResponse({ ...returnRecord, items }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/returns
router.post('/', requirePermission('sales.process_refund'), async (req, res, next) => {
  try {
    const { sale_id, refund_reason, refund_method, notes, items } = req.body;

    if (!sale_id || !items || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Sale ID and at least one item are required'));
    }

    // Get original sale
    const sale = await db('sales').where('id', sale_id).first();
    if (!sale) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Sale not found'));
    }

    if (sale.status === 'refunded') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Sale has already been fully refunded'));
    }

    const returnNumber = await generateReferenceNumber(db, 'returns', 'return_number', 'RET', sale.branch_id, 'branch_id');

    // Pre-fetch all sale items to get prices and product info
    const saleItemIds = items.map(item => item.sale_item_id);
    const saleItems = await db('sale_items').whereIn('id', saleItemIds);
    const saleItemMap = {};
    saleItems.forEach(si => {
      saleItemMap[si.id] = si;
    });

    // Calculate total refund using sale item prices
    let totalRefund = 0;
    for (const item of items) {
      const saleItem = saleItemMap[item.sale_item_id];
      if (saleItem) {
        const unitPrice = parseFloat(saleItem.unit_price) || 0;
        const quantity = parseFloat(item.quantity_returned) || 0;
        totalRefund += quantity * unitPrice;
      }
    }

    const returnRecord = {
      id: generateId(),
      branch_id: sale.branch_id,
      sale_id,
      sale_number: sale.sale_number,
      return_number: returnNumber,
      return_date: now(),
      total_refund_amount: totalRefund,
      refund_reason: refund_reason || 'Customer request',
      refund_method: refund_method || 'cash',
      notes: notes || null,
      processed_by: req.user.id,
      created_at: now()
    };

    await db('returns').insert(returnRecord);

    // Process return items
    for (const item of items) {
      const saleItem = saleItemMap[item.sale_item_id];
      if (!saleItem) continue;

      const unitPrice = parseFloat(saleItem.unit_price) || 0;
      const quantityReturned = parseFloat(item.quantity_returned) || 0;

      // Insert return item
      await db('return_items').insert({
        id: generateId(),
        return_id: returnRecord.id,
        sale_id,
        sale_item_id: item.sale_item_id,
        product_id: saleItem.product_id,
        batch_number: item.batch_number || saleItem.batch_number,
        quantity_returned: quantityReturned,
        unit_price: unitPrice,
        refund_amount: quantityReturned * unitPrice,
        restore_inventory: item.restore_inventory !== false,
        created_at: now()
      });

      // Update sale item
      const newRefundedQty = parseFloat(saleItem.quantity_refunded || 0) + quantityReturned;
      const newRefundedAmt = parseFloat(saleItem.refunded_amount || 0) + (quantityReturned * unitPrice);
      await db('sale_items').where('id', item.sale_item_id).update({
        quantity_refunded: newRefundedQty,
        refunded_amount: newRefundedAmt,
        updated_at: now()
      });

      // Restore inventory if requested
      if (item.restore_inventory !== false) {
        const inventory = await db('inventory')
          .where('branch_id', sale.branch_id)
          .where('product_id', saleItem.product_id)
          .where('batch_number', saleItem.batch_number)
          .first();

        if (inventory) {
          const newQuantity = parseFloat(inventory.quantity_in_stock) + quantityReturned;
          await db('inventory').where('id', inventory.id).update({
            quantity_in_stock: newQuantity,
            updated_at: now()
          });

          // Record stock movement
          await db('stock_movements').insert({
            id: generateId(),
            branch_id: sale.branch_id,
            product_id: saleItem.product_id,
            batch_number: saleItem.batch_number,
            movement_type: 'return',
            quantity: quantityReturned,
            previous_quantity: inventory.quantity_in_stock,
            new_quantity: newQuantity,
            reference_type: 'return',
            reference_id: returnRecord.id,
            reference_number: returnNumber,
            reason: refund_reason,
            created_by: req.user.id,
            created_at: now()
          });
        }
      }
    }

    // Update sale status
    const newRefundTotal = parseFloat(sale.refund_total || 0) + totalRefund;
    const newNetAmount = parseFloat(sale.total_amount) - newRefundTotal;
    let newStatus = 'partially_refunded';
    if (newNetAmount <= 0) {
      newStatus = 'refunded';
    }

    await db('sales').where('id', sale_id).update({
      status: newStatus,
      refund_total: newRefundTotal,
      net_amount: newNetAmount,
      updated_at: now()
    });

    // Audit log for return/refund
    await createAuditLog(db, {
      organizationId: sale.organization_id,
      userId: req.user.id,
      branchId: sale.branch_id,
      entityType: 'return',
      entityId: returnRecord.id,
      action: 'create',
      description: `Processed return ${returnRecord.return_number} for sale ${sale.sale_number} - refund ${totalRefund.toFixed(2)}`,
      newValues: { return_number: returnRecord.return_number, sale_number: sale.sale_number, total_refund: totalRefund, items_count: items.length },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(returnRecord));
  } catch (error) {
    next(error);
  }
});

export default router;
