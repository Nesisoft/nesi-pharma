import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { successResponse, ApiError, handleRouteError } from '../utils/helpers.js';
import { toPesewas, multiply, sum } from '../constants/money.js';
import { fromDbOr0, fromDbSum, toApi } from '../utils/moneyDb.js';
import { computeSessionCash } from '../services/cashSessions.js';
import { STOCK_STATUS, STOCK_STATUS_LABELS, REORDER_STATUSES } from '../constants/stockLevels.js';
import { reportScope, whereInScope, canSeeStockCost } from '../services/reportAccess.js';
import { productsToReorder, reorderQuantities } from '../services/stockLevels.js';
import { stockSettings } from '../services/stockSettings.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// ==================== EXPIRY ALERTS ====================
// Bands: expired, critical (within 7 days), warning (8-30 days), upcoming (31
// days to Settings > System "Expiring Soon (days)"; nothing when that is 30
// or less, since the first two bands always show)

async function upcomingHorizon(req) {
  const { expiryAlertDays } = await stockSettings(db, req.organizationId);
  return Math.max(expiryAlertDays, 30);
}

// GET /api/v1/alerts/expiry - Get expiring and expired items
router.get('/expiry', requireFeature('expiryAlerts'), requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    // Cost and value at cost only for users who may see stock at cost (null otherwise)
    const showCost = canSeeStockCost(req);
    const { range = 'all', include_zero_stock = 'false', search } = req.query;
    // The user's branch; another branch of the organization for admins only
    const scope = await reportScope(db, req, 'stock');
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

    whereInScope(query, scope, 'i.branch_id');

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
      // 31 days to the Upcoming horizon
      const thirtyOneDays = new Date();
      thirtyOneDays.setDate(thirtyOneDays.getDate() + 31);
      const horizon = new Date();
      horizon.setDate(horizon.getDate() + (await upcomingHorizon(req)));
      query = query.where('i.expiry_date', '>=', thirtyOneDays.toISOString().split('T')[0])
        .where('i.expiry_date', '<=', horizon.toISOString().split('T')[0]);
    } else if (range === 'all') {
      // Show only items expiring within the Upcoming horizon or already expired
      const horizon = new Date();
      horizon.setDate(horizon.getDate() + (await upcomingHorizon(req)));
      query = query.where('i.expiry_date', '<=', horizon.toISOString().split('T')[0]);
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

      const costPrice = fromDbOr0(item.cost_price);

      return {
        ...item,
        days_until_expiry: daysUntilExpiry,
        expiry_category,
        expiry_date_formatted: formatDate(item.expiry_date),
        total_value: showCost ? toApi(multiply(costPrice, parseFloat(item.quantity_in_stock || 0))) : null,
        cost_price: showCost ? toApi(costPrice) : null,
        selling_price: toApi(fromDbOr0(item.selling_price)),
        quantity_in_stock: parseFloat(item.quantity_in_stock || 0)
      };
    });

    res.json(successResponse(enrichedItems));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/alerts/expiry/summary - Get expiry summary stats
