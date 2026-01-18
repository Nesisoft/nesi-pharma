import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/goods-receipts
router.get('/', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { status, supplier_id, branch_id, po_id } = req.query;

    let query = db('goods_receipts as gr')
      .join('suppliers as s', 'gr.supplier_id', 's.id')
      .leftJoin('purchase_orders as po', 'gr.po_id', 'po.id')
      .leftJoin(
        db('goods_receipt_items')
          .select('grn_id')
          .count('* as items_count')
          .sum('received_quantity as total_quantity')
          .groupBy('grn_id')
          .as('gri_agg'),
        'gr.id', 'gri_agg.grn_id'
      )
      .where('gr.organization_id', req.organizationId)
      .select(
        'gr.*',
        's.name as supplier_name',
        'po.po_number',
        db.raw('COALESCE(gri_agg.items_count, 0) as items_count'),
        db.raw('COALESCE(gri_agg.total_quantity, 0) as total_quantity')
      );

    if (status) query = query.where('gr.status', status);
    if (supplier_id) query = query.where('gr.supplier_id', supplier_id);
    if (branch_id) query = query.where('gr.branch_id', branch_id);
    if (po_id) query = query.where('gr.po_id', po_id);

    const total = await query.clone().clearSelect().count('gr.id as count').first();
    const receipts = await query.orderBy('gr.created_at', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(receipts, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/goods-receipts/statistics - Get GRN statistics
router.get('/statistics', async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;

    // Calculate date range
    const endDate = new Date();
    let startDate = new Date();
    switch (period) {
      case 'today':
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'week':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'month':
      default:
        startDate.setMonth(startDate.getMonth() - 1);
        break;
      case 'year':
        startDate.setFullYear(startDate.getFullYear() - 1);
        break;
    }

    let query = db('goods_receipts')
      .where('organization_id', req.organizationId)
      .where('created_at', '>=', startDate.toISOString());

    if (branch_id) {
      query = query.where('branch_id', branch_id);
    }

    const stats = await query.clone()
      .select(
        db.raw('COUNT(*) as total_receipts'),
        db.raw('COALESCE(SUM(total_received_cost), 0) as total_value'),
        db.raw("COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft_count"),
        db.raw("COUNT(CASE WHEN status = 'posted' THEN 1 END) as posted_count"),
        db.raw("COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_count")
      )
      .first();

    res.json(successResponse({
      totalReceipts: parseInt(stats.total_receipts) || 0,
      totalValue: parseFloat(stats.total_value) || 0,
      draftReceipts: parseInt(stats.draft_count) || 0,
      postedReceipts: parseInt(stats.posted_count) || 0,
      cancelledReceipts: parseInt(stats.cancelled_count) || 0,
      period
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/goods-receipts/next-number - Get next GRN number
router.get('/next-number', async (req, res, next) => {
  try {
    const grnNumber = await generateReferenceNumber(db, 'goods_receipts', 'grn_number', 'GRN', req.organizationId);
    res.json(successResponse({ grn_number: grnNumber }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/goods-receipts/:id
router.get('/:id', async (req, res, next) => {
  try {
    const receipt = await db('goods_receipts as gr')
      .join('suppliers as s', 'gr.supplier_id', 's.id')
      .where('gr.id', req.params.id)
      .where('gr.organization_id', req.organizationId)
      .select('gr.*', 's.name as supplier_name')
      .first();

    if (!receipt) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Goods receipt not found'));
    }

    // Get items
    const items = await db('goods_receipt_items as gri')
      .join('products as p', 'gri.product_id', 'p.id')
      .where('gri.grn_id', receipt.id)
      .select(
        'gri.*',
        'p.name as product_name',
        'p.generic_name as product_generic',
        db.raw('(gri.received_quantity * gri.unit_cost) as line_total')
      );

    res.json(successResponse({ ...receipt, items }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/goods-receipts
router.post('/', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { supplier_id, branch_id, po_id, received_date, invoice_number, notes, items } = req.body;

    if (!supplier_id || !items || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier and at least one item are required'));
    }

    const grnNumber = await generateReferenceNumber(db, 'goods_receipts', 'grn_number', 'GRN', req.organizationId);

    let totalCost = 0;
    items.forEach(item => {
      totalCost += item.received_quantity * item.unit_cost;
    });

    const receipt = {
      id: generateId(),
      organization_id: req.organizationId,
      branch_id: branch_id || req.branchId,
      grn_number: grnNumber,
      po_id: po_id || null,
      supplier_id,
      status: 'draft',
      received_date: received_date || new Date().toISOString().split('T')[0],
      invoice_number: invoice_number || null,
      notes: notes || null,
      total_received_cost: totalCost,
      received_by: req.user.id,
      created_at: now(),
      updated_at: now()
    };

    await db('goods_receipts').insert(receipt);

    // Insert items
    for (const item of items) {
      await db('goods_receipt_items').insert({
        id: generateId(),
        grn_id: receipt.id,
        product_id: item.product_id,
        po_item_id: item.po_item_id || null,
        batch_number: item.batch_number,
        expiry_date: item.expiry_date || null,
        received_quantity: item.received_quantity,
        unit_cost: item.unit_cost,
        selling_price: item.selling_price,
        created_at: now()
      });
    }

    res.status(201).json(successResponse(receipt));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/goods-receipts/:id/post - Post GRN and update inventory
router.put('/:id/post', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const receipt = await db('goods_receipts')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!receipt) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Goods receipt not found'));
    }

    if (receipt.status !== 'draft') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only post draft receipts'));
    }

    // Get items
    const items = await db('goods_receipt_items').where('grn_id', id);

    // Update inventory for each item
    for (const item of items) {
      // Check if inventory record exists
      const existingInventory = await db('inventory')
        .where('branch_id', receipt.branch_id)
        .where('product_id', item.product_id)
        .where('batch_number', item.batch_number)
        .first();

      if (existingInventory) {
        // Update existing inventory
        const newQuantity = parseFloat(existingInventory.quantity_in_stock) + parseFloat(item.received_quantity);
        await db('inventory')
          .where('id', existingInventory.id)
          .update({
            quantity_in_stock: newQuantity,
            cost_price: item.unit_cost,
            selling_price: item.selling_price,
            updated_at: now()
          });
      } else {
        // Create new inventory record
        await db('inventory').insert({
          id: generateId(),
          branch_id: receipt.branch_id,
          product_id: item.product_id,
          batch_number: item.batch_number,
          expiry_date: item.expiry_date,
          quantity_in_stock: item.received_quantity,
          cost_price: item.unit_cost,
          selling_price: item.selling_price,
          supplier_id: receipt.supplier_id,
          date_received: receipt.received_date,
          invoice_number: receipt.invoice_number,
          grn_id: receipt.id,
          is_active: 1,
          created_at: now(),
          updated_at: now()
        });
      }

      // Record stock movement
      await db('stock_movements').insert({
        id: generateId(),
        branch_id: receipt.branch_id,
        product_id: item.product_id,
        batch_number: item.batch_number,
        movement_type: 'in',
        quantity: item.received_quantity,
        reference_type: 'goods_receipt',
        reference_id: receipt.id,
        reference_number: receipt.grn_number,
        reason: 'Goods receipt posted',
        created_by: req.user.id,
        created_at: now()
      });

      // Update PO item if linked
      if (item.po_item_id) {
        const poItem = await db('purchase_order_items').where('id', item.po_item_id).first();
        if (poItem) {
          const newReceived = parseFloat(poItem.received_quantity) + parseFloat(item.received_quantity);
          const newStatus = newReceived >= poItem.expected_quantity ? 'received' : 'partial';
          await db('purchase_order_items')
            .where('id', item.po_item_id)
            .update({
              received_quantity: newReceived,
              status: newStatus
            });
        }
      }
    }

    // Update PO status if linked
    if (receipt.po_id) {
      const poItems = await db('purchase_order_items').where('po_id', receipt.po_id);
      const allReceived = poItems.every(item => item.status === 'received');
      const someReceived = poItems.some(item => item.status !== 'pending');

      let newStatus = 'approved';
      if (allReceived) newStatus = 'received';
      else if (someReceived) newStatus = 'partial';

      await db('purchase_orders')
        .where('id', receipt.po_id)
        .update({ status: newStatus, updated_at: now() });
    }

    // Update GRN status
    await db('goods_receipts').where('id', id).update({
      status: 'posted',
      posted_at: now(),
      posted_by: req.user.id,
      updated_at: now()
    });

    const updated = await db('goods_receipts').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/goods-receipts/:id/cancel
router.put('/:id/cancel', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const receipt = await db('goods_receipts')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!receipt) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Goods receipt not found'));
    }

    if (receipt.status !== 'draft') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only cancel draft receipts'));
    }

    await db('goods_receipts').where('id', id).update({
      status: 'cancelled',
      cancellation_reason: reason || null,
      cancelled_at: now(),
      cancelled_by: req.user.id,
      updated_at: now()
    });

    const updated = await db('goods_receipts').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

export default router;
