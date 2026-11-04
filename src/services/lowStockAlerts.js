/**
 * Low Stock Alerts Service - API-Only Mode
 *
 * All low stock alert operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("lowStockAlerts");

// Stock status categories
export const STOCK_STATUS = {
	OUT_OF_STOCK: "out_of_stock",
	CRITICAL: "critical",
	LOW: "low",
	ADEQUATE: "adequate",
};

export const STOCK_STATUS_LABELS = {
	[STOCK_STATUS.OUT_OF_STOCK]: "Out of Stock",
	[STOCK_STATUS.CRITICAL]: "Critical",
	[STOCK_STATUS.LOW]: "Low Stock",
	[STOCK_STATUS.ADEQUATE]: "Adequate",
};

/**
 * Get all low stock alerts
 */
export const getLowStockAlerts = async (branchId, options = {}) => {
	try {
		const { status = "all", searchTerm } = options;

		const response = await api.get("/alerts/stock", {
			status,
			search: searchTerm,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error getting low stock alerts:", error);
		throw error;
	}
};

/**
 * Get low stock summary stats
 */
export const getLowStockSummary = async (branchId) => {
	try {
		const response = await api.get("/alerts/stock/summary");
		return (
			response.data || {
				out_of_stock: { count: 0, restock_cost: 0 },
				critical: { count: 0, restock_cost: 0 },
				low: { count: 0, restock_cost: 0 },
				total: { count: 0, restock_cost: 0 },
			}
		);
	} catch (error) {
		log.error("Error getting low stock summary:", error);
		throw error;
	}
};

/**
 * Generate reorder list
 */
export const generateReorderList = async (branchId) => {
	try {
		const response = await api.get("/alerts/stock/reorder-list");
		return response.data || [];
	} catch (error) {
		log.error("Error generating reorder list:", error);
		throw error;
	}
};

export default {
	STOCK_STATUS,
	STOCK_STATUS_LABELS,
	getLowStockAlerts,
	getLowStockSummary,
	generateReorderList,
};
