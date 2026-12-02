import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, createAuditLog, handleRouteError } from '../utils/helpers.js';
import { roundHalfAwayFromZero } from '../constants/money.js';
import { fromDbSum, toDb, toApi, rowToApi, rowsToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';

// What a customer has spent: their counted sales in the organization, net
// of refunds, worked out when read (as GET /:id/stats does). The stored
// customers.total_purchases is no longer kept up to date (1.3.0): it was
// never reduced by refunds.
function spentColumn(req) {
  const sales = db('sales as s')
    .whereRaw('s.customer_id = customers.id')
    .whereIn('s.branch_id', function organizationBranches() {
      this.select('id').from('branches').where('organization_id', req.organizationId);
    })
    .select(db.raw('COALESCE(SUM(s.total_amount - COALESCE(s.refund_total, 0)), 0)'));
  whereCounted(sales, 's.status');
  return sales.as('spent');
}

// A customer's allergies or medical conditions (migration 037): free text,
// at most this long; empty means none recorded
const MAX_HEALTH_TEXT_LENGTH = 1000;
function readHealthText(value, label) {
  if (value === undefined || value === null) return { value: null };
  if (typeof value !== 'string') return { error: `${label} must be text` };
  const text = value.trim();
  if (text.length > MAX_HEALTH_TEXT_LENGTH) return { error: `${label} can be at most ${MAX_HEALTH_TEXT_LENGTH} characters` };
  return { value: text || null };
}
const readAllergies = (value) => readHealthText(value, 'Allergies');
const readConditions = (value) => readHealthText(value, 'Medical conditions');

// A customer row (with spentColumn and creditBalanceColumn) as the API
// sends it (cedis): store_credit is their store credit balance
function customerToApi({ spent, store_credit, ...row }) {
  return {
    ...rowToApi(row, MONEY_COLUMNS.customers),
    total_purchases: toApi(fromDbSum(spent)),
    store_credit: toApi(fromDbSum(store_credit)),
  };
}

// One customer of the organization, with what they have spent
function findCustomer(req, id) {
  return db('customers')
    .where('id', id)
    .where('organization_id', req.organizationId)
    .select('customers.*', spentColumn(req), creditBalanceColumn(db))
    .first();
}
import { nocase, parseListQuery, applySort, parseActiveFilter, whereSearch } from '../utils/listQuery.js';
import { whereCounted } from '../services/salesMetrics.js';
import { creditBalanceColumn, creditHistory } from '../services/storeCredit.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('customers'));

const CUSTOMER_SORTS = {
  name: { columns: [nocase('full_name'), 'id'], order: 'asc' },
  created_at: { columns: ['created_at', 'id'], order: 'desc' },
  loyalty_points: { columns: ['loyalty_points', 'id'], order: 'desc' },
  total_purchases: { columns: ['spent', 'id'], order: 'desc' },
};

// GET /api/v1/customers - ?search= (name, phone, email),
// ?status=active|inactive|all (default all; or ?is_active=1|0),
// ?sort=name|created_at|loyalty_points|total_purchases (sort_by also read)
router.get('/', requirePermission('customers.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: CUSTOMER_SORTS, defaultSort: 'name' });

    const query = db('customers').where('organization_id', req.organizationId);
    const active = parseActiveFilter(req.query);
    if (active !== null) query.where('is_active', active);
    whereSearch(query, ['full_name', 'phone', 'email'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const customers = await applySort(query, CUSTOMER_SORTS, list).select('customers.*', spentColumn(req), creditBalanceColumn(db)).limit(list.limit).offset(list.offset);

    res.json(paginatedResponse(customers.map(customerToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/customers/summary - the Customers page cards, over every
// active customer (not only the page on screen): how many, how many joined
// in the last 7 days, their average loyalty points. Before /:id.
router.get('/summary', requirePermission('customers.view'), async (req, res, next) => {
  try {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const row = await db('customers')
      .where({ organization_id: req.organizationId, is_active: 1 })
      .first(
        db.raw('COUNT(*) AS total'),
        db.raw('SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new_this_week', [weekAgo]),
        db.raw('COALESCE(AVG(loyalty_points), 0) AS average_loyalty')
      );
    res.json(successResponse({
      total: Number(row?.total) || 0,
      newThisWeek: Number(row?.new_this_week) || 0,
      averageLoyaltyPoints: Math.round(Number(row?.average_loyalty) || 0),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// The customer's sales a user may see: admins every branch of the
// organization, others their own branch (as in reports)
function customerSales(req, customerId) {
  const query = db('sales as s').where('s.customer_id', customerId);
  if (req.branchId && req.user.role !== 'admin') {
    query.where('s.branch_id', req.branchId);
  } else {
    query.whereIn('s.branch_id', function organizationBranches() {
      this.select('id').from('branches').where('organization_id', req.organizationId);
    });
  }
  return query;
}

// GET /api/v1/customers/:id
router.get('/:id', requirePermission('customers.view'), async (req, res, next) => {
  try {
    const customer = await findCustomer(req, req.params.id);

    if (!customer) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    res.json(successResponse(customerToApi(customer)));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/customers/:id/credit - the customer's store credit:
// { balance, entries } with the newest 50 entries (refunds that added
// credit, sales that spent it). Everyone who can see customers may see it,
// so the till can show what a customer has.
router.get('/:id/credit', requirePermission('customers.view'), async (req, res, next) => {
  try {
    const customer = await db('customers')
      .where('id', req.params.id)
      .where('organization_id', req.organizationId)
      .first('id');
    if (!customer) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }
    const { balance, entries } = await creditHistory(db, customer.id);
    res.json(successResponse({
      balance: toApi(balance),
      entries: entries.map((entry) => ({ ...entry, amount: toApi(entry.amount) })),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/customers
router.post('/', requirePermission('customers.create'), async (req, res, next) => {
  try {
    const { full_name, phone, email, address, date_of_birth, gender, notes } = req.body;

    if (!full_name) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Customer name is required'));
    }
    const allergies = readAllergies(req.body.allergies);
    if (allergies.error) return res.status(400).json(errorResponse('VALIDATION_ERROR', allergies.error));
    const conditions = readConditions(req.body.medical_conditions);
    if (conditions.error) return res.status(400).json(errorResponse('VALIDATION_ERROR', conditions.error));

    const customer = {
      id: generateId(),
      organization_id: req.organizationId,
      full_name,
      phone: phone || null,
      email: email?.toLowerCase() || null,
      address: address || null,
      date_of_birth: date_of_birth || null,
      gender: gender || null,
      notes: notes || null,
      allergies: allergies.value,
      medical_conditions: conditions.value,
      loyalty_points: 0,
      total_purchases: toDb(0),
      is_active: 1,
      created_at: now(),
      updated_at: now()
    };

    await db('customers').insert(customer);
    customer.spent = 0;

    // Audit log for customer creation
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'customer',
      entityId: customer.id,
      action: 'create',
      description: `Created customer ${customer.full_name}`,
      newValues: { full_name: customer.full_name, phone: customer.phone },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(customerToApi(customer)));
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/customers/:id
router.put('/:id', requirePermission('customers.edit'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { full_name, phone, email, address, date_of_birth, gender, notes, is_active } = req.body;

    const existing = await db('customers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    const updates = { updated_at: now() };
    if (full_name !== undefined) updates.full_name = full_name;
    if (phone !== undefined) updates.phone = phone;
    if (email !== undefined) updates.email = email?.toLowerCase();
    if (address !== undefined) updates.address = address;
    if (date_of_birth !== undefined) updates.date_of_birth = date_of_birth;
    if (gender !== undefined) updates.gender = gender;
    if (notes !== undefined) updates.notes = notes;
    if (is_active !== undefined) updates.is_active = is_active ? 1 : 0;
    if (req.body.allergies !== undefined) {
      const allergies = readAllergies(req.body.allergies);
      if (allergies.error) return res.status(400).json(errorResponse('VALIDATION_ERROR', allergies.error));
      updates.allergies = allergies.value;
    }
    if (req.body.medical_conditions !== undefined) {
      const conditions = readConditions(req.body.medical_conditions);
      if (conditions.error) return res.status(400).json(errorResponse('VALIDATION_ERROR', conditions.error));
      updates.medical_conditions = conditions.value;
    }

    await db('customers').where('id', id).update(updates);

    // Who changed a customer's allergies or conditions, and when (not what:
    // medical details stay out of the audit trail)
    const changed = ['allergies', 'medical_conditions'].filter(
      (column) => column in updates && (updates[column] || null) !== (existing[column] || null)
    );
    if (changed.length > 0) {
      await createAuditLog(db, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: req.branchId,
        entityType: 'customer',
        entityId: id,
        action: 'health_details_update',
        description: `${changed.map((column) => (column === 'allergies' ? 'Allergies' : 'Medical conditions')).join(' and ')} changed for ${existing.full_name}`,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });
    }

    const customer = await findCustomer(req, id);

    res.json(successResponse(customerToApi(customer)));
  } catch (error) {
    next(error);
  }
});

const PURCHASE_SORTS = {
  sale_date: { columns: ['s.sale_date', 's.rowid'], order: 'desc' },
};

// GET /api/v1/customers/:id/purchases - the customer's sales, newest first,
// with their items (every status; refunds show in status and refund_total)
router.get('/:id/purchases', requirePermission('customers.view_purchase_history'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const list = parseListQuery(req.query, { sorts: PURCHASE_SORTS, defaultSort: 'sale_date' });

    // Verify customer belongs to organization
    const customer = await db('customers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!customer) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    const query = customerSales(req, id);
    const { count } = await query.clone().count('* as count').first();
    const sales = await applySort(query, PURCHASE_SORTS, list).select('s.*').limit(list.limit).offset(list.offset);

    // The items of the page's sales, in one query
    const items = await db('sale_items as si')
      .join('products as p', 'si.product_id', 'p.id')
      .whereIn('si.sale_id', sales.map((sale) => sale.id))
      .select('si.*', 'p.name as product_name');
    const itemsBySale = new Map(sales.map((sale) => [sale.id, []]));
    for (const item of items) itemsBySale.get(item.sale_id)?.push(item);

    const salesWithItems = sales.map((sale) => ({
      ...rowToApi(sale, MONEY_COLUMNS.sales),
      items: rowsToApi(itemsBySale.get(sale.id), MONEY_COLUMNS.sale_items),
    }));
    res.json(paginatedResponse(salesWithItems, Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/customers/:id/stats - what the customer has spent, by the
// reports rules: counted sales (completed, partly or fully refunded), net of
// their refunds
router.get('/:id/stats', requirePermission('customers.view_purchase_history'), async (req, res, next) => {
  try {
    const { id } = req.params;

    // Verify customer belongs to organization
    const customer = await db('customers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!customer) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    const stats = await whereCounted(customerSales(req, id), 's.status')
      .select(
        db.raw('COUNT(*) as total_transactions'),
        db.raw('COALESCE(SUM(s.total_amount), 0) as total_sales'),
        db.raw('COALESCE(SUM(COALESCE(s.refund_total, 0)), 0) as total_refunds'),
        db.raw('MAX(s.sale_date) as last_purchase')
      )
      .first();

    const transactions = parseInt(stats.total_transactions) || 0;
    // In pesewas until the answer
    const totalSpent = roundHalfAwayFromZero(fromDbSum(stats.total_sales) - fromDbSum(stats.total_refunds)) || 0;
    res.json(successResponse({
      totalSpent: toApi(totalSpent),
      totalTransactions: transactions,
      averageTransaction: transactions > 0 ? toApi(totalSpent / transactions) : 0,
      lastPurchase: stats.last_purchase || null
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// DELETE /api/v1/customers/:id (soft delete)
router.delete('/:id', requirePermission('customers.delete'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const existing = await db('customers')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!existing) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Customer not found'));
    }

    await db('customers').where('id', id).update({ is_active: 0, updated_at: now() });

    res.json(successResponse({ message: 'Customer deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

export default router;
