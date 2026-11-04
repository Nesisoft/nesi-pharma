import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber, createAuditLog } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/goods-receipts
router.get('/', requirePermission('goods_receipts.view'), async (req, res, next) => {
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
router.get('/statistics', requirePermission('goods_receipts.view'), async (req, res, next) => {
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
router.get('/next-number', requirePermission('goods_receipts.manage'), async (req, res, next) => {
  try {
    const grnNumber = await generateReferenceNumber(db, 'goods_receipts', 'grn_number', 'GRN', req.organizationId);
    res.json(successResponse({ grn_number: grnNumber }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/goods-receipts/variance-report - Compare ordered vs received quantities
router.get('/variance-report', requirePermission('goods_receipts.view'), async (req, res, next) => {
  try {
    const { start_date, end_date, supplier_id, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    // Build query for PO items with their received quantities
    let query = db('purchase_order_items as poi')
      .join('purchase_orders as po', 'poi.po_id', 'po.id')
      .join('products as p', 'poi.product_id', 'p.id')
      .join('suppliers as s', 'po.supplier_id', 's.id')
      .where('po.organization_id', req.organizationId)
      .whereIn('po.status', ['received', 'partial', 'closed']);

    if (branchFilter) {
      query = query.where('po.branch_id', branchFilter);
    }

    if (supplier_id) {
      query = query.where('po.supplier_id', supplier_id);
    }

    if (start_date) {
      query = query.where('po.created_at', '>=', start_date);
    }

    if (end_date) {
      query = query.where('po.created_at', '<=', end_date);
    }

    const items = await query
      .select(
        'po.id as po_id',
        'po.po_number',
        'po.supplier_id',
        's.name as supplier_name',
        'poi.product_id',
        'p.name as product_name',
        'p.generic_name',
        'poi.expected_quantity as ordered_quantity',
        'poi.received_quantity',
        'poi.unit_cost',
        'po.created_at as order_date'
      )
      .orderBy('po.created_at', 'desc');

    // Calculate variance for each item
    const varianceItems = items.map(item => {
      const orderedQty = parseFloat(item.ordered_quantity) || 0;
      const receivedQty = parseFloat(item.received_quantity) || 0;
      const variance = receivedQty - orderedQty;
      const variancePercentage = orderedQty > 0 ? ((variance / orderedQty) * 100).toFixed(1) : '0.0';
      const orderedValue = orderedQty * (parseFloat(item.unit_cost) || 0);
      const receivedValue = receivedQty * (parseFloat(item.unit_cost) || 0);

      return {
        poId: item.po_id,
        poNumber: item.po_number,
        supplierId: item.supplier_id,
        supplierName: item.supplier_name,
        productId: item.product_id,
        productName: item.product_name,
        genericName: item.generic_name,
        orderedQuantity: orderedQty,
        receivedQuantity: receivedQty,
        variance,
        variancePercentage,
        unitCost: parseFloat(item.unit_cost) || 0,
        orderedValue,
        receivedValue,
        valueVariance: receivedValue - orderedValue,
        orderDate: item.order_date,
        status: variance === 0 ? 'complete' : variance < 0 ? 'under' : 'over'
      };
    });

    // Calculate summary
    const totalOrdered = varianceItems.reduce((sum, i) => sum + i.orderedQuantity, 0);
    const totalReceived = varianceItems.reduce((sum, i) => sum + i.receivedQuantity, 0);
    const totalOrderedValue = varianceItems.reduce((sum, i) => sum + i.orderedValue, 0);
    const totalReceivedValue = varianceItems.reduce((sum, i) => sum + i.receivedValue, 0);
    const underReceivedItems = varianceItems.filter(i => i.status === 'under').length;
    const overReceivedItems = varianceItems.filter(i => i.status === 'over').length;
    const completeItems = varianceItems.filter(i => i.status === 'complete').length;

    res.json(successResponse({
      items: varianceItems,
      summary: {
        totalItems: varianceItems.length,
        totalOrdered,
        totalReceived,
        totalVariance: totalReceived - totalOrdered,
        totalOrderedValue,
        totalReceivedValue,
        totalValueVariance: totalReceivedValue - totalOrderedValue,
        underReceivedItems,
        overReceivedItems,
        completeItems
      }
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/goods-receipts/:id
router.get('/:id', requirePermission('goods_receipts.view'), async (req, res, next) => {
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
router.post('/', requirePermission('goods_receipts.manage'), async (req, res, next) => {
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

    // Audit log for GRN creation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: receipt.branch_id,
      entityType: 'goods_receipt',
      entityId: receipt.id,
      action: 'create',
      description: `Created goods receipt ${receipt.grn_number} for ${totalCost.toFixed(2)}`,
      newValues: { grn_number: receipt.grn_number, supplier_id, total_received_cost: totalCost, items_count: items.length },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(receipt));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/goods-receipts/:id/post - Post GRN and update inventory
router.put('/:id/post', requirePermission('goods_receipts.manage'), async (req, res, next) => {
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

    // Audit log for GRN posting
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: receipt.branch_id,
      entityType: 'goods_receipt',
      entityId: id,
      action: 'post',
      description: `Posted goods receipt ${receipt.grn_number} - inventory updated`,
      oldValues: { status: 'draft' },
      newValues: { status: 'posted', items_count: items.length },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    const updated = await db('goods_receipts').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/goods-receipts/:id/create-invoice - Create a supplier invoice from GRN
router.post('/:id/create-invoice', requirePermission('supplier_invoices.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { supplier_invoice_number, invoice_date, due_date, notes } = req.body;

    // Get the GRN
    const receipt = await db('goods_receipts')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!receipt) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Goods receipt not found'));
    }

    if (receipt.status !== 'posted') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only create invoice from posted goods receipts'));
    }

    // Check if invoice already exists for this GRN
    const existingInvoice = await db('supplier_invoices')
      .where('grn_id', id)
      .where('organization_id', req.organizationId)
      .whereNot('status', 'cancelled')
      .first();

    if (existingInvoice) {
      return res.status(400).json(errorResponse('DUPLICATE', 'Invoice already exists for this goods receipt', {
        existing_invoice: existingInvoice.invoice_number
      }));
    }

    // Get GRN items
    const grnItems = await db('goods_receipt_items as gri')
      .join('products as p', 'gri.product_id', 'p.id')
      .where('gri.grn_id', id)
      .select('gri.*', 'p.name as product_name');

    if (grnItems.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'No items found in goods receipt'));
    }

    // Calculate totals
    const subtotal = grnItems.reduce((sum, item) => {
      return sum + (parseFloat(item.received_quantity) * parseFloat(item.unit_cost));
    }, 0);

    // Generate invoice number
    const invoiceNumber = await generateReferenceNumber(db, 'supplier_invoices', 'invoice_number', 'SI', req.organizationId);

    // Create the invoice
    const invoice = {
      id: generateId(),
      organization_id: req.organizationId,
      branch_id: receipt.branch_id,
      invoice_number: invoiceNumber,
      supplier_invoice_number: supplier_invoice_number || receipt.invoice_number || null,
      supplier_id: receipt.supplier_id,
      grn_id: id,
      status: 'draft',
      invoice_date: invoice_date || new Date().toISOString().split('T')[0],
      due_date: due_date || null,
      subtotal: subtotal,
      tax_amount: 0,
      discount_amount: 0,
      total_amount: subtotal,
      amount_paid: 0,
      balance_due: subtotal,
      notes: notes || `Created from GRN ${receipt.grn_number}`,
      created_by: req.user.id,
      created_at: now(),
      updated_at: now()
    };

    await db('supplier_invoices').insert(invoice);

    // Insert invoice items from GRN items
    for (const item of grnItems) {
      const lineTotal = parseFloat(item.received_quantity) * parseFloat(item.unit_cost);
      await db('supplier_invoice_items').insert({
        id: generateId(),
        invoice_id: invoice.id,
        product_id: item.product_id,
        grn_item_id: item.id,
        description: `${item.product_name} (Batch: ${item.batch_number || 'N/A'})`,
        quantity: item.received_quantity,
        unit_cost: item.unit_cost,
        line_total: lineTotal,
        created_at: now()
      });
    }

    // Audit log for invoice creation from GRN
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: receipt.branch_id,
      entityType: 'supplier_invoice',
      entityId: invoice.id,
      action: 'create',
      description: `Created supplier invoice ${invoice.invoice_number} from GRN ${receipt.grn_number}`,
      newValues: { invoice_number: invoice.invoice_number, grn_id: id, grn_number: receipt.grn_number, total_amount: subtotal },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    // Return the created invoice with items
    const createdInvoice = await db('supplier_invoices as si')
      .join('suppliers as s', 'si.supplier_id', 's.id')
      .where('si.id', invoice.id)
      .select('si.*', 's.name as supplier_name')
      .first();

    const invoiceItems = await db('supplier_invoice_items as sii')
      .join('products as p', 'sii.product_id', 'p.id')
      .where('sii.invoice_id', invoice.id)
      .select('sii.*', 'p.name as product_name');

    res.status(201).json(successResponse({ ...createdInvoice, items: invoiceItems }));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/goods-receipts/:id/cancel
router.put('/:id/cancel', requirePermission('goods_receipts.manage'), async (req, res, next) => {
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

    // Audit log for GRN cancellation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: receipt.branch_id,
      entityType: 'goods_receipt',
      entityId: id,
      action: 'cancel',
      description: `Cancelled goods receipt ${receipt.grn_number}`,
      oldValues: { status: 'draft' },
      newValues: { status: 'cancelled', reason },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    const updated = await db('goods_receipts').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

export default router;
