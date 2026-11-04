import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { successResponse, errorResponse } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// Helper function to get date range
const getDateRange = (period) => {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  switch (period) {
    case 'today':
      return { start: startOfDay.toISOString(), end: now.toISOString() };
    case 'yesterday':
      const yesterday = new Date(startOfDay);
      yesterday.setDate(yesterday.getDate() - 1);
      return { start: yesterday.toISOString(), end: startOfDay.toISOString() };
    case 'week':
      const weekStart = new Date(startOfDay);
      weekStart.setDate(weekStart.getDate() - 7);
      return { start: weekStart.toISOString(), end: now.toISOString() };
    case 'month':
      const monthStart = new Date(startOfDay);
      monthStart.setDate(monthStart.getDate() - 30);
      return { start: monthStart.toISOString(), end: now.toISOString() };
    case 'quarter':
      const quarterStart = new Date(startOfDay);
      quarterStart.setDate(quarterStart.getDate() - 90);
      return { start: quarterStart.toISOString(), end: now.toISOString() };
    case 'year':
      const yearStart = new Date(startOfDay);
      yearStart.setFullYear(yearStart.getFullYear() - 1);
      return { start: yearStart.toISOString(), end: now.toISOString() };
    default:
      return { start: new Date(0).toISOString(), end: now.toISOString() };
  }
};