router.get('/expiry/summary', requireFeature('expiryAlerts'), requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    // The value at risk is stock at cost: null for users who may not see it
    const showCost = canSeeStockCost(req);
    // The user's branch; another branch of the organization for admins only
    const scope = await reportScope(db, req, 'stock');
    const today = new Date().toISOString().split('T')[0];

    let baseQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    whereInScope(baseQuery, scope, 'i.branch_id');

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

    // Upcoming: 31 days to the Upcoming horizon
    const upcomingDays = await upcomingHorizon(req);
    const horizon = new Date();
    horizon.setDate(horizon.getDate() + upcomingDays);
    const upcoming = await baseQuery.clone()
      .where('i.expiry_date', '>', thirtyDays.toISOString().split('T')[0])
      .where('i.expiry_date', '<=', horizon.toISOString().split('T')[0])
      .count('* as count')
      .sum('i.quantity_in_stock as units')
      .select(db.raw('SUM(i.quantity_in_stock * i.cost_price) as value'))
      .first();

    // Calculate totals
    const totalCount = (parseInt(expired.count) || 0) + (parseInt(critical.count) || 0) +
                       (parseInt(warning.count) || 0) + (parseInt(upcoming.count) || 0);
    const totalUnits = (parseFloat(expired.units) || 0) + (parseFloat(critical.units) || 0) +
                       (parseFloat(warning.units) || 0) + (parseFloat(upcoming.units) || 0);
    // Stock at cost, in pesewas until the answer
    const valueOf = (row) => fromDbSum(row.value);
    const money = (pesewas) => (showCost ? toApi(pesewas) : null);
    const totalValue = valueOf(expired) + valueOf(critical) + valueOf(warning) + valueOf(upcoming);

    const summary = {
      expired: {
        count: parseInt(expired.count) || 0,
        units: parseFloat(expired.units) || 0,
        value: money(valueOf(expired))
      },
      critical: {
        count: parseInt(critical.count) || 0,
        units: parseFloat(critical.units) || 0,
        value: money(valueOf(critical))
      },
      warning: {
        count: parseInt(warning.count) || 0,
        units: parseFloat(warning.units) || 0,
        value: money(valueOf(warning))
      },
      upcoming: {
        count: parseInt(upcoming.count) || 0,
        units: parseFloat(upcoming.units) || 0,
        value: money(valueOf(upcoming)),
        // Where the Upcoming band ends, in days from today
        days: upcomingDays
      },
      total: {
        count: totalCount,
        units: totalUnits,
        value: money(totalValue)
      }
    };

    res.json(successResponse(summary));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// ==================== STOCK ALERTS ====================
// Per product, on sellable stock (see services/stockLevels.js). Restock
// costs need reports.view_financial or inventory.view_cost_prices.

const STOCK_FILTERS = ['all', ...REORDER_STATUSES];

function stockAlertRow(level, showCost) {
  const { unitsNeeded, suggestedOrder } = reorderQuantities(level);
  return {
    id: level.productId,
    product_id: level.productId,
    product_name: level.name,
    product_generic: level.genericName,
    generic_name: level.genericName,
    barcode: level.barcode,
    current_stock: level.stock,
    expired_stock: level.expiredStock,
    reorder_level: level.reorderLevel,
    units_needed: unitsNeeded,
    suggested_order: suggestedOrder,
    batch_count: level.batchCount,
    stock_status: level.status,
    status: level.status,
    priority: STOCK_STATUS_LABELS[level.status],
    // level.unitCost is in pesewas
    unit_cost: showCost ? toApi(level.unitCost) : null,
    restock_cost: showCost ? toApi(multiply(level.unitCost, unitsNeeded)) : null,
    estimated_cost: showCost ? toApi(multiply(level.unitCost, suggestedOrder)) : null,
  };
}

// GET /api/v1/alerts/stock?status=all|out_of_stock|critical|low&search=
router.get('/stock', requireFeature('lowStockAlerts'), requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    const status = String(req.query.status || 'all');
    if (!STOCK_FILTERS.includes(status)) {
      throw new ApiError(400, 'VALIDATION_ERROR', `status must be one of: ${STOCK_FILTERS.join(', ')}`);
    }
    const scope = await reportScope(db, req);
    const showCost = canSeeStockCost(req);
    const levels = await productsToReorder(db, scope, { search: req.query.search });

    res.json(successResponse(
      levels
        .filter((level) => status === 'all' || level.status === status)
        .map((level) => stockAlertRow(level, showCost))
    ));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/alerts/stock/summary - products per status, with restock cost
router.get('/stock/summary', requirePermission('dashboard.view_analytics', 'inventory.view'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req);
    const showCost = canSeeStockCost(req);
    const rows = (await productsToReorder(db, scope)).map((level) => stockAlertRow(level, showCost));

    const tally = (list) => ({
      count: list.length,
      restock_cost: showCost ? toApi(sum(list.map((row) => toPesewas(row.restock_cost)))) : null,
    });
    res.json(successResponse({
      out_of_stock: tally(rows.filter((row) => row.stock_status === STOCK_STATUS.OUT_OF_STOCK)),
      critical: tally(rows.filter((row) => row.stock_status === STOCK_STATUS.CRITICAL)),
      low: tally(rows.filter((row) => row.stock_status === STOCK_STATUS.LOW)),
      total: tally(rows),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/alerts/stock/reorder-list - products to reorder, worst first
router.get('/stock/reorder-list', requireFeature('lowStockAlerts'), requirePermission('inventory.view'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req);
    const showCost = canSeeStockCost(req);
    res.json(successResponse((await productsToReorder(db, scope)).map((level) => stockAlertRow(level, showCost))));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// ==================== CASH SESSION ALERTS ====================

// Alert thresholds in hours: a number from 0 to a week, else the default
const MAX_ALERT_HOURS = 168;
function hoursParam(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const hours = Number(value);
  return Number.isFinite(hours) && hours >= 0 && hours <= MAX_ALERT_HOURS ? hours : fallback;
}

// The drawer figures are worked out (computeSessionCash) for at most this
// many alerts per request, the longest-open first: a till left open for
// months reads every sale of its branch since, and the app polls hourly
const MAX_ALERTS_WITH_FIGURES = 10;

// GET /api/v1/alerts/cash-session - Tills open for a long time
// Till users (pos.access) see only their own tills; cash_sessions.view_all
// sees every till of the branch and may ask for another branch of the
// organization (?branch_id=). Each alert carries the drawer's figures as
// cash-up works them out now (cash_sales, cash_refunds, transaction_count,
// refund_count, expected_balance); ?with_figures=false leaves them out
// (null), as the notification check does, since it doesn't show them.
router.get('/cash-session', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const viewAll = hasPermission(req, 'cash_sessions.view_all');
    const longHours = hoursParam(req.query.long_session_hours, 8);
    const criticalHours = hoursParam(req.query.critical_session_hours, 12);
    const withFigures = req.query.with_figures !== 'false' && req.query.with_figures !== '0';

    // The cash-session routes' rule: the user's own branch, or with view_all
    // another branch of the organization
    let branchFilter = req.branchId;
    const asked = req.query.branch_id ? String(req.query.branch_id) : null;
    if (asked && asked !== req.branchId && viewAll) {
      const branch = await db('branches').where({ id: asked, organization_id: req.organizationId }).first('id');
      if (!branch) {
        throw new ApiError(403, 'BRANCH_FORBIDDEN', 'That branch is not one of your pharmacy\'s branches.');
      }
      branchFilter = branch.id;
    }

    let query = db('cash_sessions as cs')
      .join('branches as b', 'cs.branch_id', 'b.id')
      .leftJoin('users as u', 'cs.user_id', 'u.id')
      .where('b.organization_id', req.organizationId)
      .where('cs.status', 'open');
    if (branchFilter) {
      query = query.where('cs.branch_id', branchFilter);
    }
    // Without view_all, only the user's own tills (as on the cash-up page)
    if (!viewAll) {
      query = query.where('cs.user_id', req.user.id);
    }

    // The stored cash_sales, cash_refunds and transaction_count are written
    // only at closing, so they are 0 for every open till: never read them here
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
        'cs.opening_balance'
      )
      .orderBy('cs.opened_at', 'asc');

    const now = new Date();
    const alerts = [];
    let figuresLeftOut = 0;

    for (const session of sessions) {
      const hoursOpen = (now - new Date(session.opened_at)) / (1000 * 60 * 60);

      let severity = null;
      if (hoursOpen >= criticalHours) {
        severity = 'critical';
      } else if (hoursOpen >= longHours) {
        severity = 'warning';
      }
      if (!severity) continue;

      let figures = null;
      if (withFigures && alerts.length < MAX_ALERTS_WITH_FIGURES) {
        figures = await computeSessionCash(db, session);
      } else if (withFigures) {
        figuresLeftOut += 1;
      }

      alerts.push({
        ...session,
        opening_balance: toApi(fromDbOr0(session.opening_balance)),
        cash_sales: figures ? toApi(figures.cashSales) : null,
        cash_refunds: figures ? toApi(figures.cashRefunds) : null,
        transaction_count: figures ? figures.transactionCount : null,
        refund_count: figures ? figures.refundCount : null,
        expected_balance: figures ? toApi(figures.expectedBalance) : null,
        hours_open: Math.round(hoursOpen * 10) / 10,
        severity,
        message: severity === 'critical'
          ? `Cash session has been open for ${Math.round(hoursOpen)} hours - requires immediate attention`
          : `Cash session has been open for ${Math.round(hoursOpen)} hours - consider closing soon`
      });
    }

    const summary = {
      total_open_sessions: sessions.length,
      warning_count: alerts.filter(a => a.severity === 'warning').length,
      critical_count: alerts.filter(a => a.severity === 'critical').length,
      // Alerts sent without figures because of MAX_ALERTS_WITH_FIGURES
      figures_left_out: figuresLeftOut,
      scope: viewAll ? 'branch' : 'own',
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
    handleRouteError(error, res, next);
  }
});

export default router;
