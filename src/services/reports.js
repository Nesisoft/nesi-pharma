/**
 * Reports Service - API-Only Mode
 *
 * All report operations go through the backend API.
 * No IndexedDB caching or fallback.
 *
 * Periods (today, yesterday, week, month, quarter, year) are local days
 * worked out by the backend (backend/src/services/reportPeriods.js).
 * Sales figures: totalRevenue is gross sales by sale date, totalRefunds the
 * refunds made in the period, netRevenue = totalRevenue - totalRefunds.
 * Cost, profit and margin are only returned with reports.view_financial.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("reports");

/**
 * Sales Summary Report
 */
export const getSalesSummary = async (branchId, period = "month") => {
	try {
		const response = await api.get("/reports/sales-summary", { period });
		return (
			response.data || {
				totalRevenue: 0,
				totalRefunds: 0,
				refundCount: 0,
				netRevenue: 0,
				totalTransactions: 0,
				averageTransaction: 0,
				paymentBreakdown: {},
				dailyTrend: [],
			}
		);
	} catch (error) {
		log.error("Error getting sales summary:", error);
		throw error;
	}
};

/**
 * Top Selling Products Report
 */
export const getTopSellingProducts = async (
	branchId,
	period = "month",
	limit = 10
) => {
	try {
		const response = await api.get("/reports/top-products", { period, limit });
		return response.data || [];
	} catch (error) {
		log.error("Error getting top selling products:", error);
		throw error;
	}
};

/**
 * Low Stock Report: products with some sellable stock at or below their
 * reorder level (one row per product)
 */
export const getLowStockReport = async () => {
	try {
		const response = await api.get("/reports/low-stock");
		return response.data || [];
	} catch (error) {
		log.error("Error getting low stock report:", error);
		throw error;
	}
};

/**
 * Expiring Products Report: batches expiring within daysThreshold days, or
 * without it Settings > System "Expiring Soon (days)" (the server reads it)
 */
export const getExpiringProductsReport = async (branchId, daysThreshold) => {
	try {
		const response = await api.get(
			"/reports/expiring",
			daysThreshold === undefined ? {} : { days: daysThreshold }
		);
		return response.data || [];
	} catch (error) {
		log.error("Error getting expiring products report:", error);
		throw error;
	}
};

/**
 * Out of Stock Report
 */
export const getOutOfStockReport = async (branchId) => {
	try {
		const response = await api.get("/reports/out-of-stock");
		return response.data || [];
	} catch (error) {
		log.error("Error getting out of stock report:", error);
		throw error;
	}
};

/**
 * Inventory Value Report
 */
export const getInventoryValueReport = async (branchId) => {
	try {
		const response = await api.get("/reports/inventory-value");
		return (
			response.data || {
				totalCostValue: 0,
				totalRetailValue: 0,
				potentialProfit: 0,
				totalItems: 0,
				totalUnits: 0,
				categoryBreakdown: {},
				items: [],
			}
		);
	} catch (error) {
		log.error("Error getting inventory value report:", error);
		throw error;
	}
};

/**
 * Sales by Hour Report
 */
export const getSalesByHourReport = async (branchId, period = "week") => {
	try {
		const response = await api.get("/reports/sales-by-hour", { period });
		return (
			response.data ||
			Array(24)
				.fill(null)
				.map((_, hour) => ({
					hour,
					label: `${hour.toString().padStart(2, "0")}:00`,
					transactions: 0,
					revenue: 0,
				}))
		);
	} catch (error) {
		log.error("Error getting sales by hour report:", error);
		throw error;
	}
};

/**
 * Profit Margin Report
 */
export const getProfitMarginReport = async (branchId, period = "month") => {
	try {
		const response = await api.get("/reports/profit-margin", { period });
		return (
			response.data || {
				totalRevenue: 0,
				totalCost: 0,
				grossProfit: 0,
				profitMargin: "0.00",
			}
		);
	} catch (error) {
		log.error("Error getting profit margin report:", error);
		throw error;
	}
};

/**
 * Sales by Category Report
 */
export const getSalesByCategoryReport = async (branchId, period = "month") => {
	try {
		const response = await api.get("/reports/sales-by-category", { period });
		return (
			response.data || {
				categories: [],
				totalRevenue: 0,
				totalQuantity: 0,
				totalCategories: 0,
			}
		);
	} catch (error) {
		log.error("Error getting sales by category report:", error);
		throw error;
	}
};

/**
 * Batch-wise Stock Report
 */
export const getBatchWiseStockReport = async (branchId) => {
	try {
		const response = await api.get("/reports/batch-stock");
		return response.data || { batches: [], summary: {} };
	} catch (error) {
		log.error("Error getting batch-wise stock report:", error);
		throw error;
	}
};

/**
 * Period Comparison Report: a period against the same number of days just
 * before it (compareTo "previous") or the same dates a year earlier
 * ("last_year")
 */
export const getPeriodComparisonReport = async (
	branchId,
	period = "week",
	compareTo = "previous"
) => {
	try {
		const response = await api.get("/reports/period-comparison", {
			period,
			compare_to: compareTo,
		});
		return response.data || { period1: {}, period2: {}, changes: {} };
	} catch (error) {
		log.error("Error getting period comparison report:", error);
		throw error;
	}
};

/**
 * Dead Stock Report
 */
export const getDeadStockReport = async (branchId, daysThreshold = 90) => {
	try {
		const response = await api.get("/reports/dead-stock", {
			days: daysThreshold,
		});
		return response.data || { products: [], summary: {} };
	} catch (error) {
		log.error("Error getting dead stock report:", error);
		throw error;
	}
};

/**
 * FEFO Recommendations Report
 */
export const getFEFORecommendations = async (branchId) => {
	try {
		const response = await api.get("/reports/fefo-recommendations");
		return response.data || { products: [], summary: {} };
	} catch (error) {
		log.error("Error getting FEFO recommendations:", error);
		throw error;
	}
};

/**
 * Daily Sales Trend
 */
export const getDailySalesTrend = async (branchId, days = 7) => {
	try {
		const response = await api.get("/reports/daily-trend", { days });
		return response.data || [];
	} catch (error) {
		log.error("Error getting daily sales trend:", error);
		throw error;
	}
};

/**
 * Profit Analysis
 */
export const getProfitAnalysis = async (branchId, period = "month") => {
	try {
		const response = await api.get("/reports/profit-analysis", { period });
		return (
			response.data || {
				totalRevenue: 0,
				totalRefunds: 0,
				netRevenue: 0,
				totalCost: 0,
				grossProfit: 0,
				profitMargin: null,
				avgDailyProfit: 0,
				avgDailyRevenue: 0,
				transactions: 0,
				itemsSold: 0,
				revenueGrowth: null,
				profitGrowth: null,
			}
		);
	} catch (error) {
		log.error("Error getting profit analysis:", error);
		throw error;
	}
};

/**
 * Category Breakdown
 */
export const getCategoryBreakdown = async (branchId, period = "month") => {
	try {
		const response = await api.get("/reports/category-breakdown", { period });
		return response.data || [];
	} catch (error) {
		log.error("Error getting category breakdown:", error);
		throw error;
	}
};

/**
 * Product Performance Metrics
 */
export const getProductPerformanceMetrics = async (
	branchId,
	period = "month"
) => {
	try {
		const response = await api.get("/reports/product-performance", { period });
		return (
			response.data || {
				products: [],
				totalProducts: 0,
				topPerformer: null,
				worstPerformer: null,
				avgProfitMargin: 0,
			}
		);
	} catch (error) {
		log.error("Error getting product performance metrics:", error);
		throw error;
	}
};

export default {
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