// GET /api/v1/reports/dashboard-stats
router.get('/dashboard-stats', requirePermission('reports.view_basic', 'dashboard.view_analytics'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const today = new Date().toISOString().split('T')[0];

    // Today's sales
    let salesQuery = db('sales')
      .where('status', 'completed')
      .whereRaw("DATE(sale_date) = ?", [today]);

    if (branchFilter) {
      salesQuery = salesQuery.where('branch_id', branchFilter);
    }

    const todaySales = await salesQuery
      .select(db.raw('COALESCE(SUM(total_amount), 0) as total'))
      .first();

    // Total products
    const totalProducts = await db('products')
      .where('organization_id', req.organizationId)
      .where('is_active', 1)
      .count('* as count')
      .first();

    // Low stock items
    let lowStockQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereRaw('i.quantity_in_stock <= p.reorder_level');

    if (branchFilter) {
      lowStockQuery = lowStockQuery.where('i.branch_id', branchFilter);
    }

    const lowStock = await lowStockQuery.count('* as count').first();

    // Expiring soon (next 90 days)
    const ninetyDaysFromNow = new Date();
    ninetyDaysFromNow.setDate(ninetyDaysFromNow.getDate() + 90);

    let expiringQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date')
      .where('i.expiry_date', '<=', ninetyDaysFromNow.toISOString().split('T')[0])
      .where('i.expiry_date', '>', today);

    if (branchFilter) {
      expiringQuery = expiringQuery.where('i.branch_id', branchFilter);
    }

    const expiringSoon = await expiringQuery.count('* as count').first();

    // Recent sales
    let recentSalesQuery = db('sales')
      .where('status', 'completed')
      .orderBy('sale_date', 'desc')
      .limit(5);

    if (branchFilter) {
      recentSalesQuery = recentSalesQuery.where('branch_id', branchFilter);
    }

    const recentSales = await recentSalesQuery;

    // Low stock items list
    let lowStockItemsQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereRaw('i.quantity_in_stock <= p.reorder_level')
      .select('p.name', 'i.quantity_in_stock as stock', 'p.reorder_level')
      .orderBy('i.quantity_in_stock', 'asc')
      .limit(5);

    if (branchFilter) {
      lowStockItemsQuery = lowStockItemsQuery.where('i.branch_id', branchFilter);
    }

    const lowStockItems = await lowStockItemsQuery;

    res.json(successResponse({
      todaySales: parseFloat(todaySales.total) || 0,
      totalProducts: parseInt(totalProducts.count) || 0,
      lowStock: parseInt(lowStock.count) || 0,
      expiringSoon: parseInt(expiringSoon.count) || 0,
      recentSales,
      lowStockItems
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/daily-trend
router.get('/daily-trend', requirePermission('reports.view_basic'), async (req, res, next) => {
  try {
    const { days = 7, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const numDays = parseInt(days) || 7;

    const results = [];
    const now = new Date();

    for (let i = numDays - 1; i >= 0; i--) {
      const date = new Date(now);
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split('T')[0];

      let query = db('sales as s')
        .whereRaw("DATE(s.sale_date) = ?", [dateStr])
        .where('s.status', 'completed');

      if (branchFilter) {
        query = query.where('s.branch_id', branchFilter);
      }

      const dayData = await query
        .select(
          db.raw('COALESCE(SUM(s.total_amount), 0) as revenue'),
          db.raw('COUNT(*) as transactions')
        )
        .first();

      // Get cost for profit calculation
      let costQuery = db('sale_items as si')
        .join('sales as s', 'si.sale_id', 's.id')
        .whereRaw("DATE(s.sale_date) = ?", [dateStr])
        .where('s.status', 'completed');

      if (branchFilter) {
        costQuery = costQuery.where('s.branch_id', branchFilter);
      }

      const costData = await costQuery
        .select(db.raw('COALESCE(SUM(si.cost_price * si.quantity), 0) as cost'))
        .first();

      const revenue = parseFloat(dayData.revenue) || 0;
      const cost = parseFloat(costData.cost) || 0;
      const profit = revenue - cost;

      results.push({
        date: dateStr,
        label: date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
        shortLabel: date.toLocaleDateString('en-US', { weekday: 'short' }),
        revenue,
        profit,
        transactions: parseInt(dayData.transactions) || 0
      });
    }

    res.json(successResponse(results));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/profit-analysis
router.get('/profit-analysis', requirePermission('reports.view_financial'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let currentQuery = db('sales as s')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed');

    if (branchFilter) {
      currentQuery = currentQuery.where('s.branch_id', branchFilter);
    }

    const currentData = await currentQuery
      .select(
        db.raw('COALESCE(SUM(s.total_amount), 0) as total_revenue'),
        db.raw('COUNT(*) as transactions')
      )
      .first();

    let costQuery = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed');

    if (branchFilter) {
      costQuery = costQuery.where('s.branch_id', branchFilter);
    }

    const costData = await costQuery
      .select(
        db.raw('COALESCE(SUM(si.cost_price * si.quantity), 0) as total_cost'),
        db.raw('COALESCE(SUM(si.quantity), 0) as items_sold')
      )
      .first();

    const totalRevenue = parseFloat(currentData.total_revenue) || 0;
    const totalCost = parseFloat(costData.total_cost) || 0;
    const grossProfit = totalRevenue - totalCost;
    const profitMargin = totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(1) : '0.0';

    const startDate = new Date(start);
    const endDate = new Date(end);
    const daysDiff = Math.max(1, Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24)));

    // Previous period for growth comparison
    const prevStart = new Date(startDate);
    prevStart.setDate(prevStart.getDate() - daysDiff);
    const prevEnd = new Date(startDate);
    prevEnd.setDate(prevEnd.getDate() - 1);

    let prevQuery = db('sales as s')
      .where('s.sale_date', '>=', prevStart.toISOString())
      .where('s.sale_date', '<=', prevEnd.toISOString())
      .where('s.status', 'completed');

    if (branchFilter) {
      prevQuery = prevQuery.where('s.branch_id', branchFilter);
    }

    const prevData = await prevQuery
      .select(db.raw('COALESCE(SUM(s.total_amount), 0) as total_revenue'))
      .first();

    const prevRevenue = parseFloat(prevData.total_revenue) || 0;
    const revenueGrowth = prevRevenue > 0
      ? (((totalRevenue - prevRevenue) / prevRevenue) * 100).toFixed(1)
      : '0.0';

    res.json(successResponse({
      totalRevenue,
      totalCost,
      grossProfit,
      profitMargin,
      avgDailyProfit: grossProfit / daysDiff,
      avgDailyRevenue: totalRevenue / daysDiff,
      transactions: parseInt(currentData.transactions) || 0,
      itemsSold: parseInt(costData.items_sold) || 0,
      revenueGrowth,
      profitGrowth: revenueGrowth
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/category-breakdown
router.get('/category-breakdown', requirePermission('reports.view_basic'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .join('products as p', 'si.product_id', 'p.id')
      .leftJoin('product_categories as c', 'p.category_id', 'c.id')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed')
      .where('p.organization_id', req.organizationId);

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const categories = await query
      .select(
        db.raw("COALESCE(c.name, 'Uncategorized') as name"),
        db.raw('COALESCE(SUM(si.subtotal), 0) as value'),
        db.raw('COALESCE(SUM(si.quantity), 0) as quantity')
      )
      .groupBy('c.name')
      .orderBy('value', 'desc');

    const totalValue = categories.reduce((sum, cat) => sum + parseFloat(cat.value), 0);
    const result = categories.map(cat => ({
      name: cat.name,
      value: parseFloat(cat.value),
      quantity: parseInt(cat.quantity),
      percentage: totalValue > 0 ? ((parseFloat(cat.value) / totalValue) * 100).toFixed(1) : '0.0'
    }));

    res.json(successResponse(result));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/sales-summary
router.get('/sales-summary', requirePermission('reports.view_basic'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sales as s')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed');

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const summary = await query
      .select(
        db.raw('COALESCE(SUM(s.total_amount), 0) as totalRevenue'),
        db.raw('COALESCE(SUM(s.refund_total), 0) as totalRefunds'),
        db.raw('COALESCE(SUM(s.discount_amount), 0) as totalDiscounts'),
        db.raw('COALESCE(SUM(s.net_amount), 0) as netRevenue'),
        db.raw('COUNT(*) as totalTransactions')
      )
      .first();

    const totalRevenue = parseFloat(summary.totalRevenue) || 0;
    const totalTransactions = parseInt(summary.totalTransactions) || 0;

    let paymentQuery = db('sales as s')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed');

    if (branchFilter) {
      paymentQuery = paymentQuery.where('s.branch_id', branchFilter);
    }

    const paymentBreakdown = await paymentQuery
      .select('payment_method')
      .sum('total_amount as amount')
      .count('* as count')
      .groupBy('payment_method');

    const paymentBreakdownObj = {};
    paymentBreakdown.forEach(p => {
      paymentBreakdownObj[p.payment_method || 'cash'] = {
        amount: parseFloat(p.amount) || 0,
        count: parseInt(p.count) || 0
      };
    });

    res.json(successResponse({
      totalRevenue,
      totalRefunds: parseFloat(summary.totalRefunds) || 0,
      totalDiscounts: parseFloat(summary.totalDiscounts) || 0,
      netRevenue: parseFloat(summary.netRevenue) || 0,
      totalTransactions,
      averageTransaction: totalTransactions > 0 ? totalRevenue / totalTransactions : 0,
      paymentBreakdown: paymentBreakdownObj,
      dailyTrend: []
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/top-products
router.get('/top-products', requirePermission('reports.view_basic'), async (req, res, next) => {
  try {
    const { period = 'month', limit = 10, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .join('products as p', 'si.product_id', 'p.id')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed')
      .where('p.organization_id', req.organizationId);

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const rawProducts = await query
      .select(
        'p.id',
        'p.name',
        'p.generic_name',
        db.raw('SUM(si.quantity) as quantity_sold'),
        db.raw('SUM(si.subtotal) as revenue'),
        db.raw('SUM((si.unit_price - COALESCE(si.cost_price, 0)) * si.quantity) as profit')
      )
      .groupBy('p.id', 'p.name', 'p.generic_name')
      .orderBy('quantity_sold', 'desc')
      .limit(parseInt(limit));

    const products = rawProducts.map(p => ({
      productId: p.id,
      name: p.name,
      genericName: p.generic_name,
      quantity: parseInt(p.quantity_sold) || 0,
      revenue: parseFloat(p.revenue) || 0,
      profit: parseFloat(p.profit) || 0
    }));

    res.json(successResponse(products));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/low-stock
router.get('/low-stock', requirePermission('reports.view_basic', 'inventory.view'), async (req, res, next) => {
  try {
    const { threshold = 10, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .whereRaw('i.quantity_in_stock <= p.reorder_level');

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const rawItems = await query
      .select(
        'p.id',
        'p.name',
        'p.generic_name',
        'i.batch_number',
        'i.quantity_in_stock',
        'p.reorder_level',
        'i.selling_price',
        'i.cost_price'
      )
      .orderBy('i.quantity_in_stock', 'asc');

    const items = rawItems.map(item => ({
      id: item.id,
      name: item.name,
      genericName: item.generic_name,
      batchNumber: item.batch_number,
      currentStock: item.quantity_in_stock || 0,
      reorderLevel: item.reorder_level || 0,
      sellingPrice: parseFloat(item.selling_price) || 0,
      costPrice: parseFloat(item.cost_price) || 0
    }));

    res.json(successResponse(items));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/out-of-stock
router.get('/out-of-stock', requirePermission('reports.view_basic', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '<=', 0);

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const rawItems = await query
      .select('p.id', 'p.name', 'p.generic_name', 'i.batch_number', 'p.reorder_level')
      .orderBy('p.name');

    const items = rawItems.map(item => ({
      id: item.id,
      name: item.name,
      genericName: item.generic_name,
      batchNumber: item.batch_number,
      reorderLevel: item.reorder_level || 0
    }));

    res.json(successResponse(items));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/inventory-value
router.get('/inventory-value', requirePermission('reports.view_financial', 'inventory.view_cost_prices'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0);

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const summary = await query.clone()
      .select(
        db.raw('SUM(i.quantity_in_stock * i.cost_price) as totalCostValue'),
        db.raw('SUM(i.quantity_in_stock * i.selling_price) as totalRetailValue'),
        db.raw('COUNT(DISTINCT i.product_id) as totalItems'),
        db.raw('SUM(i.quantity_in_stock) as totalUnits')
      )
      .first();

    const categoryBreakdown = await query.clone()
      .leftJoin('product_categories as c', 'p.category_id', 'c.id')
      .select(
        db.raw("COALESCE(c.name, 'Uncategorized') as category"),
        db.raw('SUM(i.quantity_in_stock * i.cost_price) as costValue'),
        db.raw('SUM(i.quantity_in_stock * i.selling_price) as retailValue'),
        db.raw('SUM(i.quantity_in_stock) as units')
      )
      .groupBy('c.name');

    const categoryBreakdownObj = {};
    categoryBreakdown.forEach(c => {
      categoryBreakdownObj[c.category] = {
        costValue: parseFloat(c.costValue) || 0,
        retailValue: parseFloat(c.retailValue) || 0,
        units: parseInt(c.units) || 0
      };
    });

    const totalCostValue = parseFloat(summary.totalCostValue) || 0;
    const totalRetailValue = parseFloat(summary.totalRetailValue) || 0;

    res.json(successResponse({
      totalCostValue,
      totalRetailValue,
      potentialProfit: totalRetailValue - totalCostValue,
      totalItems: parseInt(summary.totalItems) || 0,
      totalUnits: parseInt(summary.totalUnits) || 0,
      categoryBreakdown: categoryBreakdownObj
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/sales-by-hour
router.get('/sales-by-hour', requirePermission('reports.view_advanced'), async (req, res, next) => {
  try {
    const { period = 'week', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sales as s')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed');

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const hourlyData = await query
      .select(
        db.raw("CAST(strftime('%H', s.sale_date) AS INTEGER) as hour"),
        db.raw('COUNT(*) as transactions'),
        db.raw('SUM(s.total_amount) as revenue')
      )
      .groupBy(db.raw("strftime('%H', s.sale_date)"))
      .orderBy('hour');

    const result = Array(24).fill(null).map((_, hour) => {
      const data = hourlyData.find(d => parseInt(d.hour) === hour);
      return {
        hour,
        label: `${hour.toString().padStart(2, '0')}:00`,
        transactions: data ? parseInt(data.transactions) : 0,
        revenue: data ? parseFloat(data.revenue) : 0
      };
    });

    res.json(successResponse(result));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/profit-margin
router.get('/profit-margin', requirePermission('reports.view_financial'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed');

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const data = await query
      .select(
        db.raw('SUM(si.subtotal) as totalRevenue'),
        db.raw('SUM(si.cost_price * si.quantity) as totalCost')
      )
      .first();

    const totalRevenue = parseFloat(data.totalRevenue) || 0;
    const totalCost = parseFloat(data.totalCost) || 0;
    const grossProfit = totalRevenue - totalCost;
    const profitMargin = totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(2) : '0.00';

    res.json(successResponse({
      totalRevenue,
      totalCost,
      grossProfit,
      profitMargin
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/sales-by-category
router.get('/sales-by-category', requirePermission('reports.view_basic'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .join('products as p', 'si.product_id', 'p.id')
      .leftJoin('product_categories as c', 'p.category_id', 'c.id')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed')
      .where('p.organization_id', req.organizationId);

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const categories = await query
      .select(
        'c.id as category_id',
        db.raw("COALESCE(c.name, 'Uncategorized') as category_name"),
        db.raw('SUM(si.quantity) as total_quantity'),
        db.raw('SUM(si.subtotal) as total_revenue'),
        db.raw('COUNT(DISTINCT s.id) as transaction_count')
      )
      .groupBy('c.id', 'c.name')
      .orderBy('total_revenue', 'desc');

    const totalRevenue = categories.reduce((sum, c) => sum + parseFloat(c.total_revenue || 0), 0);
    const totalQuantity = categories.reduce((sum, c) => sum + parseInt(c.total_quantity || 0), 0);

    // Calculate cost for each category to get profit
    const categoryData = await Promise.all(categories.map(async (cat) => {
      // Get cost data for this category
      let costQuery = db('sale_items as si')
        .join('sales as s', 'si.sale_id', 's.id')
        .join('products as p', 'si.product_id', 'p.id')
        .leftJoin('product_categories as c', 'p.category_id', 'c.id')
        .where('s.sale_date', '>=', start)
        .where('s.sale_date', '<=', end)
        .where('s.status', 'completed')
        .where('p.organization_id', req.organizationId);

      if (cat.category_id) {
        costQuery = costQuery.where('c.id', cat.category_id);
      } else {
        costQuery = costQuery.whereNull('c.id');
      }

      if (branchFilter) {
        costQuery = costQuery.where('s.branch_id', branchFilter);
      }

      const costData = await costQuery
        .select(db.raw('COALESCE(SUM(si.cost_price * si.quantity), 0) as total_cost'))
        .first();

      const revenue = parseFloat(cat.total_revenue) || 0;
      const cost = parseFloat(costData?.total_cost) || 0;
      const profit = revenue - cost;
      const profitMargin = revenue > 0 ? ((profit / revenue) * 100).toFixed(1) : '0.0';
      const revenuePercentage = totalRevenue > 0 ? ((revenue / totalRevenue) * 100).toFixed(1) : '0.0';

      return {
        category: cat.category_name,
        quantity: parseInt(cat.total_quantity) || 0,
        revenue: revenue,
        profit: profit,
        profitMargin: profitMargin,
        revenuePercentage: revenuePercentage
      };
    }));

    res.json(successResponse({
      categories: categoryData,
      totalRevenue,
      totalQuantity,
      totalCategories: categories.length
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/batch-stock
router.get('/batch-stock', requirePermission('reports.view_basic', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const batches = await query
      .leftJoin('product_categories as c', 'p.category_id', 'c.id')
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
    const formattedBatches = batches.map(b => {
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
        costPrice: parseFloat(b.cost_price) || 0,
        sellingPrice: parseFloat(b.selling_price) || 0,
        expiryDate: b.expiry_date,
        expiryStatus,
        daysUntilExpiry
      };
    });

    const expiredBatches = formattedBatches.filter(b => b.expiryStatus === 'expired').length;
    const criticalBatches = formattedBatches.filter(b => b.expiryStatus === 'critical').length;

    const summary = {
      totalBatches: formattedBatches.length,
      totalProducts: new Set(batches.map(b => b.product_name)).size,
      totalUnits: formattedBatches.reduce((sum, b) => sum + (b.quantity || 0), 0),
      totalCostValue: formattedBatches.reduce((sum, b) => sum + (b.quantity * b.costPrice || 0), 0),
      totalRetailValue: formattedBatches.reduce((sum, b) => sum + (b.quantity * b.sellingPrice || 0), 0),
      expiredBatches,
      criticalBatches
    };

    res.json(successResponse({ batches: formattedBatches, summary }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/expiring
router.get('/expiring', requirePermission('reports.view_basic', 'inventory.view'), async (req, res, next) => {
  try {
    const { days = 90, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;
    const daysAhead = parseInt(days) || 90;

    const today = new Date().toISOString().split('T')[0];
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + daysAhead);
    const futureDateStr = futureDate.toISOString().split('T')[0];

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const rawItems = await query
      .where('i.expiry_date', '<=', futureDateStr)
      .select(
        'p.id as product_id',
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
    const items = rawItems.map(item => {
      const expiryDate = new Date(item.expiry_date);
      const daysUntilExpiry = Math.ceil((expiryDate - todayDate) / (1000 * 60 * 60 * 24));
      const isExpired = daysUntilExpiry < 0;

      return {
        id: item.product_id,
        name: item.name,
        genericName: item.generic_name,
        batchNumber: item.batch_number,
        expiryDate: item.expiry_date,
        currentStock: item.quantity_in_stock || 0,
        sellingPrice: parseFloat(item.selling_price) || 0,
        costPrice: parseFloat(item.cost_price) || 0,
        daysUntilExpiry,
        isExpired
      };
    });

    const expired = items.filter(item => item.isExpired);
    const expiringSoon = items.filter(item => !item.isExpired);

    // Return items as a flat array (that's what the frontend expects)
    res.json(successResponse(items));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/fefo-recommendations
router.get('/fefo-recommendations', requirePermission('reports.view_advanced', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    if (branchFilter) {
      query = query.where('i.branch_id', branchFilter);
    }

    const products = await query
      .select(
        'p.id',
        'p.name',
        'p.generic_name',
        'i.batch_number',
        'i.expiry_date',
        'i.quantity_in_stock',
        'i.selling_price'
      )
      .orderBy('i.expiry_date', 'asc');

    const productGroups = {};
    products.forEach(p => {
      if (!productGroups[p.id]) {
        productGroups[p.id] = {
          id: p.id,
          name: p.name,
          generic_name: p.generic_name,
          batches: []
        };
      }
      productGroups[p.id].batches.push({
        batch_number: p.batch_number,
        expiry_date: p.expiry_date,
        quantity: p.quantity_in_stock,
        sell_first: true
      });
    });

    const recommendations = Object.values(productGroups).filter(p => p.batches.length > 1);

    res.json(successResponse({
      products: recommendations,
      summary: {
        productsWithMultipleBatches: recommendations.length,
        totalBatches: products.length
      }
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/product-performance - Product performance metrics
router.get('/product-performance', requirePermission('reports.view_advanced'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id, limit = 50 } = req.query;
    const branchFilter = branch_id || req.branchId;
    const { start, end } = getDateRange(period);

    let query = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .join('products as p', 'si.product_id', 'p.id')
      .where('s.sale_date', '>=', start)
      .where('s.sale_date', '<=', end)
      .where('s.status', 'completed')
      .where('p.organization_id', req.organizationId);

    if (branchFilter) {
      query = query.where('s.branch_id', branchFilter);
    }

    const rawProducts = await query
      .select(
        'p.id',
        'p.name',
        'p.generic_name',
        db.raw('SUM(si.quantity) as quantity_sold'),
        db.raw('SUM(si.subtotal) as revenue'),
        db.raw('SUM(si.cost_price * si.quantity) as cost'),
        db.raw('SUM((si.unit_price - COALESCE(si.cost_price, 0)) * si.quantity) as profit')
      )
      .groupBy('p.id', 'p.name', 'p.generic_name')
      .orderBy('profit', 'desc')
      .limit(parseInt(limit));

    const products = rawProducts.map(p => {
      const revenue = parseFloat(p.revenue) || 0;
      const cost = parseFloat(p.cost) || 0;
      const profit = parseFloat(p.profit) || 0;
      const profitMargin = revenue > 0 ? ((profit / revenue) * 100) : 0;

      return {
        productId: p.id,
        name: p.name,
        genericName: p.generic_name,
        quantitySold: parseInt(p.quantity_sold) || 0,
        revenue,
        cost,
        profit,
        profitMargin: profitMargin.toFixed(1)
      };
    });

    // Calculate summary metrics
    const totalProducts = products.length;
    const totalProfit = products.reduce((sum, p) => sum + p.profit, 0);
    const totalRevenue = products.reduce((sum, p) => sum + p.revenue, 0);
    const avgProfitMargin = totalRevenue > 0 ? ((totalProfit / totalRevenue) * 100) : 0;

    // Find top and worst performers (by profit)
    const topPerformer = products.length > 0 ? products[0] : null;
    const worstPerformer = products.length > 0 ? products[products.length - 1] : null;

    res.json(successResponse({
      products,
      totalProducts,
      topPerformer,
      worstPerformer,
      avgProfitMargin: avgProfitMargin.toFixed(1),
      summary: {
        totalRevenue,
        totalProfit,
        avgProfitMargin: avgProfitMargin.toFixed(1)
      }
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/sales (original)
router.get('/sales', requirePermission('reports.view_basic', 'sales.view'), async (req, res, next) => {
  try {
    const { branch_id, date_from, date_to } = req.query;

    let query = db('sales as s')
      .leftJoin('users as u', 's.created_by', 'u.id');

    if (branch_id) {
      query = query.where('s.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('s.branch_id', req.branchId);
    }

    if (date_from) query = query.where('s.sale_date', '>=', date_from);
    if (date_to) query = query.where('s.sale_date', '<=', date_to);

    const summary = await query.clone()
      .select(
        db.raw('COUNT(*) as total_transactions'),
        db.raw('SUM(total_amount) as gross_sales'),
        db.raw('SUM(discount_amount) as total_discounts'),
        db.raw('SUM(refund_total) as total_refunds'),
        db.raw('SUM(net_amount) as net_sales')
      )
      .first();

    const byPaymentMethod = await query.clone()
      .select('payment_method')
      .count('* as count')
      .sum('total_amount as total')
      .groupBy('payment_method');

    const topProducts = await db('sale_items as si')
      .join('products as p', 'si.product_id', 'p.id')
      .join('sales as s', 'si.sale_id', 's.id')
      .where('p.organization_id', req.organizationId)
      .modify(qb => {
        if (branch_id) qb.where('s.branch_id', branch_id);
        if (date_from) qb.where('s.sale_date', '>=', date_from);
        if (date_to) qb.where('s.sale_date', '<=', date_to);
      })
      .select('p.id', 'p.name')
      .sum('si.quantity as quantity_sold')
      .sum('si.subtotal as revenue')
      .groupBy('p.id', 'p.name')
      .orderBy('quantity_sold', 'desc')
      .limit(10);

    res.json(successResponse({
      summary,
      by_payment_method: byPaymentMethod,
      top_products: topProducts
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/inventory (original)
router.get('/inventory', requirePermission('reports.view_basic', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id } = req.query;

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1);

    if (branch_id) {
      query = query.where('i.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('i.branch_id', req.branchId);
    }

    const stockValue = await query.clone()
      .select(
        db.raw('SUM(quantity_in_stock * cost_price) as total_cost_value'),
        db.raw('SUM(quantity_in_stock * selling_price) as total_retail_value'),
        db.raw('COUNT(DISTINCT product_id) as unique_products'),
        db.raw('SUM(quantity_in_stock) as total_units')
      )
      .first();

    const lowStock = await query.clone()
      .whereRaw('i.quantity_in_stock <= p.reorder_level')
      .select('p.id', 'p.name', 'i.quantity_in_stock', 'p.reorder_level', 'i.batch_number')
      .orderBy('i.quantity_in_stock', 'asc')
      .limit(20);

    const outOfStock = await query.clone()
      .where('i.quantity_in_stock', '<=', 0)
      .select('p.id', 'p.name', 'i.batch_number')
      .limit(20);

    res.json(successResponse({
      stock_value: stockValue,
      low_stock: lowStock,
      out_of_stock: outOfStock
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/expiry (original - keeping for backwards compatibility)
router.get('/expiry-details', requirePermission('reports.view_basic', 'inventory.view'), async (req, res, next) => {
  try {
    const { branch_id, days } = req.query;
    const daysAhead = parseInt(days) || 30;

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + daysAhead);

    let query = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0)
      .whereNotNull('i.expiry_date');

    if (branch_id) {
      query = query.where('i.branch_id', branch_id);
    } else if (req.branchId && req.user.role !== 'admin') {
      query = query.where('i.branch_id', req.branchId);
    }

    const expired = await query.clone()
      .where('i.expiry_date', '<', new Date().toISOString().split('T')[0])
      .select('p.id', 'p.name', 'i.batch_number', 'i.expiry_date', 'i.quantity_in_stock', 'i.selling_price')
      .orderBy('i.expiry_date', 'asc');

    const expiringSoon = await query.clone()
      .where('i.expiry_date', '>=', new Date().toISOString().split('T')[0])
      .where('i.expiry_date', '<=', futureDate.toISOString().split('T')[0])
      .select('p.id', 'p.name', 'i.batch_number', 'i.expiry_date', 'i.quantity_in_stock', 'i.selling_price')
      .orderBy('i.expiry_date', 'asc');

    const expiredValue = expired.reduce((sum, item) => sum + (item.quantity_in_stock * item.selling_price), 0);
    const expiringValue = expiringSoon.reduce((sum, item) => sum + (item.quantity_in_stock * item.selling_price), 0);

    res.json(successResponse({
      expired: { items: expired, count: expired.length, value: expiredValue },
      expiring_soon: { items: expiringSoon, count: expiringSoon.length, value: expiringValue, days_ahead: daysAhead }
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/dead-stock - Items with no sales in specified period
router.get('/dead-stock', requirePermission('reports.view_advanced', 'inventory.view'), async (req, res, next) => {
  try {
    const { days = 90, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - parseInt(days));

    // Get all inventory items
    let inventoryQuery = db('inventory as i')
      .join('products as p', 'i.product_id', 'p.id')
      .where('p.organization_id', req.organizationId)
      .where('i.is_active', 1)
      .where('i.quantity_in_stock', '>', 0);

    if (branchFilter) {
      inventoryQuery = inventoryQuery.where('i.branch_id', branchFilter);
    }

    const inventory = await inventoryQuery.select(
      'i.id',
      'i.product_id',
      'p.name as product_name',
      'p.generic_name',
      'i.batch_number',
      'i.quantity_in_stock',
      'i.cost_price',
      'i.selling_price',
      'i.expiry_date',
      'i.date_received'
    );

    // Get products that had sales in the period
    let salesQuery = db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .where('s.sale_date', '>=', cutoffDate.toISOString())
      .where('s.status', 'completed');

    if (branchFilter) {
      salesQuery = salesQuery.where('s.branch_id', branchFilter);
    }

    const soldProducts = await salesQuery
      .distinct('si.product_id')
      .pluck('si.product_id');

    const soldProductSet = new Set(soldProducts);

    // Filter out items that have been sold
    const deadStockItems = inventory.filter(item => !soldProductSet.has(item.product_id));

    // Get last sale date for each product
    const lastSaleDates = await db('sale_items as si')
      .join('sales as s', 'si.sale_id', 's.id')
      .where('s.status', 'completed')
      .whereIn('si.product_id', deadStockItems.map(i => i.product_id))
      .select('si.product_id')
      .max('s.sale_date as last_sale_date')
      .groupBy('si.product_id');

    const lastSaleDateMap = {};
    lastSaleDates.forEach(ls => {
      lastSaleDateMap[ls.product_id] = ls.last_sale_date;
    });

    // Group by product
    const productGroups = {};
    deadStockItems.forEach(item => {
      if (!productGroups[item.product_id]) {
        const lastSaleDate = lastSaleDateMap[item.product_id] || null;
        const daysSinceLastSale = lastSaleDate
          ? Math.ceil((new Date() - new Date(lastSaleDate)) / (1000 * 60 * 60 * 24))
          : null;

        productGroups[item.product_id] = {
          productId: item.product_id,
          productName: item.product_name,
          genericName: item.generic_name || '',
          category: 'Uncategorized', // Will need to add category join
          batches: [],
          totalQuantity: 0,
          totalCostValue: 0,
          totalRetailValue: 0,
          lastSaleDate,
          daysSinceLastSale
        };
      }

      productGroups[item.product_id].batches.push({
        batchNumber: item.batch_number,
        quantity: item.quantity_in_stock || 0,
        costPrice: parseFloat(item.cost_price) || 0,
        sellingPrice: parseFloat(item.selling_price) || 0,
        expiryDate: item.expiry_date
      });

      productGroups[item.product_id].totalQuantity += (item.quantity_in_stock || 0);
      productGroups[item.product_id].totalCostValue += ((item.quantity_in_stock || 0) * (parseFloat(item.cost_price) || 0));
      productGroups[item.product_id].totalRetailValue += ((item.quantity_in_stock || 0) * (parseFloat(item.selling_price) || 0));
    });

    const products = Object.values(productGroups);
    const totalCostValue = products.reduce((sum, p) => sum + p.totalCostValue, 0);
    const totalRetailValue = products.reduce((sum, p) => sum + p.totalRetailValue, 0);
    const totalUnits = products.reduce((sum, p) => sum + p.totalQuantity, 0);

    res.json(successResponse({
      products,
      summary: {
        totalProducts: products.length,
        totalUnits,
        totalCostValue,
        totalRetailValue,
        thresholdDays: parseInt(days)
      }
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/reports/period-comparison - Compare two periods
router.get('/period-comparison', requirePermission('reports.view_advanced'), async (req, res, next) => {
  try {
    const { period1 = 'week', period2 = 'month', branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    const periodLabels = {
      'today': 'Today',
      'yesterday': 'Yesterday',
      'week': 'Last 7 Days',
      'month': 'Last 30 Days',
      'quarter': 'Last 90 Days',
      'year': 'Last Year'
    };

    const getPeriodStats = async (period) => {
      const { start, end } = getDateRange(period);

      let salesQuery = db('sales')
        .where('sale_date', '>=', start)
        .where('sale_date', '<=', end)
        .where('status', 'completed');

      if (branchFilter) {
        salesQuery = salesQuery.where('branch_id', branchFilter);
      }

      const salesStats = await salesQuery
        .select(
          db.raw('COUNT(*) as total_transactions'),
          db.raw('COALESCE(SUM(total_amount), 0) as gross_sales'),
          db.raw('COALESCE(SUM(discount_amount), 0) as total_discounts'),
          db.raw('COALESCE(SUM(refund_total), 0) as total_refunds'),
          db.raw('COALESCE(SUM(net_amount), 0) as net_sales')
        )
        .first();

      // Get cost and items sold
      let costQuery = db('sale_items as si')
        .join('sales as s', 'si.sale_id', 's.id')
        .where('s.sale_date', '>=', start)
        .where('s.sale_date', '<=', end)
        .where('s.status', 'completed');

      if (branchFilter) {
        costQuery = costQuery.where('s.branch_id', branchFilter);
      }

      const costStats = await costQuery
        .select(
          db.raw('COALESCE(SUM(si.cost_price * si.quantity), 0) as total_cost'),
          db.raw('COALESCE(SUM(si.quantity), 0) as items_sold')
        )
        .first();

      const revenue = parseFloat(salesStats.gross_sales) || 0;
      const cost = parseFloat(costStats?.total_cost) || 0;
      const profit = revenue - cost;
      const transactions = parseInt(salesStats.total_transactions) || 0;
      const itemsSold = parseInt(costStats?.items_sold) || 0;
      const profitMargin = revenue > 0 ? ((profit / revenue) * 100).toFixed(1) : '0.0';
      const avgTransaction = transactions > 0 ? revenue / transactions : 0;

      return {
        label: periodLabels[period] || period,
        revenue,
        transactions,
        itemsSold,
        cost,
        profit,
        profitMargin,
        avgTransaction
      };
    };

    const [stats1, stats2] = await Promise.all([
      getPeriodStats(period1),
      getPeriodStats(period2)
    ]);

    // Calculate percentage changes
    const calculateChange = (current, previous) => {
      if (previous === 0) return current > 0 ? 100 : 0;
      return ((current - previous) / previous) * 100;
    };

    const comparison = {
      period1: stats1,
      period2: stats2,
      changes: {
        revenue: calculateChange(stats1.revenue, stats2.revenue).toFixed(1),
        transactions: calculateChange(stats1.transactions, stats2.transactions).toFixed(1),
        itemsSold: calculateChange(stats1.itemsSold, stats2.itemsSold).toFixed(1),
        profit: calculateChange(stats1.profit, stats2.profit).toFixed(1),
        avgTransaction: calculateChange(stats1.avgTransaction, stats2.avgTransaction).toFixed(1)
      }
    };

    res.json(successResponse(comparison));
  } catch (error) {
    next(error);
  }
});

export default router;
