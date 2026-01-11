/**
 * Reports Service - API-Only Mode
 *
 * All report operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

/**
 * Get date range helpers
 */
export const getDateRange = (period) => {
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

/**
 * Sales Summary Report
 */
export const getSalesSummary = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/reports/sales-summary', { period });
    return response.data || {
      totalRevenue: 0,
      totalRefunds: 0,
      netRevenue: 0,
      totalTransactions: 0,
      averageTransaction: 0,
      paymentBreakdown: {},
      dailyTrend: [],
    };
  } catch (error) {
    console.error('Error getting sales summary:', error);
    throw error;
  }
};

/**
 * Top Selling Products Report
 */
export const getTopSellingProducts = async (branchId, period = 'month', limit = 10) => {
  try {
    const response = await api.get('/reports/top-products', { period, limit });
    return response.data || [];
  } catch (error) {
    console.error('Error getting top selling products:', error);
    throw error;
  }
};

/**
 * Low Stock Report
 */
export const getLowStockReport = async (branchId, threshold = 10) => {
  try {
    const response = await api.get('/reports/low-stock', { threshold });
    return response.data || [];
  } catch (error) {
    console.error('Error getting low stock report:', error);
    throw error;
  }
};

/**
 * Expiring Products Report
 */
export const getExpiringProductsReport = async (branchId, daysThreshold = 90) => {
  try {
    const response = await api.get('/reports/expiring', { days: daysThreshold });
    return response.data || [];
  } catch (error) {
    console.error('Error getting expiring products report:', error);
    throw error;
  }
};

/**
 * Out of Stock Report
 */
export const getOutOfStockReport = async (branchId) => {
  try {
    const response = await api.get('/reports/out-of-stock');
    return response.data || [];
  } catch (error) {
    console.error('Error getting out of stock report:', error);
    throw error;
  }
};

/**
 * Inventory Value Report
 */
export const getInventoryValueReport = async (branchId) => {
  try {
    const response = await api.get('/reports/inventory-value');
    return response.data || {
      totalCostValue: 0,
      totalRetailValue: 0,
      potentialProfit: 0,
      totalItems: 0,
      totalUnits: 0,
      categoryBreakdown: {},
      items: [],
    };
  } catch (error) {
    console.error('Error getting inventory value report:', error);
    throw error;
  }
};

/**
 * Sales by Hour Report
 */
export const getSalesByHourReport = async (branchId, period = 'week') => {
  try {
    const response = await api.get('/reports/sales-by-hour', { period });
    return response.data || Array(24).fill(null).map((_, hour) => ({
      hour,
      label: `${hour.toString().padStart(2, '0')}:00`,
      transactions: 0,
      revenue: 0,
    }));
  } catch (error) {
    console.error('Error getting sales by hour report:', error);
    throw error;
  }
};

/**
 * Profit Margin Report
 */
export const getProfitMarginReport = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/reports/profit-margin', { period });
    return response.data || {
      totalRevenue: 0,
      totalCost: 0,
      grossProfit: 0,
      profitMargin: '0.00',
    };
  } catch (error) {
    console.error('Error getting profit margin report:', error);
    throw error;
  }
};

/**
 * Sales by Category Report
 */
export const getSalesByCategoryReport = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/reports/sales-by-category', { period });
    return response.data || {
      categories: [],
      totalRevenue: 0,
      totalQuantity: 0,
      totalCategories: 0,
    };
  } catch (error) {
    console.error('Error getting sales by category report:', error);
    throw error;
  }
};

/**
 * Batch-wise Stock Report
 */
export const getBatchWiseStockReport = async (branchId) => {
  try {
    const response = await api.get('/reports/batch-stock');
    return response.data || { batches: [], summary: {} };
  } catch (error) {
    console.error('Error getting batch-wise stock report:', error);
    throw error;
  }
};

/**
 * Period Comparison Report
 */
export const getPeriodComparisonReport = async (branchId, period1, period2) => {
  try {
    const response = await api.get('/reports/period-comparison', { period1, period2 });
    return response.data || { period1: {}, period2: {}, changes: {} };
  } catch (error) {
    console.error('Error getting period comparison report:', error);
    throw error;
  }
};

/**
 * Dead Stock Report
 */
export const getDeadStockReport = async (branchId, daysThreshold = 90) => {
  try {
    const response = await api.get('/reports/dead-stock', { days: daysThreshold });
    return response.data || { products: [], summary: {} };
  } catch (error) {
    console.error('Error getting dead stock report:', error);
    throw error;
  }
};

/**
 * FEFO Recommendations Report
 */
export const getFEFORecommendations = async (branchId) => {
  try {
    const response = await api.get('/reports/fefo-recommendations');
    return response.data || { products: [], summary: {} };
  } catch (error) {
    console.error('Error getting FEFO recommendations:', error);
    throw error;
  }
};

/**
 * Daily Sales Trend
 */
export const getDailySalesTrend = async (branchId, days = 7) => {
  try {
    const response = await api.get('/reports/daily-trend', { days });
    return response.data || [];
  } catch (error) {
    console.error('Error getting daily sales trend:', error);
    throw error;
  }
};

/**
 * Profit Analysis
 */
export const getProfitAnalysis = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/reports/profit-analysis', { period });
    return response.data || {
      totalRevenue: 0,
      totalCost: 0,
      grossProfit: 0,
      profitMargin: '0.0',
      avgDailyProfit: 0,
      avgDailyRevenue: 0,
      transactions: 0,
      itemsSold: 0,
      revenueGrowth: '0.0',
      profitGrowth: '0.0',
    };
  } catch (error) {
    console.error('Error getting profit analysis:', error);
    throw error;
  }
};

/**
 * Category Breakdown
 */
export const getCategoryBreakdown = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/reports/category-breakdown', { period });
    return response.data || [];
  } catch (error) {
    console.error('Error getting category breakdown:', error);
    throw error;
  }
};

/**
 * Product Performance Metrics
 */
export const getProductPerformanceMetrics = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/reports/product-performance', { period });
    return response.data || {
      products: [],
      totalProducts: 0,
      topPerformer: null,
      worstPerformer: null,
      avgProfitMargin: 0,
    };
  } catch (error) {
    console.error('Error getting product performance metrics:', error);
    throw error;
  }
};

export default {
  getDateRange,
  getSalesSummary,
  getTopSellingProducts,
  getLowStockReport,
  getExpiringProductsReport,
  getOutOfStockReport,
  getInventoryValueReport,
  getSalesByHourReport,
  getProfitMarginReport,
  getSalesByCategoryReport,
  getBatchWiseStockReport,
  getPeriodComparisonReport,
  getDeadStockReport,
  getFEFORecommendations,
  getDailySalesTrend,
  getProfitAnalysis,
  getCategoryBreakdown,
  getProductPerformanceMetrics,
};
