import express from 'express';
import db, { isCloudServer } from '../config/database.js';
import { currentPharmacy } from '../db/requestDatabase.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
// Each report needs the plan feature of the tab (or Dashboard part) that shows
// it (middleware/features.js); dashboard-stats needs none
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { successResponse, handleRouteError, today as localToday, ApiError } from '../utils/helpers.js';
import { roundHalfAwayFromZero } from '../constants/money.js';
import { fromDbOr0, fromDbSum, toApi, rowsToApi, moneyToApi } from '../utils/moneyDb.js';
import { STOCK_STATUS, needsReorder } from '../constants/stockLevels.js';
import {
  PERIOD_LABELS,
  localPeriod,
  lastDays,
  previousWindow,
  sameWindowLastYear,
  windowDates,
  addDays,
  localDateKey,
  intParam,
} from '../services/reportPeriods.js';
import { reportScope, whereInScope, canSeeFinancial, canSeeStockCost, omit } from '../services/reportAccess.js';
import {
  whereCounted,
  salesTotals,
  productFigures,
  categoryFigures,
  categorySaleCounts,
  figureLine,
  paymentBreakdown,
  dailyTrend,
  salesByHour,
  growth,
  margin,
  roundQuantity,
  TOTALS_MONEY,
  LINE_MONEY,
  HOUR_MONEY,
  paymentsToApi,
} from '../services/salesMetrics.js';
import { productStockLevels, byUrgency, SELLABLE_BATCH, EXPIRED_BATCH } from '../services/stockLevels.js';
import { stockSettings } from '../services/stockSettings.js';
import { branchesReport } from '../services/branchesReport.js';
import { branchPcList } from '../services/branchJoin.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// Answer with the handler's result; ApiErrors become error responses
const handle = (handler) => async (req, res, next) => {
  try {
    res.json(successResponse(await handler(req)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
};

// Sales cost, profit and margin fields, left out without reports.view_financial
const FINANCIAL_FIELDS = ['cost', 'profit', 'profitMargin', 'totalCost', 'grossProfit'];

const financialOnly = (req, object) => (canSeeFinancial(req) ? object : omit(object, FINANCIAL_FIELDS));

// The branch a report covers: the user's own, another (?branch_id=) or every
// branch together (?branch_id=all), for admins and reports.view_all_branches
// (services/reportAccess.js; the cloud's Dashboard and Reports pick it)
const reportsScope = (req) => reportScope(db, req, 'reports', { allBranches: true });

const periodWindow = (period, fallback) => localPeriod(period === undefined || period === '' ? fallback : String(period));

// Money is worked out in pesewas (salesMetrics, utils/moneyDb.js) and sent
// in cedis: toApi / moneyToApi where each answer is built
const round = (pesewas) => roundHalfAwayFromZero(pesewas) || 0;
// The sum of a money column times a quantity over rows, in pesewas
const sumOf = (rows, quantity, price) => rows.reduce((sum, row) => sum + (Number(row[quantity]) || 0) * fromDbOr0(row[price]), 0);

// GET /api/v1/reports/dashboard-stats
// Sales figures need reports.view_basic or dashboard.view_analytics; the
// stock figures are also shown to users who can see stock (inventory.view).
router.get(
  '/dashboard-stats',
  requirePermission('reports.view_basic', 'dashboard.view_analytics', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const canSeeSales = hasPermission(req, 'reports.view_basic') || hasPermission(req, 'dashboard.view_analytics');

    let sales = { todaySales: null, todayGrossSales: null, todayRefunds: null, todayTransactions: null, recentSales: null };
    if (canSeeSales) {
      const today = await salesTotals(db, scope, localPeriod('today'));
      const recentSales = await whereInScope(db('sales as s'), scope, 's.branch_id')
        .leftJoin('branches as b', 'b.id', 's.branch_id')
        .orderBy('s.sale_date', 'desc')
        .limit(5)
        .select(
          's.id',
          's.sale_number',
          's.sale_date',
          's.total_amount',
          's.refund_total',
          's.net_amount',
          's.payment_method',
          's.status',
          'b.name as branch_name'
        );
      sales = {
        // Net: sales made today less refunds made today
        todaySales: toApi(today.netRevenue),
        todayGrossSales: toApi(today.totalRevenue),
        todayRefunds: toApi(today.totalRefunds),
        todayTransactions: today.transactions,
        recentSales: rowsToApi(recentSales, ['total_amount', 'refund_total', 'net_amount']),
      };
    }

    const totalProducts = await db('products')
      .where('organization_id', req.organizationId)
      .where('is_active', 1)
      .whereNull('deleted_at')
      .count('* as count')
      .first();

    const levels = await productStockLevels(db, scope);
    const toReorder = levels.filter((level) => needsReorder(level.status)).sort(byUrgency);

    // Batches in stock expiring after today and within Settings > System
    // "Expiring Soon (days)"
    const today = localToday();
    const { expiryAlertDays } = await stockSettings(db, req.organizationId);
    const expiringSoon = await whereInScope(
      db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1)
        .where('i.quantity_in_stock', '>', 0)
        .whereNotNull('i.expiry_date')
        .where('i.expiry_date', '>', today)
        .where('i.expiry_date', '<=', localDateKey(addDays(new Date(), expiryAlertDays))),
      scope,
      'i.branch_id'
    )
      .count('* as count')
      .first();

    return {
      ...sales,
      totalProducts: Number(totalProducts.count) || 0,
      // Products with some stock at or below their reorder level
      lowStock: toReorder.filter((level) => level.status !== STOCK_STATUS.OUT_OF_STOCK).length,
      outOfStock: toReorder.filter((level) => level.status === STOCK_STATUS.OUT_OF_STOCK).length,
      expiringSoon: Number(expiringSoon.count) || 0,
      expiringWithinDays: expiryAlertDays,
      lowStockItems: toReorder.slice(0, 5).map((level) => ({
        productId: level.productId,
        name: level.name,
        stock: level.stock,
        reorder_level: level.reorderLevel,
        status: level.status,
      })),
    };
  })
);

// GET /api/v1/reports/daily-trend?days=7
router.get(
  '/daily-trend',
  requireFeature('dashboardAnalytics', { readAlso: ['salesAnalytics'] }),
  requirePermission('reports.view_basic'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const days = intParam(req.query.days, { name: 'days', min: 1, max: 366, fallback: 7 });
    const rows = await dailyTrend(db, scope, lastDays(days));
    return rows.map((row) => financialOnly(req, moneyToApi(row, LINE_MONEY)));
  })
);

