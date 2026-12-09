import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { toPesewas, multiply, sum, formatPlain } from '../constants/money.js';
import { fromDbSum, toDb, toApi, rowToApi, rowsToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { parseListQuery, applySort, parseStatusList, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { reportScope, whereInScope, whereVisibleBranch } from '../services/reportAccess.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { linePack, packColumns, assertWholePacks } from '../services/productPacks.js';
import { assertOwnRecords } from '../services/ownRecords.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('purchaseOrders', { readAlso: ['goodsReceiving'] }));

/**
 * The order lines from the request: each needs a product, a quantity above
 * zero and a unit cost of zero or more (rounded to the pesewa, as goods
 * receipts and supplier invoices do). Throws a 400 otherwise: a missing unit
 * cost used to fail with a database error. With pack_id (one of the
 * product's packs, migration 044) the quantity and unit cost are per pack:
 * received_quantity is kept in the same pack.
 */
function readOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Supplier and at least one item are required');
  }
  return items.map((item) => {
    const quantity = parseNumber(item?.expected_quantity);
    const unitCost = parseNumber(item?.unit_cost);
    if (!item?.product_id || quantity === null || quantity <= 0 || unitCost === null || unitCost < 0) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Each item needs a product, a quantity above zero and a unit cost of zero or more');
    }
    // Unit cost in pesewas
    return { product_id: item.product_id, pack_id: item.pack_id || null, expected_quantity: quantity, unit_cost: toPesewas(unitCost) };
  });
}

/** An order line's row (inside the transaction: its pack is checked) */
async function orderItemRow(trx, poId, item) {
  const pack = await linePack(trx, item.product_id, item.pack_id);
  assertWholePacks(item.expected_quantity, pack, 'The quantity ordered');
  return {
    id: generateId(),
    po_id: poId,
    product_id: item.product_id,
    ...packColumns(pack),
    expected_quantity: item.expected_quantity,
    received_quantity: 0,
    unit_cost: toDb(item.unit_cost),
    status: 'pending',
    created_at: now()
  };
}

/** The estimated cost of the order, line by line to the pesewa, in pesewas */
function orderTotal(items) {
  return sum(items.map((item) => multiply(item.unit_cost, item.expected_quantity)));
}

// An order and its lines as the API sends them (cedis)
const orderToApi = (row) => rowToApi(row, MONEY_COLUMNS.purchase_orders);
const orderItemsToApi = (items) => rowsToApi(items, MONEY_COLUMNS.purchase_order_items);

const PO_STATUSES = ['draft', 'approved', 'sent', 'partial', 'received', 'closed', 'cancelled'];
const PO_SORTS = {
  created_at: { columns: ['po.created_at', 'po.id'], order: 'desc' },
  po_number: { columns: ['po.po_number', 'po.id'], order: 'desc' },
  expected_date: { columns: ["COALESCE(po.expected_date, '')", 'po.id'], order: 'asc' },
};

