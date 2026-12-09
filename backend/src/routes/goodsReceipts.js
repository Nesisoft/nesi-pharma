import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { toPesewas, multiply, sum, formatPlain, roundHalfAwayFromZero } from '../constants/money.js';
import { fromDb, fromDbOr0, fromDbSum, toDb, toApi, rowToApi, rowsToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { parseListQuery, applySort, parseStatusList, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { reportScope, whereInScope, whereVisibleBranch } from '../services/reportAccess.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { assertOwnRecords, assertLinesOf } from '../services/ownRecords.js';
import { linePack, packColumns, unitCostOfPack, assertWholePacks } from '../services/productPacks.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('goodsReceiving', { readAlso: ['supplierInvoicing'] }));

// A goods receipt, its lines, and an invoice made from it, as the API sends
// them (cedis)
const receiptToApi = (row) => rowToApi(row, MONEY_COLUMNS.goods_receipts);
const receiptItemsToApi = (items) => rowsToApi(items, MONEY_COLUMNS.goods_receipt_items);
// A line's cost: received quantity x unit cost, in pesewas. Both are per the
// line's pack (pack_size units of the product; 1 when received by the unit,
// migration 044): the selling price is of one unit, as on the batch.
const receiptLineTotal = (item) => multiply(fromDbOr0(item.unit_cost), parseFloat(item.received_quantity) || 0);

// A goods receipt counts as invoiced while it has an invoice that isn't
// cancelled (a voided one still counts: create-invoice refuses a second)
const INVOICE_STATUSES_FREEING_GRN = ['cancelled'];

function invoicesOfGrn(query, grnColumn) {
  return query
    .select(db.raw('1'))
    .from('supplier_invoices as x')
    .whereRaw(`x.grn_id = ${grnColumn}`)
    .whereNotIn('x.status', INVOICE_STATUSES_FREEING_GRN);
}

const GRN_STATUSES = ['draft', 'posted', 'cancelled'];
const GRN_SORTS = {
  created_at: { columns: ['gr.created_at', 'gr.id'], order: 'desc' },
  received_date: { columns: ['gr.received_date', 'gr.id'], order: 'desc' },
  grn_number: { columns: ['gr.grn_number', 'gr.id'], order: 'desc' },
};

// GET /api/v1/goods-receipts - goods receipts of the user's branch (another
// branch of the organization for admins, as in reports), newest first.
// ?search= (GRN number, the supplier's invoice number, PO number, supplier
// name), ?status=, ?supplier_id=, ?po_id=, ?uninvoiced=1 (no invoice yet),
// ?period= or ?date_from=&date_to= (date received)
router.get('/', requirePermission('goods_receipts.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: GRN_SORTS, defaultSort: 'created_at' });
    const scope = await reportScope(db, req, 'goods receipts');

    const query = db('goods_receipts as gr')
      .join('suppliers as s', 'gr.supplier_id', 's.id')
      .leftJoin('purchase_orders as po', 'gr.po_id', 'po.id')
      .where('gr.organization_id', req.organizationId);
    whereInScope(query, scope, 'gr.branch_id');
    const statuses = parseStatusList(req.query.status, GRN_STATUSES);
    if (statuses) query.whereIn('gr.status', statuses);
    for (const filter of ['supplier_id', 'po_id']) {
      const value = queryText(req.query[filter]);
      if (value) query.where(`gr.${filter}`, value);
    }
    if (['1', 'true'].includes(queryText(req.query.uninvoiced))) {
      query.whereNotExists(function invoiced() {
        invoicesOfGrn(this, 'gr.id');
      });
    }
    whereInWindow(query, 'gr.received_date', parseDateWindow(req.query), { dateOnly: true });
    whereSearch(query, ['gr.grn_number', 'gr.invoice_number', 'po.po_number', 's.name'], list.search);

    const { count } = await query.clone().count('gr.id as count').first();
    const receipts = await applySort(query, GRN_SORTS, list)
      .select(
        'gr.*',
        's.name as supplier_name',
        'po.po_number',
        db.raw('(SELECT COUNT(*) FROM goods_receipt_items gri WHERE gri.grn_id = gr.id) AS items_count'),
        db.raw('(SELECT COALESCE(SUM(gri.received_quantity), 0) FROM goods_receipt_items gri WHERE gri.grn_id = gr.id) AS total_quantity')
      )
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(receipts.map(receiptToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/goods-receipts/statistics - Get GRN statistics
router.get('/statistics', requirePermission('goods_receipts.view'), async (req, res, next) => {
  try {
    const { period = 'month' } = req.query;
    // The lists' branch: the user's own, another for users who see every branch
    const scope = await reportScope(db, req, 'goods receipts');

    // Calculate date range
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

    const query = db('goods_receipts')
      .where('organization_id', scope.organizationId)
      .where('created_at', '>=', startDate.toISOString());
    whereInScope(query, scope, 'branch_id');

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
      totalValue: toApi(fromDbSum(stats.total_value)),
      draftReceipts: parseInt(stats.draft_count) || 0,
      postedReceipts: parseInt(stats.posted_count) || 0,
      cancelledReceipts: parseInt(stats.cancelled_count) || 0,
      period
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/goods-receipts/variance-report - Compare ordered vs received quantities
router.get('/variance-report', requirePermission('goods_receipts.view'), async (req, res, next) => {
  try {
    const { start_date, end_date, supplier_id } = req.query;
    const scope = await reportScope(db, req, 'goods receipts');

    // Build query for PO items with their received quantities
    let query = db('purchase_order_items as poi')
      .join('purchase_orders as po', 'poi.po_id', 'po.id')
      .join('products as p', 'poi.product_id', 'p.id')
      .join('suppliers as s', 'po.supplier_id', 's.id')
      .where('po.organization_id', scope.organizationId)
      .whereIn('po.status', ['received', 'partial', 'closed']);
    whereInScope(query, scope, 'po.branch_id');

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
      // In pesewas until the answer
      const unitCost = fromDbOr0(item.unit_cost);
      const orderedValue = multiply(unitCost, orderedQty);
      const receivedValue = multiply(unitCost, receivedQty);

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
        unitCost,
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
      items: varianceItems.map((item) => ({
        ...item,
        unitCost: toApi(item.unitCost),
        orderedValue: toApi(item.orderedValue),
        receivedValue: toApi(item.receivedValue),
        valueVariance: toApi(item.valueVariance),
      })),
      summary: {
        totalItems: varianceItems.length,
        totalOrdered,
        totalReceived,
        totalVariance: totalReceived - totalOrdered,
        totalOrderedValue: toApi(totalOrderedValue),
        totalReceivedValue: toApi(totalReceivedValue),
        totalValueVariance: toApi(totalReceivedValue - totalOrderedValue),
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
    const receipt = await whereVisibleBranch(db('goods_receipts as gr'), req, 'gr.branch_id')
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
        'p.unit_of_measure'
      );

    res.json(successResponse({
      ...receiptToApi(receipt),
      items: items.map((item) => ({ ...receiptItemsToApi([item])[0], line_total: toApi(receiptLineTotal(item)) })),
    }));
  } catch (error) {
    next(error);
  }
});

// Read the received lines of a goods receipt. received_quantity and
// unit_cost are per pack when pack_id names one of the product's packs
// (whole packs only), else per unit; selling_price is always per unit.
function parseReceiptItems(items) {
  return items.map(item => {
    const quantity = parseNumber(item?.received_quantity);
    const unitCost = parseNumber(item?.unit_cost);
    const sellingPrice = parseNumber(item?.selling_price);
    if (!item?.product_id || !item?.batch_number) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Each item needs a product and a batch number');
    }
    if (quantity === null || quantity <= 0) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Received quantity for batch ${item.batch_number} must be above zero`);
    }
    if (unitCost === null || unitCost < 0 || sellingPrice === null || sellingPrice < 0) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Unit cost and selling price for batch ${item.batch_number} must be zero or more`);
    }
    // Prices in pesewas
    return { ...item, received_quantity: quantity, unit_cost: toPesewas(unitCost), selling_price: toPesewas(sellingPrice) };
  });
}

// POST /api/v1/goods-receipts
router.post('/', requirePermission('goods_receipts.manage'), async (req, res, next) => {
  try {
    const { supplier_id, branch_id, po_id, received_date, invoice_number, notes, items } = req.body;

    if (!supplier_id || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier and at least one item are required'));
    }

    const receiptItems = parseReceiptItems(items);
    // The pharmacy's own supplier, products and purchase order, and lines of
    // that order only: posting the receipt updates them (services/ownRecords.js)
    await assertOwnRecords(db, 'supplier', supplier_id, req.organizationId);
    await assertOwnRecords(db, 'product', receiptItems.map((item) => item.product_id), req.organizationId);
    await assertOwnRecords(db, 'purchaseOrder', po_id, req.organizationId);
    await assertLinesOf(db, {
      table: 'purchase_order_items',
      documentColumn: 'po_id',
      documentId: po_id,
      ids: receiptItems.map((item) => item.po_item_id),
      label: 'Purchase order line',
    });
    // In pesewas: the unrounded line costs added up, then rounded (as before)
    const totalCost = roundHalfAwayFromZero(receiptItems.reduce((total, item) => total + item.received_quantity * item.unit_cost, 0)) || 0;
    // The stock goes into this branch when the receipt is posted: the user's
    // own, another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);
    // Goods are received against an order of the same branch
    if (po_id) {
      const order = await db('purchase_orders').where({ id: String(po_id), organization_id: req.organizationId }).first('branch_id');
      if (order && order.branch_id !== targetBranch) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'This purchase order is for another branch: receive its goods there.');
      }
    }

    const receipt = await db.transaction(async trx => {
      const grnNumber = await nextDocumentNumber(trx, 'goods_receipt', req.organizationId, { branchId: targetBranch });

      const receipt = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: targetBranch,
        grn_number: grnNumber,
        po_id: po_id || null,
        supplier_id,
        status: 'draft',
        received_date: received_date || new Date().toISOString().split('T')[0],
        invoice_number: invoice_number || null,
        notes: notes || null,
        total_received_cost: toDb(totalCost),
        received_by: req.user.id,
        created_at: now(),
        updated_at: now()
      };

      await trx('goods_receipts').insert(receipt);

      for (const item of receiptItems) {
        const pack = await linePack(trx, item.product_id, item.pack_id);
        assertWholePacks(item.received_quantity, pack, `The received quantity of batch ${item.batch_number}`);
        await trx('goods_receipt_items').insert({
          id: generateId(),
          grn_id: receipt.id,
          product_id: item.product_id,
          po_item_id: item.po_item_id || null,
          batch_number: item.batch_number,
          expiry_date: item.expiry_date || null,
          received_quantity: item.received_quantity,
          ...packColumns(pack),
          unit_cost: toDb(item.unit_cost),
          selling_price: toDb(item.selling_price),
          created_at: now()
        });
      }

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: receipt.branch_id,
        entityType: 'goods_receipt',
        entityId: receipt.id,
        action: 'create',
        description: `Created goods receipt ${receipt.grn_number} for ${formatPlain(totalCost)}`,
        // Audit entries keep cedis
        newValues: { grn_number: receipt.grn_number, supplier_id, total_received_cost: toApi(totalCost), items_count: receiptItems.length },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return receipt;
    });

    res.status(201).json(successResponse(receiptToApi(receipt)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/goods-receipts/:id/post - Post GRN and update inventory
// One transaction. The receipt is flipped draft -> posted first, so a second
// request (double click) finds no draft and adds nothing.
router.put('/:id/post', requirePermission('goods_receipts.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const updated = await db.transaction(async trx => {
      const receipt = await trx('goods_receipts')
        .where('id', id)
        .where('organization_id', req.organizationId)
        .first();

      if (!receipt) {
        throw new ApiError(404, 'NOT_FOUND', 'Goods receipt not found');
      }
      await assertBranchWritable(trx, req, receipt.branch_id, 'This goods receipt belongs to another branch: change it there.');

      const flipped = await trx('goods_receipts')
        .where('id', id)
        .where('status', 'draft')
        .update({
          status: 'posted',
          posted_at: now(),
          posted_by: req.user.id,
          updated_at: now()
        });

      if (flipped === 0) {
        throw new ApiError(400, 'INVALID_STATUS', 'Can only post draft receipts');
      }

      const items = await trx('goods_receipt_items').where('grn_id', id);
      if (items.length === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Goods receipt has no items');
      }

      for (const item of items) {
        const received = parseNumber(item.received_quantity);
        if (received === null || received <= 0) {
          throw new ApiError(400, 'VALIDATION_ERROR', `Received quantity for batch ${item.batch_number} must be above zero`);
        }
        // Stock counts the smallest unit: a line received in packs adds
        // pack_size units per pack, each costing the pack's cost / pack_size
        // to the pesewa (the receipt and its invoice keep the exact pack cost)
        const packSize = Number(item.pack_size) || 1;
        const quantity = received * packSize;
        const unitCost = unitCostOfPack(fromDbOr0(item.unit_cost), packSize);

        const existingInventory = await trx('inventory')
          .where('branch_id', receipt.branch_id)
          .where('product_id', item.product_id)
          .where('batch_number', item.batch_number)
          .first();

        let inventoryId;
        if (existingInventory) {
          inventoryId = existingInventory.id;
          await trx('inventory')
            .where('id', inventoryId)
            .update({
              quantity_in_stock: trx.raw('quantity_in_stock + ?', [quantity]),
              // The receipt's prices, of one unit
              cost_price: toDb(unitCost),
              selling_price: toDb(fromDb(item.selling_price)),
              updated_at: now()
            });
        } else {
          inventoryId = generateId();
          await trx('inventory').insert({
            id: inventoryId,
            branch_id: receipt.branch_id,
            product_id: item.product_id,
            batch_number: item.batch_number,
            expiry_date: item.expiry_date,
            quantity_in_stock: quantity,
            cost_price: toDb(unitCost),
            selling_price: toDb(fromDb(item.selling_price)),
            supplier_id: receipt.supplier_id,
            date_received: receipt.received_date,
            invoice_number: receipt.invoice_number,
            grn_id: receipt.id,
            is_active: 1,
            created_at: now(),
            updated_at: now()
          });
        }
        const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', inventoryId).first('quantity_in_stock');

        await trx('stock_movements').insert({
          id: generateId(),
          branch_id: receipt.branch_id,
          product_id: item.product_id,
          batch_number: item.batch_number,
          movement_type: 'in',
          quantity,
          previous_quantity: parseFloat(newQuantity) - quantity,
          new_quantity: newQuantity,
          reference_type: 'goods_receipt',
          reference_id: receipt.id,
          reference_number: receipt.grn_number,
          reason: 'Goods receipt posted',
          created_by: req.user.id,
          created_at: now()
        });

        // Update PO item if linked, in the order line's own pack
        if (item.po_item_id) {
          const poItem = await trx('purchase_order_items').where('id', item.po_item_id).first();
          if (poItem) {
            const orderedIn = Number(poItem.pack_size) || 1;
            const newReceived = Math.round((parseFloat(poItem.received_quantity || 0) + quantity / orderedIn) * 100) / 100;
            await trx('purchase_order_items')
              .where('id', item.po_item_id)
              .update({
                received_quantity: newReceived,
                status: newReceived >= parseFloat(poItem.expected_quantity) ? 'received' : 'partial'
              });
          }
        }
      }

      // Update PO status if linked
      if (receipt.po_id) {
        const poItems = await trx('purchase_order_items').where('po_id', receipt.po_id);
        const allReceived = poItems.every(item => item.status === 'received');
        const someReceived = poItems.some(item => item.status !== 'pending');

        let newStatus = 'approved';
        if (allReceived) newStatus = 'received';
        else if (someReceived) newStatus = 'partial';

        await trx('purchase_orders')
          .where('id', receipt.po_id)
          .update({ status: newStatus, updated_at: now() });
      }

      await createAuditLog(trx, {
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

      return trx('goods_receipts').where('id', id).first();
    });

    res.json(successResponse(receiptToApi(updated)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/goods-receipts/:id/create-invoice - Create a supplier invoice from GRN
router.post('/:id/create-invoice', requirePermission('supplier_invoices.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { supplier_invoice_number, invoice_date, due_date, notes } = req.body;

    const result = await db.transaction(async trx => {
      // Get the GRN
      const receipt = await trx('goods_receipts')
        .where('id', id)
        .where('organization_id', req.organizationId)
        .first();

      if (!receipt) {
        throw new ApiError(404, 'NOT_FOUND', 'Goods receipt not found');
      }
      await assertBranchWritable(trx, req, receipt.branch_id, 'This goods receipt belongs to another branch: change it there.');

      if (receipt.status !== 'posted') {
        throw new ApiError(400, 'INVALID_STATUS', 'Can only create invoice from posted goods receipts');
      }

      // Check if invoice already exists for this GRN
      const existingInvoice = await trx('supplier_invoices')
        .where('grn_id', id)
        .where('organization_id', req.organizationId)
        .whereNotIn('status', INVOICE_STATUSES_FREEING_GRN)
        .first();

      if (existingInvoice) {
        throw new ApiError(400, 'DUPLICATE', `Invoice ${existingInvoice.invoice_number} already exists for this goods receipt`);
      }

      // Get GRN items
      const grnItems = await trx('goods_receipt_items as gri')
        .join('products as p', 'gri.product_id', 'p.id')
        .where('gri.grn_id', id)
        .select('gri.*', 'p.name as product_name');

      if (grnItems.length === 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'No items found in goods receipt');
      }

      // Calculate totals
      // In pesewas
      const lineTotals = grnItems.map(receiptLineTotal);
      const subtotal = sum(lineTotals);

      // Generate invoice number
      const invoiceNumber = await nextDocumentNumber(trx, 'supplier_invoice', req.organizationId, { branchId: receipt.branch_id });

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
        subtotal: toDb(subtotal),
        tax_amount: toDb(0),
        discount_amount: toDb(0),
        total_amount: toDb(subtotal),
        amount_paid: toDb(0),
        balance_due: toDb(subtotal),
        notes: notes || `Created from GRN ${receipt.grn_number}`,
        created_by: req.user.id,
        created_at: now(),
        updated_at: now()
      };

      await trx('supplier_invoices').insert(invoice);

      // Insert invoice items from GRN items
      for (const [index, item] of grnItems.entries()) {
        await trx('supplier_invoice_items').insert({
          id: generateId(),
          invoice_id: invoice.id,
          product_id: item.product_id,
          grn_item_id: item.id,
          description: `${item.product_name} (Batch: ${item.batch_number || 'N/A'})`,
          quantity: item.received_quantity,
          // Per pack, as received
          pack_id: item.pack_id || null,
          pack_name: item.pack_name || null,
          pack_size: Number(item.pack_size) || 1,
          unit_cost: toDb(fromDb(item.unit_cost)),
          line_total: toDb(lineTotals[index]),
          created_at: now()
        });
      }

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: receipt.branch_id,
        entityType: 'supplier_invoice',
        entityId: invoice.id,
        action: 'create',
        description: `Created supplier invoice ${invoice.invoice_number} from GRN ${receipt.grn_number}`,
        newValues: { invoice_number: invoice.invoice_number, grn_id: id, grn_number: receipt.grn_number, total_amount: toApi(subtotal) },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      // Return the created invoice with items
      const createdInvoice = await trx('supplier_invoices as si')
        .join('suppliers as s', 'si.supplier_id', 's.id')
        .where('si.id', invoice.id)
        .select('si.*', 's.name as supplier_name')
        .first();

      const invoiceItems = await trx('supplier_invoice_items as sii')
        .join('products as p', 'sii.product_id', 'p.id')
        .where('sii.invoice_id', invoice.id)
        .select('sii.*', 'p.name as product_name');

      return {
        ...rowToApi(createdInvoice, MONEY_COLUMNS.supplier_invoices),
        items: rowsToApi(invoiceItems, MONEY_COLUMNS.supplier_invoice_items),
      };
    });

    res.status(201).json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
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
    await assertBranchWritable(db, req, receipt.branch_id, 'This goods receipt belongs to another branch: change it there.');

    // Only a draft can be cancelled; checked in the update itself so a
    // receipt being posted at the same moment is never also cancelled
    const cancelled = await db('goods_receipts').where('id', id).where('status', 'draft').update({
      status: 'cancelled',
      cancellation_reason: reason || null,
      cancelled_at: now(),
      cancelled_by: req.user.id,
      updated_at: now()
    });

    if (cancelled === 0) {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only cancel draft receipts'));
    }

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
    res.json(successResponse(receiptToApi(updated)));
  } catch (error) {
    next(error);
  }
});

export default router;