// GET /api/v1/reports/profit-analysis
router.get(
  '/profit-analysis',
  requireFeature('dashboardAnalytics', { readAlso: ['salesAnalytics'] }),
  requirePermission('reports.view_financial'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const window = periodWindow(req.query.period, 'month');
    const before = previousWindow(window);
    const current = await salesTotals(db, scope, window);
    const previous = await salesTotals(db, scope, before);

    return {
      ...windowDates(window),
      days: window.days,
      ...moneyToApi(current, TOTALS_MONEY),
      avgDailyRevenue: toApi(current.netRevenue / window.days),
      avgDailyProfit: toApi(current.grossProfit / window.days),
      // Against the same number of days just before (null: nothing to compare with)
      revenueGrowth: growth(current.netRevenue, previous.netRevenue),
      profitGrowth: growth(current.grossProfit, previous.grossProfit),
      previous: {
        ...windowDates(before),
        netRevenue: toApi(previous.netRevenue),
        grossProfit: toApi(previous.grossProfit),
      },
    };
  })
);

// GET /api/v1/reports/category-breakdown - share of gross sales per category
router.get(
  '/category-breakdown',
  requireFeature('dashboardAnalytics', { readAlso: ['salesAnalytics'] }),
  requirePermission('reports.view_basic'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const window = periodWindow(req.query.period, 'month');
    const categories = categoryFigures(await productFigures(db, scope, window))
      .map((category) => ({ name: category.category, ...figureLine(category) }))
      .filter((category) => category.grossSales > 0)
      .sort((a, b) => b.grossSales - a.grossSales);
    const total = categories.reduce((sum, category) => sum + category.grossSales, 0);

    return categories.map((category) => ({
      name: category.name,
      value: toApi(category.grossSales),
      quantity: category.unitsSold,
      percentage: total > 0 ? ((category.grossSales / total) * 100).toFixed(1) : '0.0',
    }));
  })
);

// GET /api/v1/reports/sales-summary
router.get(
  '/sales-summary',
  requireFeature('salesAnalytics'),
  requirePermission('reports.view_basic'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const window = periodWindow(req.query.period, 'month');
    const totals = await salesTotals(db, scope, window);
    const trend = await dailyTrend(db, scope, window);

    return {
      ...windowDates(window),
      totalRevenue: toApi(totals.totalRevenue),
      totalDiscounts: toApi(totals.totalDiscounts),
      totalRefunds: toApi(totals.totalRefunds),
      refundCount: totals.refundCount,
      netRevenue: toApi(totals.netRevenue),
      totalTransactions: totals.transactions,
      averageTransaction: toApi(totals.averageTransaction),
      itemsSold: totals.itemsSold,
      paymentBreakdown: paymentsToApi(await paymentBreakdown(db, scope, window)),
      dailyTrend: trend.map((row) => omit(moneyToApi(row, LINE_MONEY), ['cost', 'profit'])),
    };
  })
);

