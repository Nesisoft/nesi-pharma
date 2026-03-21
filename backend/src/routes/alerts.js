import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, errorResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// ==================== EXPIRY ALERTS ====================

// GET /api/v1/alerts/expiry - Get expiring and expired items
router.get('/expiry', requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    const { range = 'all', include_zero_stock = 'false', branch_id, search } = req.query;
    const branchFilter = branch_id || req.branchId;
    const includeZeroStock = include_zero_stock === 'true';

    const today = new Date().toISOString().split('T')[0];

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereNotNull('i.expiry_date');

    if (!includeZeroStock) {
      query = query.where('i.quantity_in_stock', '>', 0);
    }

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    // Search filter
    if (search) {
      query = query.where(function() {
        this.where('p.name', 'like', `%${search}%`)
          .orWhere('p.generic_name', 'like', `%${search}%`)
          .orWhere('i.batch_number', 'like', `%${search}%`);
      });
    }

    // Filter by range - aligned with frontend expectations
    if (range === 'expired') {
      query = query.where('i.expiry_date', '<', today);
    } else if (range === 'critical') {
      // Within 7 days
      const sevenDays = new Date();
      sevenDays.setDate(sevenDays.getDate() + 7);
      query = query.where('i.expiry_date', '>=', today)
        .where('i.expiry_date', '<=', sevenDays.toISOString().split('T')[0]);
    } else if (range === 'warning') {
      // 8-30 days
      const eightDays = new Date();
      eightDays.setDate(eightDays.getDate() + 8);
      const thirtyDays = new Date();
      thirtyDays.setDate(thirtyDays.getDate() + 30);
      query = query.where('i.expiry_date', '>=', eightDays.toISOString().split('T')[0])
        .where('i.expiry_date', '<=', thirtyDays.toISOString().split('T')[0]);
    } else if (range === 'upcoming') {
      // 31-90 days
      const thirtyOneDays = new Date();
      thirtyOneDays.setDate(thirtyOneDays.getDate() + 31);
      const ninetyDays = new Date();
      ninetyDays.setDate(ninetyDays.getDate() + 90);
      query = query.where('i.expiry_date', '>=', thirtyOneDays.toISOString().split('T')[0])
        .where('i.expiry_date', '<=', ninetyDays.toISOString().split('T')[0]);
    } else if (range === 'all') {
      // Show only items expiring within 90 days or already expired
      const ninetyDays = new Date();
      ninetyDays.setDate(ninetyDays.getDate() + 90);
      query = query.where('i.expiry_date', '<=', ninetyDays.toISOString().split('T')[0]);
    }

    const items = await query
      .select(
        'i.id',
        'i.product_id',
        'p.name as product_name',
        'p.generic_name as product_generic',
        'i.batch_number',
        'i.quantity_in_stock',
        'i.cost_price',
        'i.selling_price',
        'i.expiry_date'
      )
      .orderBy('i.expiry_date', 'asc');

    // Format date helper
    const formatDate = (dateStr) => {
      const date = new Date(dateStr);
      return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    };

    // Calculate status for each item - aligned with frontend expectations
    const enrichedItems = items.map(item => {
      const expiryDate = new Date(item.expiry_date);
      const todayDate = new Date(today);
      const daysUntilExpiry = Math.floor((expiryDate - todayDate) / (1000 * 60 * 60 * 24));

      // Determine expiry category (aligned with frontend EXPIRY_RANGES)
      let expiry_category = 'upcoming';
      if (daysUntilExpiry < 0) {
        expiry_category = 'expired';
      } else if (daysUntilExpiry <= 7) {
        expiry_category = 'critical';
      } else if (daysUntilExpiry <= 30) {
        expiry_category = 'warning';
      }

      const total_value = parseFloat(item.quantity_in_stock || 0) * parseFloat(item.cost_price || 0);

      return {
        ...item,
        days_until_expiry: daysUntilExpiry,
        expiry_category,
        expiry_date_formatted: formatDate(item.expiry_date),
        total_value: parseFloat(total_value.toFixed(2)),
        cost_price: parseFloat(item.cost_price || 0),
        selling_price: parseFloat(item.selling_price || 0),
        quantity_in_stock: parseFloat(item.quantity_in_stock || 0)
      };
    });

    res.json(successResponse(enrichedItems));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/expiry/summary - Get expiry summary stats
router.get('/expiry/summary', requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const today = new Date().toISOString().split('T')[0];

    let baseQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    if (branchFilter) {
      baseQuery = baseQuery.where('i.branch_id', branchFilter);
    }

    // Get counts for different categories - aligned with frontend (expired, critical 7 days, warning 30 days, upcoming 90 days)
    const expired = await baseQuery.clone()
      .where('i.expiry_date', '<', today)
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    // Critical: within 7 days
    const sevenDays = new Date();
    sevenDays.setDate(sevenDays.getDate() + 7);
    const critical = await baseQuery.clone()
      .where('i.expiry_date', '>=', today)
      .where('i.expiry_date', '<=', sevenDays.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    // Warning: 8-30 days
    const thirtyDays = new Date();
    thirtyDays.setDate(thirtyDays.getDate() + 30);
    const warning = await baseQuery.clone()
      .where('i.expiry_date', '>', sevenDays.toISOString().split('T')[0])
      .where('i.expiry_date', '<=', thirtyDays.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    // Upcoming: 31-90 days
    const ninetyDays = new Date();
    ninetyDays.setDate(ninetyDays.getDate() + 90);
    const upcoming = await baseQuery.clone()
      .where('i.expiry_date', '>', thirtyDays.toISOString().split('T')[0])
      .where('i.expiry_date', '<=', ninetyDays.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    // Calculate totals
    const totalCount = (parseInt(expired.count) || 0) + (parseInt(critical.count) || 0) +
                       (parseInt(warning.count) || 0) + (parseInt(upcoming.count) || 0);
    const totalUnits = (parseFloat(expired.units) || 0) + (parseFloat(critical.units) || 0) +
                       (parseFloat(warning.units) || 0) + (parseFloat(upcoming.units) || 0);
    const totalValue = (parseFloat(expired.value) || 0) + (parseFloat(critical.value) || 0) +
                       (parseFloat(warning.value) || 0) + (parseFloat(upcoming.value) || 0);

    const summary = {
      expired: {
        count: parseInt(expired.count) || 0,
        units: parseFloat(expired.units) || 0,
        value: parseFloat(expired.value) || 0
      },
      critical: {
        count: parseInt(critical.count) || 0,
        units: parseFloat(critical.units) || 0,
        value: parseFloat(critical.value) || 0
      },
      warning: {
        count: parseInt(warning.count) || 0,
        units: parseFloat(warning.units) || 0,
        value: parseFloat(warning.value) || 0
      },
      upcoming: {
        count: parseInt(upcoming.count) || 0,
        units: parseFloat(upcoming.units) || 0,
        value: parseFloat(upcoming.value) || 0
      },
      total: {
        count: totalCount,
        units: totalUnits,
        value: totalValue
      }
    };

    res.json(successResponse(summary));
  } catch (error) {
    next(error);
  }
});

// ==================== STOCK ALERTS ====================

// GET /api/v1/alerts/stock - Get low stock items
router.get('/stock', requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    const { status = 'all', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    // Filter by status
    if (status === 'out_of_stock') {
      query = query.where('i.quantity_in_stock', '<=', 0);
    } else if (status === 'critical') {
      query = query.where('i.quantity_in_stock', '>', 0)
        .whereRaw('i.quantity_in_stock <= p.reorder_level * 0.5');
    } else if (status === 'low') {
      query = query.whereRaw('i.quantity_in_stock > p.reorder_level * 0.5')
        .whereRaw('i.quantity_in_stock <= p.reorder_level');
    } else if (status === 'all') {
      // Show all items at or below reorder level
      query = query.whereRaw('i.quantity_in_stock <= p.reorder_level');
    }

    const items = await query
      .select(
        'i.id',
        'i.product_id',
        'p.name as product_name',
        'p.generic_name',
        'i.batch_number',
        'i.quantity_in_stock as current_stock',
        'p.reorder_level',
        'i.cost_price',
        'i.selling_price'
      )
      .orderBy('i.quantity_in_stock', 'asc');

    // Calculate status for each item
    const enrichedItems = items.map(item => {
      const reorderLevel = item.reorder_level || 10;
      let itemStatus = 'ok';

      if (item.current_stock <= 0) {
        itemStatus = 'out_of_stock';
      } else if (item.current_stock <= reorderLevel * 0.5) {
        itemStatus = 'critical';
      } else if (item.current_stock <= reorderLevel) {
        itemStatus = 'low';
      }

      return {
        ...item,
        status: itemStatus,
        shortage: Math.max(0, reorderLevel - item.current_stock),
        suggested_order: Math.max(reorderLevel * 2, 10)
      };
    });

    res.json(successResponse(enrichedItems));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/stock/summary - Get stock alert summary
router.get('/stock/summary', requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let baseQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branchFilter) {
      baseQuery = baseQuery.where('i.branch_id', branchFilter);
    }

    const outOfStock = await baseQuery.clone()
      .where('i.quantity_in_stock', '<=', 0)
      .count('* as count')
      .first();

    const critical = await baseQuery.clone()
      .where('i.quantity_in_stock', '>', 0)
      .whereRaw('i.quantity_in_stock <= p.reorder_level * 0.5')
      .count('* as count')
      .first();

    const low = await baseQuery.clone()
      .whereRaw('i.quantity_in_stock > p.reorder_level * 0.5')
      .whereRaw('i.quantity_in_stock <= p.reorder_level')
      .count('* as count')
      .first();

    const total = await baseQuery.clone()
      .count('* as count')
      .first();

    const summary = {
      out_of_stock: parseInt(outOfStock.count) || 0,
      critical: parseInt(critical.count) || 0,
      low: parseInt(low.count) || 0,
      total_items: parseInt(total.count) || 0,
      total_alerts: (parseInt(outOfStock.count) || 0) + (parseInt(critical.count) || 0) + (parseInt(low.count) || 0)
    };

    res.json(successResponse(summary));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/alerts/stock/reorder-list - Get items that need to be reordered
router.get('/stock/reorder-list', requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereRaw('i.quantity_in_stock <= p.reorder_level');

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const items = await query
      .select(
        'p.id as product_id',
        'p.name as product_name',
        'p.generic_name',
        'p.barcode',
        db.raw('SUM(i.quantity_in_stock) as total_stock'),
        'p.reorder_level'
      )
      .groupBy('p.id', 'p.name', 'p.generic_name', 'p.barcode', 'p.reorder_level')
      .orderBy('total_stock', 'asc');

    const enrichedItems = items.map(item => ({
      ...item,
      total_stock: parseFloat(item.total_stock) || 0,
      shortage: Math.max(0, (item.reorder_level || 10) - (parseFloat(item.total_stock) || 0)),
      suggested_order_quantity: Math.max((item.reorder_level || 10) * 2, 10)
    }));

    res.json(successResponse(enrichedItems));
  } catch (error) {
    next(error);
  }
});

// ==================== CASH SESSION ALERTS ====================

// GET /api/v1/alerts/cash-session - Get long-running cash session alerts
router.get('/cash-session', requirePermission('reports.view_financial'), async (req, res, next) => {
  try {
    const {
      long_session_hours = 8,
      critical_session_hours = 12,
      branch_id
    } = req.query;

    const branchFilter = branch_id || req.branchId;
    const longHours = parseFloat(long_session_hours) || 8;
    const criticalHours = parseFloat(critical_session_hours) || 12;

    // Get all open cash sessions for this organization
    let query = db('cash_sessions as cs')
      .join('branches as b', 'cs.branch_id', 'b.id')
      .leftJoin('users as u', 'cs.user_id', 'u.id')
      .where('b.organization_id', req.organizationId)
      .where('cs.status', 'open');

    if (branchFilter) {
      query = query.where('cs.branch_id', branchFilter);
    }

    const sessions = await query
      .select(
        'cs.id',
        'cs.session_number',
        'cs.branch_id',
        'b.name as branch_name',
        'cs.user_id',
        'u.full_name as user_name',
        'u.username',
        'cs.opened_at',
        'cs.opening_balance',
        'cs.cash_sales',
        'cs.cash_refunds',
        'cs.transaction_count'
      )
      .orderBy('cs.opened_at', 'asc');

    const now = new Date();
    const alerts = [];

    sessions.forEach(session => {
      const openedAt = new Date(session.opened_at);
      const hoursOpen = (now - openedAt) / (1000 * 60 * 60);

      let severity = null;
      if (hoursOpen >= criticalHours) {
        severity = 'critical';
      } else if (hoursOpen >= longHours) {
        severity = 'warning';
      }

      if (severity) {
        alerts.push({
          ...session,
          hours_open: Math.round(hoursOpen * 10) / 10,
          severity,
          message: severity === 'critical'
            ? `Cash session has been open for ${Math.round(hoursOpen)} hours - requires immediate attention`
            : `Cash session has been open for ${Math.round(hoursOpen)} hours - consider closing soon`
        });
      }
    });

    // Summary stats
    const summary = {
      total_open_sessions: sessions.length,
      warning_count: alerts.filter(a => a.severity === 'warning').length,
      critical_count: alerts.filter(a => a.severity === 'critical').length,
      thresholds: {
        warning_hours: longHours,
        critical_hours: criticalHours
      }
    };

    res.json(successResponse({
      alerts,
      summary
    }));
  } catch (error) {
    next(error);
  }
});

export default router;
