import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, createAuditLog, handleRouteError } from '../utils/helpers.js';
import { fromDbSum, toDb, toApi, rowToApi, rowsToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';

// A supplier account as the API sends it (cedis)
const accountToApi = (row) => rowToApi(row, MONEY_COLUMNS.supplier_accounts);
// An empty account, as stored
const emptyAccount = () => ({ total_invoiced: toDb(0), total_paid: toDb(0), balance_due: toDb(0) });
import { parseListQuery, applySort, parseActiveFilter, whereSearch, queryText } from '../utils/listQuery.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('suppliers', { readsOpen: true }));

const SUPPLIER_SORTS = {
  name: { columns: ['name COLLATE NOCASE', 'id'], order: 'asc' },
  created_at: { columns: ['created_at', 'id'], order: 'desc' },
};

// GET /api/v1/suppliers - ?search= (name, contact person, phone, email),
// ?status=active|inactive|all (default all; or ?is_active=1|0)
router.get('/', async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: SUPPLIER_SORTS, defaultSort: 'name' });

    const query = db('suppliers').where('organization_id', req.organizationId);
    const active = parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    whereSearch(query, ['name', 'contact_person', 'phone', 'email'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const suppliers = await applySort(query, SUPPLIER_SORTS, list).limit(list.limit).offset(list.offset);

    res.json(paginatedResponse(suppliers, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

const ACCOUNT_SORTS = {
  balance_due: { columns: ['sa.balance_due', 'sa.id'], order: 'desc' },
  name: { columns: ['s.name COLLATE NOCASE', 'sa.id'], order: 'asc' },
};

// GET /api/v1/suppliers/summary - the Suppliers page cards, over every
// supplier of the organization (not only the page on screen): all, active,
// active with a phone or email, and added in the last 30 days. Before /:id.
router.get('/summary', async (req, res, next) => {
  try {
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const row = await db('suppliers')
      .where('organization_id', req.organizationId)
      .first(
        db.raw('COUNT(*) AS total'),
        db.raw('SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active'),
        db.raw(
          "SUM(CASE WHEN is_active = 1 AND (TRIM(COALESCE(phone, '')) <> '' OR TRIM(COALESCE(email, '')) <> '') THEN 1 ELSE 0 END) AS with_contact"
        ),
        db.raw('SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS added_this_month', [monthAgo])
      );
    res.json(successResponse({
      total: Number(row?.total) || 0,
      active: Number(row?.active) || 0,
      withContact: Number(row?.with_contact) || 0,
      addedThisMonth: Number(row?.added_this_month) || 0,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/suppliers/accounts - accounts payable of active suppliers, the
// largest balance first: { data, total, page, limit, summary }.
// ?search= (supplier name, contact person), ?has_balance=1
router.get('/accounts', async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: ACCOUNT_SORTS, defaultSort: 'balance_due' });
    const hasBalance = queryText(req.query.has_balance);

    const query = db('supplier_accounts as sa')
      .join('suppliers as s', 'sa.supplier_id', 's.id')
      .where('sa.organization_id', req.organizationId)
      .where('s.is_active', 1);
    whereSearch(query, ['s.name', 's.contact_person'], list.search);

    // Filter by those with outstanding balance
    if (hasBalance === '1' || hasBalance === 'true') {
      query.where('sa.balance_due', '>', 0);
    }

    const total = await query.clone().count('* as count').first();

    const accounts = await applySort(query, ACCOUNT_SORTS, list)
      .select(
        'sa.*',
        's.name as supplier_name',
        's.contact_person',
        's.phone',
        's.email',
        's.payment_terms'
      )
      .limit(list.limit)
      .offset(list.offset);

    // Calculate summary totals
    const totals = await db('supplier_accounts as sa')
      .join('suppliers as s', 'sa.supplier_id', 's.id')
      .where('sa.organization_id', req.organizationId)
      .where('s.is_active', 1)
      .select(
        db.raw('COALESCE(SUM(sa.total_invoiced), 0) as total_invoiced'),
        db.raw('COALESCE(SUM(sa.total_paid), 0) as total_paid'),
        db.raw('COALESCE(SUM(sa.balance_due), 0) as total_balance_due'),
        db.raw('COUNT(CASE WHEN sa.balance_due > 0 THEN 1 END) as suppliers_with_balance')
      )
      .first();

    res.json({
      ...paginatedResponse(accounts.map(accountToApi), Number(total.count) || 0, list.page, list.limit),
      summary: {
        total_invoiced: toApi(fromDbSum(totals.total_invoiced)),
        total_paid: toApi(fromDbSum(totals.total_paid)),
        total_balance_due: toApi(fromDbSum(totals.total_balance_due)),
        suppliers_with_balance: parseInt(totals.suppliers_with_balance) || 0,
      },
    });
  } catch (error) {
    handleRouteError(error, res, next);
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

    res.json(successResponse({ ...supplier, account: accountToApi(account) }));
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
      ...emptyAccount(),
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

// PUT /api/v1/suppliers/:id/toggle-status - Toggle supplier active status
router.put('/:id/toggle-status', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    const newStatus = existing.is_active === 1 ? 0 : 1;
    await db('suppliers').where('id', id).update({ is_active: newStatus, updated_at: now() });

    const supplier = await db('suppliers').where('id', id).first();

    res.json(successResponse(supplier));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id/stats - Get supplier statistics
router.get('/:id/stats', async (req, res, next) => {
  try {
    const { id } = req.params;

    const supplier = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    // Get purchase order stats
    const poStats = await db('purchase_orders')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId)
      .select(
        db.raw('COUNT(*) as total_orders'),
        db.raw("SUM(CASE WHEN status = 'received' OR status = 'closed' THEN total_estimated_cost ELSE 0 END) as total_spent"),
        db.raw("SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as draft_orders"),
        db.raw("SUM(CASE WHEN status = 'approved' OR status = 'sent' THEN 1 ELSE 0 END) as pending_orders"),
        db.raw("SUM(CASE WHEN status = 'received' OR status = 'closed' THEN 1 ELSE 0 END) as completed_orders"),
        db.raw("SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_orders")
      )
      .first();

    // Get goods receipt stats
    const grnStats = await db('goods_receipts')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId)
      .select(
        db.raw('COUNT(*) as total_receipts'),
        db.raw("SUM(CASE WHEN status = 'posted' THEN total_received_cost ELSE 0 END) as total_received_value"),
        db.raw("SUM(CASE WHEN status = 'posted' THEN 1 ELSE 0 END) as posted_receipts")
      )
      .first();

    // Get invoice stats
    const invoiceStats = await db('supplier_invoices')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId)
      .select(
        db.raw('COUNT(*) as total_invoices'),
        db.raw("SUM(CASE WHEN status IN ('posted', 'partial', 'paid') THEN total_amount ELSE 0 END) as total_invoiced"),
        db.raw("SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) as paid_invoices"),
        db.raw("SUM(CASE WHEN status IN ('posted', 'partial') THEN balance_due ELSE 0 END) as outstanding_balance")
      )
      .first();

    // Get account balance
    const account = await db('supplier_accounts')
      .where('supplier_id', id)
      .first();

    // Calculate average order value
    const avgOrderValue = poStats.completed_orders > 0
      ? (poStats.total_spent / poStats.completed_orders)
      : 0;

    res.json(successResponse({
      total_orders: parseInt(poStats.total_orders) || 0,
      total_spent: toApi(fromDbSum(poStats.total_spent)),
      draft_orders: parseInt(poStats.draft_orders) || 0,
      pending_orders: parseInt(poStats.pending_orders) || 0,
      completed_orders: parseInt(poStats.completed_orders) || 0,
      cancelled_orders: parseInt(poStats.cancelled_orders) || 0,
      avg_order_value: avgOrderValue,
      total_receipts: parseInt(grnStats.total_receipts) || 0,
      total_received_value: toApi(fromDbSum(grnStats.total_received_value)),
      posted_receipts: parseInt(grnStats.posted_receipts) || 0,
      total_invoices: parseInt(invoiceStats.total_invoices) || 0,
      total_invoiced: toApi(fromDbSum(invoiceStats.total_invoiced)),
      paid_invoices: parseInt(invoiceStats.paid_invoices) || 0,
      outstanding_balance: toApi(fromDbSum(invoiceStats.outstanding_balance)),
      account_balance: account ? toApi(fromDbSum(account.balance_due)) : 0,
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id/performance - Get supplier performance metrics
router.get('/:id/performance', async (req, res, next) => {
  try {
    const { id } = req.params;

    const supplier = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    // Get POs with expected dates to calculate on-time delivery
    const posWithDates = await db('purchase_orders')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId)
      .whereIn('status', ['received', 'closed', 'partial'])
      .select('id', 'expected_date', 'status', 'created_at');

    // Get corresponding GRNs to check delivery dates
    let onTimeCount = 0;
    let lateCount = 0;

    for (const po of posWithDates) {
      if (po.expected_date) {
        const grn = await db('goods_receipts')
          .where('po_id', po.id)
          .where('status', 'posted')
          .orderBy('received_date', 'asc')
          .first();

        if (grn) {
          const expectedDate = new Date(po.expected_date);
          const receivedDate = new Date(grn.received_date);
          if (receivedDate <= expectedDate) {
            onTimeCount++;
          } else {
            lateCount++;
          }
        }
      }
    }

    const totalDeliveries = onTimeCount + lateCount;
    const onTimeRate = totalDeliveries > 0 ? (onTimeCount / totalDeliveries) * 100 : 100;

    // Calculate order fulfillment rate (received qty vs ordered qty)
    const fulfillmentData = await db('purchase_order_items as poi')
      .join('purchase_orders as po', 'poi.po_id', 'po.id')
      .where('po.supplier_id', id)
      .where('po.organization_id', req.organizationId)
      .whereIn('po.status', ['received', 'closed', 'partial'])
      .select(
        db.raw('SUM(poi.expected_quantity) as total_ordered'),
        db.raw('SUM(poi.received_quantity) as total_received')
      )
      .first();

    const fulfillmentRate = fulfillmentData.total_ordered > 0
      ? (fulfillmentData.total_received / fulfillmentData.total_ordered) * 100
      : 100;

    // Get recent activity (last order, last delivery)
    const lastPO = await db('purchase_orders')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId)
      .orderBy('created_at', 'desc')
      .first();

    const lastGRN = await db('goods_receipts')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId)
      .where('status', 'posted')
      .orderBy('received_date', 'desc')
      .first();

    res.json(successResponse({
      on_time_delivery_rate: Math.round(onTimeRate * 100) / 100,
      on_time_deliveries: onTimeCount,
      late_deliveries: lateCount,
      total_deliveries: totalDeliveries,
      fulfillment_rate: Math.round(fulfillmentRate * 100) / 100,
      total_ordered_qty: parseFloat(fulfillmentData.total_ordered) || 0,
      total_received_qty: parseFloat(fulfillmentData.total_received) || 0,
      last_order_date: lastPO?.created_at || null,
      last_delivery_date: lastGRN?.received_date || null,
      supplier_since: supplier.created_at,
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id/purchase-orders - Get supplier's purchase orders
router.get('/:id/purchase-orders', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { page, limit, offset } = parseListQuery(req.query);
    const { status } = req.query;

    const supplier = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    let query = db('purchase_orders')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId);

    if (status) {
      query = query.where('status', status);
    }

    const total = await query.clone().count('* as count').first();
    const orders = await query
      .select('id', 'po_number', 'status', 'expected_date', 'total_estimated_cost', 'created_at')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .offset(offset);

    res.json(paginatedResponse(rowsToApi(orders, MONEY_COLUMNS.purchase_orders), Number(total.count) || 0, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id/goods-receipts - Get supplier's goods receipts
router.get('/:id/goods-receipts', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { page, limit, offset } = parseListQuery(req.query);
    const { status } = req.query;

    const supplier = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    let query = db('goods_receipts')
      .where('supplier_id', id)
      .where('organization_id', req.organizationId);

    if (status) {
      query = query.where('status', status);
    }

    const total = await query.clone().count('* as count').first();
    const receipts = await query
      .select('id', 'grn_number', 'po_id', 'status', 'received_date', 'total_received_cost', 'invoice_number', 'created_at')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .offset(offset);

    res.json(paginatedResponse(rowsToApi(receipts, MONEY_COLUMNS.goods_receipts), Number(total.count) || 0, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id/purchases - Get supplier's purchase/inventory history
router.get('/:id/purchases', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { page, limit, offset } = parseListQuery(req.query);

    const supplier = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    // Get inventory items received from this supplier via GRN
    const query = db('goods_receipt_items as gri')
      .join('goods_receipts as gr', 'gri.grn_id', 'gr.id')
      .join('products as p', 'gri.product_id', 'p.id')
      .where('gr.supplier_id', id)
      .where('gr.organization_id', req.organizationId)
      .where('gr.status', 'posted');

    const total = await query.clone().count('* as count').first();
    const purchases = await query
      .select(
        'gri.id',
        'p.name as product_name',
        'p.generic_name',
        'gri.batch_number',
        'gri.expiry_date',
        'gri.received_quantity',
        'gri.unit_cost',
        'gri.selling_price',
        'gr.grn_number',
        'gr.received_date',
        'gr.invoice_number'
      )
      .orderBy('gr.received_date', 'desc')
      .orderBy('gri.id', 'desc')
      .limit(limit)
      .offset(offset);

    res.json(paginatedResponse(rowsToApi(purchases, MONEY_COLUMNS.goods_receipt_items), Number(total.count) || 0, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/suppliers/:id/account - Get supplier account details
router.get('/:id/account', async (req, res, next) => {
  try {
    const { id } = req.params;

    const supplier = await db('suppliers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!supplier) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Supplier not found'));
    }

    const account = await db('supplier_accounts')
      .where('supplier_id', id)
      .first();

    if (!account) {
      // Create account if it doesn't exist
      const newAccount = {
        id: generateId(),
        organization_id: req.organizationId,
        supplier_id: id,
        ...emptyAccount(),
        created_at: now(),
        updated_at: now()
      };
      await db('supplier_accounts').insert(newAccount);
      return res.json(successResponse(accountToApi(newAccount)));
    }

    res.json(successResponse(accountToApi(account)));
  } catch (error) {
    next(error);
  }
});

export default router;