// GET /api/v1/reports/top-products - best sellers by units (net of returns)
router.get(
  '/top-products',
  requireFeature('advancedReporting'),
  requirePermission('reports.view_basic'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const window = periodWindow(req.query.period, 'month');
    const limit = intParam(req.query.limit, { name: 'limit', min: 1, max: 100, fallback: 10 });
    const products = [...(await productFigures(db, scope, window)).values()]
      .filter((figure) => figure.unitsSold > 0)
      .map((figure) => ({
        productId: figure.productId,
        name: figure.name,
        genericName: figure.genericName,
        ...figureLine(figure),
      }))
      .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
      .slice(0, limit);

    return products.map((product) => financialOnly(req, moneyToApi(product, LINE_MONEY)));
  })
);

// GET /api/v1/reports/low-stock - products with some stock at or below their reorder level
router.get(
  '/low-stock',
  requireFeature('inventoryReports'),
  requirePermission('reports.view_basic', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const showCost = canSeeStockCost(req);
    return (await productStockLevels(db, scope))
      .filter((level) => level.status === STOCK_STATUS.CRITICAL || level.status === STOCK_STATUS.LOW)
      .sort(byUrgency)
      .map((level) => ({
        id: level.productId,
        name: level.name,
        genericName: level.genericName,
        currentStock: level.stock,
        reorderLevel: level.reorderLevel,
        status: level.status,
        expiredStock: level.expiredStock,
        batchCount: level.batchCount,
        ...(showCost ? { costPrice: toApi(level.unitCost) } : {}),
      }));
  })
);

// GET /api/v1/reports/out-of-stock - stocked products with no sellable stock left
router.get(
  '/out-of-stock',
  requireFeature('inventoryReports', { readAlso: ['advancedReporting'] }),
  requirePermission('reports.view_basic', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    return (await productStockLevels(db, scope))
      .filter((level) => level.status === STOCK_STATUS.OUT_OF_STOCK)
      .sort(byUrgency)
      .map((level) => ({
        id: level.productId,
        name: level.name,
        genericName: level.genericName,
        reorderLevel: level.reorderLevel,
        expiredStock: level.expiredStock,
      }));
  })
);