// GET /api/v1/purchase-orders - purchase orders of the user's branch
// (another branch of the organization for admins, as in reports), newest
// first. ?search= (PO number, supplier name), ?status= (one or a comma
// list), ?supplier_id=, ?period= or ?date_from=&date_to= (date created)
router.get('/', requirePermission('purchasing.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: PO_SORTS, defaultSort: 'created_at' });
    const scope = await reportScope(db, req, 'purchase orders');

    const query = db('purchase_orders as po')
      .join('suppliers as s', 'po.supplier_id', 's.id')
      .where('po.organization_id', req.organizationId);
    whereInScope(query, scope, 'po.branch_id');
    const statuses = parseStatusList(req.query.status, PO_STATUSES);
    if (statuses) query.whereIn('po.status', statuses);
    const supplierId = queryText(req.query.supplier_id);
    if (supplierId) query.where('po.supplier_id', supplierId);
    whereInWindow(query, 'po.created_at', parseDateWindow(req.query));
    whereSearch(query, ['po.po_number', 's.name'], list.search);

    const { count } = await query.clone().count('po.id as count').first();
    const orders = await applySort(query, PO_SORTS, list)
      .select(
        'po.*',
        's.name as supplier_name',
        db.raw('(SELECT COUNT(*) FROM purchase_order_items poi WHERE poi.po_id = po.id) AS items_count'),
        db.raw('(SELECT COALESCE(SUM(poi.expected_quantity), 0) FROM purchase_order_items poi WHERE poi.po_id = po.id) AS total_items_quantity')
      )
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(orders.map(orderToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/purchase-orders/statistics - Get PO statistics
router.get('/statistics', requirePermission('purchasing.view', 'reports.view_basic'), async (req, res, next) => {
  try {
    const { period = 'month' } = req.query;
    // The lists' branch: the user's own, another for users who see every branch
    const scope = await reportScope(db, req, 'purchase orders');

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

    const query = db('purchase_orders')
      .where('organization_id', scope.organizationId)
      .where('created_at', '>=', startDate.toISOString());
    whereInScope(query, scope, 'branch_id');

    const stats = await query.clone()
      .select(
        db.raw('COUNT(*) as total_orders'),
        db.raw('COALESCE(SUM(total_estimated_cost), 0) as total_value'),
        db.raw("COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft_count"),
        db.raw("COUNT(CASE WHEN status = 'approved' THEN 1 END) as approved_count"),
        db.raw("COUNT(CASE WHEN status = 'received' THEN 1 END) as received_count"),
        db.raw("COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_count")
      )
      .first();

    res.json(successResponse({
      totalOrders: parseInt(stats.total_orders) || 0,
      totalValue: toApi(fromDbSum(stats.total_value)),
      draftOrders: parseInt(stats.draft_count) || 0,
      pendingOrders: (parseInt(stats.draft_count) || 0) + (parseInt(stats.approved_count) || 0),
      receivedOrders: parseInt(stats.received_count) || 0,
      cancelledOrders: parseInt(stats.cancelled_count) || 0,
      period
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/purchase-orders/pending-receiving - Get POs pending goods receipt
router.get('/pending-receiving', requirePermission('purchasing.view', 'goods_receipts.manage'), async (req, res, next) => {
  try {
    // The lists' branch: the user's own (where goods are received), another
    // for users who see every branch
    const scope = await reportScope(db, req, 'purchase orders');

    // Build subquery for item counts
    const itemCountsSubquery = db('purchase_order_items')
      .select('po_id')
      .count('* as total_items')
      .select(db.raw("SUM(CASE WHEN received_quantity < expected_quantity THEN 1 ELSE 0 END) as pending_items"))
      .groupBy('po_id')
      .as('poi_agg');

    let query = db('purchase_orders as po')
      .join('suppliers as s', 'po.supplier_id', 's.id')
      .leftJoin(itemCountsSubquery, 'po.id', 'poi_agg.po_id')
      .where('po.organization_id', scope.organizationId)
      .whereIn('po.status', ['approved', 'sent', 'partial']);
    whereInScope(query, scope, 'po.branch_id');

    const orders = await query
      .select(
        'po.id',
        'po.po_number',
        'po.supplier_id',
        's.name as supplier_name',
        'po.expected_date',
        'po.total_estimated_cost',
        'po.status',
        'po.created_at',
        db.raw('COALESCE(poi_agg.pending_items, 0) as pending_items'),
        db.raw('COALESCE(poi_agg.total_items, 0) as total_items')
      )
      .orderBy('po.expected_date', 'asc');

    res.json(successResponse(orders.map(orderToApi)));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/purchase-orders/:id/items-for-receiving - Get PO items pending receiving
router.get('/:id/items-for-receiving', requirePermission('purchasing.view', 'goods_receipts.manage'), async (req, res, next) => {
  try {
    const order = await whereVisibleBranch(db('purchase_orders'), req, 'branch_id')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first();

    if (!order) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }

    // Get items with remaining quantities
    const items = await db('purchase_order_items as poi')
      .join('products as p', 'poi.product_id', 'p.id')
      .where('poi.po_id', order.id)
      .whereRaw('poi.received_quantity < poi.expected_quantity')
      .select(
        'poi.*',
        'p.name as product_name',
        'p.generic_name',
        'p.unit_of_measure',
        // In the line's own pack (pack_id, pack_name, pack_size)
        db.raw('(poi.expected_quantity - poi.received_quantity) as remaining_quantity')
      );

    res.json(successResponse(orderItemsToApi(items)));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/purchase-orders/:id
router.get('/:id', requirePermission('purchasing.view'), async (req, res, next) => {
  try {
    const order = await whereVisibleBranch(db('purchase_orders as po'), req, 'po.branch_id')
      .join('suppliers as s', 'po.supplier_id', 's.id')
      .where('po.id', req.params.id)
      .where('po.organization_id', req.organizationId)
      .select('po.*', 's.name as supplier_name')
      .first();

    if (!order) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }

    // Get items
    const items = await db('purchase_order_items as poi')
      .join('products as p', 'poi.product_id', 'p.id')
      .where('poi.po_id', order.id)
      .select('poi.*', 'p.name as product_name', 'p.generic_name', 'p.unit_of_measure');

    res.json(successResponse({ ...orderToApi(order), items: orderItemsToApi(items) }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/purchase-orders
router.post('/', requirePermission('purchasing.manage'), async (req, res, next) => {
  try {
    const { supplier_id, branch_id, expected_date, notes } = req.body;

    if (!supplier_id) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier and at least one item are required'));
    }
    const items = readOrderItems(req.body.items);
    const totalCost = orderTotal(items);
    // The pharmacy's own supplier and products only (services/ownRecords.js)
    await assertOwnRecords(db, 'supplier', supplier_id, req.organizationId);
    await assertOwnRecords(db, 'product', items.map((item) => item.product_id), req.organizationId);

    // The user's own branch; another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);

    // The order, its items and the audit entry are saved together, with a
    // number from the counter
    const order = await db.transaction(async (trx) => {
      const poNumber = await nextDocumentNumber(trx, 'purchase_order', req.organizationId, { branchId: targetBranch });

      const order = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: targetBranch,
        po_number: poNumber,
        supplier_id,
        status: 'draft',
        expected_date: expected_date || null,
        total_estimated_cost: toDb(totalCost),
        notes: notes || null,
        created_by: req.user.id,
        created_at: now(),
        updated_at: now()
      };

      await trx('purchase_orders').insert(order);

      // Insert items
      for (const item of items) {
        await trx('purchase_order_items').insert(await orderItemRow(trx, order.id, item));
      }

      // Audit log for PO creation
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: order.branch_id,
        entityType: 'purchase_order',
        entityId: order.id,
        action: 'create',
        description: `Created purchase order ${order.po_number} for ${formatPlain(totalCost)}`,
        // Audit entries keep cedis
        newValues: { po_number: order.po_number, supplier_id, total_estimated_cost: toApi(totalCost), items_count: items.length },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return order;
    });

    res.status(201).json(successResponse(orderToApi(order)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/purchase-orders/:id
router.put('/:id', requirePermission('purchasing.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { expected_date, notes } = req.body;
    const items = req.body.items === undefined || req.body.items === null ? null : readOrderItems(req.body.items);

    const existing = await db('purchase_orders')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }
    await assertBranchWritable(db, req, existing.branch_id, 'This purchase order belongs to another branch: change it there.');

    if (existing.status !== 'draft') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only edit draft orders'));
    }
    if (items) await assertOwnRecords(db, 'product', items.map((item) => item.product_id), req.organizationId);

    const updates = { updated_at: now() };
    if (expected_date !== undefined) updates.expected_date = expected_date;
    if (notes !== undefined) updates.notes = notes;

    // The lines and the total change together
    await db.transaction(async (trx) => {
      if (items) {
        updates.total_estimated_cost = toDb(orderTotal(items));
        await trx('purchase_order_items').where('po_id', id).delete();
        for (const item of items) {
          await trx('purchase_order_items').insert(await orderItemRow(trx, id, item));
        }
      }
      await trx('purchase_orders').where('id', id).update(updates);
    });

    const order = await db('purchase_orders').where('id', id).first();
    res.json(successResponse(orderToApi(order)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/purchase-orders/:id/approve
router.put('/:id/approve', requirePermission('purchasing.approve'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const order = await db('purchase_orders')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!order) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }
    await assertBranchWritable(db, req, order.branch_id, 'This purchase order belongs to another branch: change it there.');

    if (order.status !== 'draft') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only approve draft orders'));
    }

    await db('purchase_orders').where('id', id).update({
      status: 'approved',
      approved_by: req.user.id,
      approved_at: now(),
      updated_at: now()
    });

    // Audit log for PO approval
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: order.branch_id,
      entityType: 'purchase_order',
      entityId: id,
      action: 'approve',
      description: `Approved purchase order ${order.po_number}`,
      oldValues: { status: 'draft' },
      newValues: { status: 'approved' },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    const updated = await db('purchase_orders').where('id', id).first();
    res.json(successResponse(orderToApi(updated)));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/purchase-orders/:id/send - Mark PO as sent to supplier
router.put('/:id/send', requirePermission('purchasing.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const order = await db('purchase_orders')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!order) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }
    await assertBranchWritable(db, req, order.branch_id, 'This purchase order belongs to another branch: change it there.');

    if (order.status !== 'approved') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only send approved orders'));
    }

    await db('purchase_orders').where('id', id).update({
      status: 'sent',
      sent_at: now(),
      updated_at: now()
    });

    const updated = await db('purchase_orders').where('id', id).first();
    res.json(successResponse(orderToApi(updated)));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/purchase-orders/:id/cancel
router.put('/:id/cancel', requirePermission('purchasing.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const order = await db('purchase_orders')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!order) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }
    await assertBranchWritable(db, req, order.branch_id, 'This purchase order belongs to another branch: change it there.');

    if (['received', 'closed', 'cancelled'].includes(order.status)) {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Cannot cancel this order'));
    }

    await db('purchase_orders').where('id', id).update({
      status: 'cancelled',
      cancellation_reason: reason || null,
      cancelled_at: now(),
      cancelled_by: req.user.id,
      updated_at: now()
    });

    // Audit log for PO cancellation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: order.branch_id,
      entityType: 'purchase_order',
      entityId: id,
      action: 'cancel',
      description: `Cancelled purchase order ${order.po_number}`,
      oldValues: { status: order.status },
      newValues: { status: 'cancelled', reason },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    const updated = await db('purchase_orders').where('id', id).first();
    res.json(successResponse(orderToApi(updated)));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/purchase-orders/:id/close
router.put('/:id/close', requirePermission('purchasing.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const order = await db('purchase_orders')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!order) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Purchase order not found'));
    }
    await assertBranchWritable(db, req, order.branch_id, 'This purchase order belongs to another branch: change it there.');

    if (!['received', 'partial'].includes(order.status)) {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only close received/partial orders'));
    }

    await db('purchase_orders').where('id', id).update({
      status: 'closed',
      closed_at: now(),
      closed_by: req.user.id,
      updated_at: now()
    });

    const updated = await db('purchase_orders').where('id', id).first();
    res.json(successResponse(orderToApi(updated)));
  } catch (error) {
    next(error);
  }
});

export default router;