// GET /api/v1/reports/inventory-value - sellable stock of active products;
// expired stock and stock of switched-off (or deleted) products are reported
// separately, the till sells neither
const ACTIVE_PRODUCT = 'p.is_active = 1 AND p.deleted_at IS NULL';
router.get(
  '/inventory-value',
  requireFeature('inventoryReports'),
  requirePermission('reports.view_financial', 'inventory.view_cost_prices'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const today = localToday();
    const base = () =>
      whereInScope(
        db('inventory as i')
          .join('products as p', 'i.product_id', 'p.id')
          .where('p.organization_id', req.organizationId)
          .where('i.is_active', 1)
          .where('i.quantity_in_stock', '>', 0),
        scope,
        'i.branch_id'
      );
    const sellable = `${SELLABLE_BATCH} AND ${ACTIVE_PRODUCT}`;
    const expired = `${EXPIRED_BATCH} AND ${ACTIVE_PRODUCT}`;
    const switchedOff = `NOT (${ACTIVE_PRODUCT})`;
    // On hold (quarantine or recall), not expired: not sellable, reported apart
    const held = `i.hold_status IS NOT NULL AND NOT (${EXPIRED_BATCH}) AND ${ACTIVE_PRODUCT}`;

    const summary = await base().first(
      db.raw(`COALESCE(SUM(CASE WHEN ${sellable} THEN i.quantity_in_stock * i.cost_price ELSE 0 END), 0) AS cost_value`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${sellable} THEN i.quantity_in_stock * i.selling_price ELSE 0 END), 0) AS retail_value`, [today]),
      db.raw(`COUNT(DISTINCT CASE WHEN ${sellable} THEN i.product_id END) AS items`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${sellable} THEN i.quantity_in_stock ELSE 0 END), 0) AS units`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${expired} THEN i.quantity_in_stock * i.cost_price ELSE 0 END), 0) AS expired_cost`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${expired} THEN i.quantity_in_stock * i.selling_price ELSE 0 END), 0) AS expired_retail`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${expired} THEN i.quantity_in_stock ELSE 0 END), 0) AS expired_units`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${switchedOff} THEN i.quantity_in_stock * i.cost_price ELSE 0 END), 0) AS inactive_cost`),
      db.raw(`COALESCE(SUM(CASE WHEN ${switchedOff} THEN i.quantity_in_stock * i.selling_price ELSE 0 END), 0) AS inactive_retail`),
      db.raw(`COALESCE(SUM(CASE WHEN ${switchedOff} THEN i.quantity_in_stock ELSE 0 END), 0) AS inactive_units`),
      db.raw(`COALESCE(SUM(CASE WHEN ${held} THEN i.quantity_in_stock * i.cost_price ELSE 0 END), 0) AS held_cost`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${held} THEN i.quantity_in_stock * i.selling_price ELSE 0 END), 0) AS held_retail`, [today]),
      db.raw(`COALESCE(SUM(CASE WHEN ${held} THEN i.quantity_in_stock ELSE 0 END), 0) AS held_units`, [today])
    );

    const categories = await base()
      .whereRaw(sellable, [today])
      .leftJoin('product_categories as c', 'p.category_id', 'c.id')
      .groupBy('c.name')
      .select(
        db.raw("COALESCE(c.name, 'Uncategorized') as category"),
        db.raw('SUM(i.quantity_in_stock * i.cost_price) as cost_value'),
        db.raw('SUM(i.quantity_in_stock * i.selling_price) as retail_value'),
        db.raw('SUM(i.quantity_in_stock) as units')
      );

    const categoryBreakdown = {};
    for (const category of categories) {
      categoryBreakdown[category.category] = {
        costValue: toApi(fromDbSum(category.cost_value)),
        retailValue: toApi(fromDbSum(category.retail_value)),
        units: Number(category.units) || 0,
      };
    }

    const totalCostValue = round(fromDbSum(summary.cost_value));
    const totalRetailValue = round(fromDbSum(summary.retail_value));
    return {
      totalCostValue: toApi(totalCostValue),
      totalRetailValue: toApi(totalRetailValue),
      ...(canSeeFinancial(req) ? { potentialProfit: toApi(totalRetailValue - totalCostValue) } : {}),
      totalItems: Number(summary.items) || 0,
      totalUnits: Number(summary.units) || 0,
      expiredCostValue: toApi(fromDbSum(summary.expired_cost)),
      expiredRetailValue: toApi(fromDbSum(summary.expired_retail)),
      expiredUnits: Number(summary.expired_units) || 0,
      inactiveCostValue: toApi(fromDbSum(summary.inactive_cost)),
      inactiveRetailValue: toApi(fromDbSum(summary.inactive_retail)),
      inactiveUnits: Number(summary.inactive_units) || 0,
      heldCostValue: toApi(fromDbSum(summary.held_cost)),
      heldRetailValue: toApi(fromDbSum(summary.held_retail)),
      heldUnits: Number(summary.held_units) || 0,
      categoryBreakdown,
    };
  })
);

// GET /api/v1/reports/sales-by-hour - by local hour of the day
router.get(
  '/sales-by-hour',
  requireFeature('salesAnalytics'),
  requirePermission('reports.view_advanced'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const hours = await salesByHour(db, scope, periodWindow(req.query.period, 'week'));
    return hours.map((hour) => moneyToApi(hour, HOUR_MONEY));
  })
);

// GET /api/v1/reports/profit-margin
router.get(
  '/profit-margin',
  requireFeature('salesAnalytics'),
  requirePermission('reports.view_financial'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const totals = await salesTotals(db, scope, periodWindow(req.query.period, 'month'));
    return {
      totalRevenue: toApi(totals.totalRevenue),
      totalRefunds: toApi(totals.totalRefunds),
      netRevenue: toApi(totals.netRevenue),
      totalCost: toApi(totals.totalCost),
      grossProfit: toApi(totals.grossProfit),
      profitMargin: margin(totals.grossProfit, totals.netRevenue, 2),
    };
  })
);

// GET /api/v1/reports/sales-by-category
router.get(
  '/sales-by-category',
  requireFeature('salesAnalytics'),
  requirePermission('reports.view_basic'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const window = periodWindow(req.query.period, 'month');
    const saleCounts = await categorySaleCounts(db, scope, window);
    const categories = categoryFigures(await productFigures(db, scope, window))
      .map((category) => ({
        category: category.category,
        ...figureLine(category),
        sales: saleCounts.get(category.categoryId || '') ?? 0,
      }))
      .sort((a, b) => b.grossSales - a.grossSales || b.revenue - a.revenue);

    const totalGross = categories.reduce((sum, category) => sum + category.grossSales, 0);
    const totalRefunds = categories.reduce((sum, category) => sum + category.refunds, 0);
    const totalCost = categories.reduce((sum, category) => sum + category.cost, 0);
    const totals = {
      totalRevenue: toApi(totalGross),
      totalRefunds: toApi(totalRefunds),
      netRevenue: toApi(totalGross - totalRefunds),
      totalQuantity: roundQuantity(categories.reduce((sum, category) => sum + category.quantity, 0)),
      totalCategories: categories.length,
    };
    if (canSeeFinancial(req)) {
      totals.totalCost = toApi(totalCost);
      totals.totalProfit = toApi(totalGross - totalRefunds - totalCost);
    }

    return {
      categories: categories.map((category) =>
        financialOnly(req, {
          category: category.category,
          quantity: category.quantity,
          grossSales: toApi(category.grossSales),
          refunds: toApi(category.refunds),
          revenue: toApi(category.revenue),
          cost: toApi(category.cost),
          profit: toApi(category.profit),
          profitMargin: category.profitMargin,
          // Share of gross sales, so it is never negative
          revenuePercentage: totalGross > 0 ? ((category.grossSales / totalGross) * 100).toFixed(1) : '0.0',
          transactionCount: category.sales,
        })
      ),
      ...totals,
    };
  })
);

// GET /api/v1/reports/batch-stock
router.get(
  '/batch-stock',
  requireFeature('inventoryReports'),
  requirePermission('reports.view_basic', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const showCost = canSeeStockCost(req);

    const batches = await whereInScope(
      db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .leftJoin('product_categories as c', 'p.category_id', 'c.id')
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1),
      scope,
      'i.branch_id'
    )
      .select(
        'i.id',
        'p.name as product_name',
        'p.generic_name',
        'c.name as category',
        'i.batch_number',
        'i.quantity_in_stock',
        'i.cost_price',
        'i.selling_price',
        'i.expiry_date',
        'i.date_received'
      )
      .orderBy('p.name')
      .orderBy('i.expiry_date');

    const today = new Date();
    const formattedBatches = batches.map((b) => {
      let expiryStatus = 'good';
      let daysUntilExpiry = null;

      if (b.expiry_date) {
        const expiryDate = new Date(b.expiry_date);
        daysUntilExpiry = Math.ceil((expiryDate - today) / (1000 * 60 * 60 * 24));

        if (daysUntilExpiry < 0) {
          expiryStatus = 'expired';
        } else if (daysUntilExpiry <= 30) {
          expiryStatus = 'critical';
        } else if (daysUntilExpiry <= 90) {
          expiryStatus = 'warning';
        }
      }

      return {
        id: b.id,
        productName: b.product_name,
        genericName: b.generic_name,
        category: b.category || 'Uncategorized',
        batchNumber: b.batch_number,
        quantity: b.quantity_in_stock || 0,
        ...(showCost ? { costPrice: toApi(fromDbOr0(b.cost_price)) } : {}),
        sellingPrice: toApi(fromDbOr0(b.selling_price)),
        expiryDate: b.expiry_date,
        expiryStatus,
        daysUntilExpiry,
      };
    });

    const summary = {
      totalBatches: formattedBatches.length,
      totalProducts: new Set(batches.map((b) => b.product_name)).size,
      totalUnits: formattedBatches.reduce((sum, b) => sum + (b.quantity || 0), 0),
      ...(showCost ? { totalCostValue: toApi(sumOf(batches, 'quantity_in_stock', 'cost_price')) } : {}),
      totalRetailValue: toApi(sumOf(batches, 'quantity_in_stock', 'selling_price')),
      expiredBatches: formattedBatches.filter((b) => b.expiryStatus === 'expired').length,
      criticalBatches: formattedBatches.filter((b) => b.expiryStatus === 'critical').length,
    };

    return { batches: formattedBatches, summary };
  })
);

// GET /api/v1/reports/expiring - batches in stock expiring within `days` (or expired)
router.get(
  '/expiring',
  requireFeature('inventoryReports'),
  requirePermission('reports.view_basic', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    // ?days=, else Settings > System "Expiring Soon (days)"
    const daysAhead = intParam(req.query.days, {
      name: 'days',
      min: 1,
      max: 3650,
      fallback: (await stockSettings(db, req.organizationId)).expiryAlertDays,
    });
    const showCost = canSeeStockCost(req);
    const today = localToday();

    const rawItems = await whereInScope(
      db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1)
        .where('i.quantity_in_stock', '>', 0)
        .whereNotNull('i.expiry_date')
        .where('i.expiry_date', '<=', localDateKey(addDays(new Date(), daysAhead))),
      scope,
      'i.branch_id'
    )
      .select(
        'p.id as product_id',
        'i.id as batch_id',
        'p.name',
        'p.generic_name',
        'i.batch_number',
        'i.expiry_date',
        'i.quantity_in_stock',
        'i.selling_price',
        'i.cost_price'
      )
      .orderBy('i.expiry_date', 'asc');

    const todayDate = new Date(today);
    // A flat array (that's what the frontend expects)
    return rawItems.map((item) => {
      const daysUntilExpiry = Math.ceil((new Date(String(item.expiry_date).slice(0, 10)) - todayDate) / (1000 * 60 * 60 * 24));
      return {
        id: item.product_id,
        batchId: item.batch_id,
        name: item.name,
        genericName: item.generic_name,
        batchNumber: item.batch_number,
        expiryDate: item.expiry_date,
        currentStock: item.quantity_in_stock || 0,
        sellingPrice: toApi(fromDbOr0(item.selling_price)),
        ...(showCost ? { costPrice: toApi(fromDbOr0(item.cost_price)) } : {}),
        daysUntilExpiry,
        isExpired: daysUntilExpiry < 0,
      };
    });
  })
);

// GET /api/v1/reports/fefo-recommendations
router.get(
  '/fefo-recommendations',
  requireFeature('fefoRecommendations'),
  requirePermission('reports.view_advanced', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const products = await whereInScope(
      db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1)
        .where('i.quantity_in_stock', '>', 0)
        // A batch on hold isn't to be sold first (services/batchHolds.js)
        .whereNull('i.hold_status')
        .whereNotNull('i.expiry_date'),
      scope,
      'i.branch_id'
    )
      .select('p.id', 'p.name', 'p.generic_name', 'i.batch_number', 'i.expiry_date', 'i.quantity_in_stock', 'i.selling_price')
      .orderBy('i.expiry_date', 'asc');

    const productGroups = {};
    for (const p of products) {
      if (!productGroups[p.id]) {
        productGroups[p.id] = { id: p.id, name: p.name, generic_name: p.generic_name, batches: [] };
      }
      productGroups[p.id].batches.push({
        batch_number: p.batch_number,
        expiry_date: p.expiry_date,
        quantity: p.quantity_in_stock,
        sell_first: true,
      });
    }

    const recommendations = Object.values(productGroups).filter((p) => p.batches.length > 1);
    return {
      products: recommendations,
      summary: { productsWithMultipleBatches: recommendations.length, totalBatches: products.length },
    };
  })
);

// GET /api/v1/reports/product-performance - per product, net of refunds
router.get(
  '/product-performance',
  requireFeature('advancedReporting'),
  requirePermission('reports.view_advanced'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const window = periodWindow(req.query.period, 'month');
    const limit = intParam(req.query.limit, { name: 'limit', min: 1, max: 500, fallback: 50 });
    const financial = canSeeFinancial(req);

    const ranked = [...(await productFigures(db, scope, window)).values()]
      .map((figure) => ({
        productId: figure.productId,
        name: figure.name,
        genericName: figure.genericName,
        quantitySold: roundQuantity(figure.unitsSold - figure.unitsReturned),
        ...figureLine(figure),
      }))
      .sort((a, b) => (financial ? b.profit - a.profit : 0) || b.revenue - a.revenue);
    const products = ranked.map((product) => financialOnly(req, omit(moneyToApi(product, LINE_MONEY), ['quantity', 'unitsSold'])));

    // Totals for the whole period (the same figures as profit-analysis)
    const totals = await salesTotals(db, scope, window);
    const summary = financialOnly(req, {
      totalRevenue: toApi(totals.totalRevenue),
      totalRefunds: toApi(totals.totalRefunds),
      netRevenue: toApi(totals.netRevenue),
      totalCost: toApi(totals.totalCost),
      totalProfit: toApi(totals.grossProfit),
      avgProfitMargin: totals.profitMargin,
    });
    if (!financial) {
      delete summary.totalProfit;
      delete summary.avgProfitMargin;
    }

    return {
      products: products.slice(0, limit),
      totalProducts: products.length,
      topPerformer: products[0] || null,
      worstPerformer: products.length > 0 ? products[products.length - 1] : null,
      ...(financial ? { avgProfitMargin: totals.profitMargin } : {}),
      summary,
    };
  })
);

// GET /api/v1/reports/expiry-details (older expiry report)
router.get(
  '/expiry-details',
  requireFeature('inventoryReports', { readAlso: ['expiryAlerts'] }),
  requirePermission('reports.view_basic', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const daysAhead = intParam(req.query.days, { name: 'days', min: 1, max: 3650, fallback: 30 });
    const today = localToday();
    const base = () =>
      whereInScope(
        db('inventory as i')
          .join('products as p', 'i.product_id', 'p.id')
          .where('p.organization_id', req.organizationId)
          .where('i.is_active', 1)
          .where('i.quantity_in_stock', '>', 0)
          .whereNotNull('i.expiry_date'),
        scope,
        'i.branch_id'
      );
    const columns = ['p.id', 'p.name', 'i.batch_number', 'i.expiry_date', 'i.quantity_in_stock', 'i.selling_price'];

    const expired = await base().where('i.expiry_date', '<', today).select(columns).orderBy('i.expiry_date', 'asc');
    const expiringSoon = await base()
      .where('i.expiry_date', '>=', today)
      .where('i.expiry_date', '<=', localDateKey(addDays(new Date(), daysAhead)))
      .select(columns)
      .orderBy('i.expiry_date', 'asc');

    const value = (items) => toApi(sumOf(items, 'quantity_in_stock', 'selling_price'));
    const itemsToApi = (items) => rowsToApi(items, ['selling_price']);
    return {
      expired: { items: itemsToApi(expired), count: expired.length, value: value(expired) },
      expiring_soon: { items: itemsToApi(expiringSoon), count: expiringSoon.length, value: value(expiringSoon), days_ahead: daysAhead },
    };
  })
);

// GET /api/v1/reports/dead-stock - stock of products with no sales in the last `days` days
router.get(
  '/dead-stock',
  requireFeature('inventoryReports'),
  requirePermission('reports.view_advanced', 'inventory.view'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const days = intParam(req.query.days, { name: 'days', min: 1, max: 3650, fallback: 90 });
    const since = lastDays(days).start.toISOString();
    const showCost = canSeeStockCost(req);

    const inventory = await whereInScope(
      db('inventory as i')
        .join('products as p', 'i.product_id', 'p.id')
        .leftJoin('product_categories as c', 'p.category_id', 'c.id')
        .where('p.organization_id', req.organizationId)
        .where('i.is_active', 1)
        .where('i.quantity_in_stock', '>', 0),
      scope,
      'i.branch_id'
    ).select(
      'i.id',
      'i.product_id',
      'p.name as product_name',
      'p.generic_name',
      'c.name as category',
      'i.batch_number',
      'i.quantity_in_stock',
      'i.cost_price',
      'i.selling_price',
      'i.expiry_date',
      'i.date_received'
    );

    // Products sold (in any counted sale, refunded or not) in the period
    const soldQuery = db('sale_items as si').join('sales as s', 'si.sale_id', 's.id').where('s.sale_date', '>=', since);
    whereCounted(soldQuery);
    whereInScope(soldQuery, scope, 's.branch_id');
    const soldProducts = new Set(await soldQuery.distinct('si.product_id').pluck('si.product_id'));

    const deadStockItems = inventory.filter((item) => !soldProducts.has(item.product_id));
    const deadProductIds = [...new Set(deadStockItems.map((item) => item.product_id))];

    const lastSaleQuery = db('sale_items as si').join('sales as s', 'si.sale_id', 's.id').whereIn('si.product_id', deadProductIds);
    whereCounted(lastSaleQuery);
    whereInScope(lastSaleQuery, scope, 's.branch_id');
    const lastSaleDates = deadProductIds.length
      ? await lastSaleQuery.select('si.product_id').max('s.sale_date as last_sale_date').groupBy('si.product_id')
      : [];
    const lastSaleDateMap = Object.fromEntries(lastSaleDates.map((row) => [row.product_id, row.last_sale_date]));

    const productGroups = {};
    for (const item of deadStockItems) {
      if (!productGroups[item.product_id]) {
        const lastSaleDate = lastSaleDateMap[item.product_id] || null;
        productGroups[item.product_id] = {
          productId: item.product_id,
          productName: item.product_name,
          genericName: item.generic_name || '',
          category: item.category || 'Uncategorized',
          batches: [],
          totalQuantity: 0,
          totalCostValue: 0,
          totalRetailValue: 0,
          lastSaleDate,
          daysSinceLastSale: lastSaleDate ? Math.ceil((new Date() - new Date(lastSaleDate)) / (1000 * 60 * 60 * 24)) : null,
        };
      }
      const group = productGroups[item.product_id];
      const quantity = item.quantity_in_stock || 0;
      group.batches.push({
        batchNumber: item.batch_number,
        quantity,
        ...(showCost ? { costPrice: toApi(fromDbOr0(item.cost_price)) } : {}),
        sellingPrice: toApi(fromDbOr0(item.selling_price)),
        expiryDate: item.expiry_date,
      });
      // In pesewas until the answer is built
      group.totalQuantity += quantity;
      group.totalCostValue += quantity * fromDbOr0(item.cost_price);
      group.totalRetailValue += quantity * fromDbOr0(item.selling_price);
    }

    const products = Object.values(productGroups).map((product) => {
      const rounded = {
        ...product,
        totalCostValue: toApi(product.totalCostValue),
        totalRetailValue: toApi(product.totalRetailValue),
      };
      return showCost ? rounded : omit(rounded, ['totalCostValue']);
    });

    return {
      products,
      summary: {
        totalProducts: products.length,
        totalUnits: products.reduce((sum, p) => sum + p.totalQuantity, 0),
        ...(showCost
          ? { totalCostValue: toApi(Object.values(productGroups).reduce((sum, p) => sum + p.totalCostValue, 0)) }
          : {}),
        totalRetailValue: toApi(Object.values(productGroups).reduce((sum, p) => sum + p.totalRetailValue, 0)),
        thresholdDays: days,
      },
    };
  })
);

// GET /api/v1/reports/branches?period=month - every active branch side by
// side (cloud phase 4 step 2, services/branchesReport.js): for users who may
// see every branch, with the cloud's plan feature. On the cloud each branch
// lists its PCs and when each was last heard from.
router.get(
  '/branches',
  requireFeature('cloudSync'),
  requirePermission('reports.view_all_branches'),
  requirePermission('reports.view_basic'),
  handle(async (req) => {
    const window = periodWindow(req.query.period, 'month');
    const report = await branchesReport(db, {
      organizationId: req.organizationId,
      window,
      financial: canSeeFinancial(req),
      stockCost: canSeeStockCost(req),
      pcsOf: isCloudServer ? () => branchPcList(db, { pharmacy: currentPharmacy().pharmacy, organizationId: req.organizationId }) : null,
    });
    return { ...windowDates(window), ...report };
  })
);

// GET /api/v1/reports/period-comparison?period=week&compare_to=previous|last_year
// Compares a period with an equal, non-overlapping window: the same number
// of days just before it, or the same dates a year earlier.
router.get(
  '/period-comparison',
  requireFeature('periodComparison'),
  requirePermission('reports.view_advanced'),
  handle(async (req) => {
    const scope = await reportsScope(req);
    const period = String(req.query.period || req.query.period1 || 'week');
    const compareTo = String(req.query.compare_to || 'previous');
    if (!['previous', 'last_year'].includes(compareTo)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'compare_to must be "previous" or "last_year"');
    }

    const window = localPeriod(period);
    const other = compareTo === 'last_year' ? sameWindowLastYear(window) : previousWindow(window);

    const previousLabel = () => {
      if (compareTo === 'last_year') return 'Same dates last year';
      if (period === 'today') return 'Yesterday';
      if (period === 'yesterday') return 'Day before';
      if (period === 'year') return 'Previous 12 Months';
      return `Previous ${window.days} Days`;
    };

    const stats = async (range, label) => {
      const totals = await salesTotals(db, scope, range);
      return financialOnly(req, {
        label,
        ...windowDates(range),
        totalRevenue: toApi(totals.totalRevenue),
        totalRefunds: toApi(totals.totalRefunds),
        netRevenue: toApi(totals.netRevenue),
        transactions: totals.transactions,
        itemsSold: totals.itemsSold,
        avgTransaction: toApi(totals.averageTransaction),
        cost: toApi(totals.totalCost),
        profit: toApi(totals.grossProfit),
        profitMargin: totals.profitMargin,
      });
    };

    const current = await stats(window, PERIOD_LABELS[period]);
    const previous = await stats(other, previousLabel());

    const changes = {
      revenue: growth(current.netRevenue, previous.netRevenue),
      transactions: growth(current.transactions, previous.transactions),
      itemsSold: growth(current.itemsSold, previous.itemsSold),
      avgTransaction: growth(current.avgTransaction, previous.avgTransaction),
    };
    if (canSeeFinancial(req)) {
      changes.profit = growth(current.profit, previous.profit);
    }

    return { period, compareTo, period1: current, period2: previous, changes };
  })
);

export default router;
