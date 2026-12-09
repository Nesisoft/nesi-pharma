/**
 * Low Stock Alerts Service - API-Only Mode
 *
 * All low stock alert operations go through the backend API.
 * No IndexedDB caching or fallback.
 *
 * Rows are per product, on sellable stock (active, unexpired batches). The
 * rule (out of stock / critical / low) lives in one place, shared with the
 * backend: backend/src/constants/stockLevels.js.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";
import {
	STOCK_STATUS,
	STOCK_STATUS_LABELS,
	CRITICAL_SHARE,
	DEFAULT_REORDER_LEVEL,
	stockStatus,
	needsReorder,
} from "../../backend/src/constants/stockLevels.js";

export {
	STOCK_STATUS,
	STOCK_STATUS_LABELS,
	CRITICAL_SHARE,
	DEFAULT_REORDER_LEVEL,
	stockStatus,
	needsReorder,
};

const log = createLogger("lowStockAlerts");

const EMPTY_TALLY = { count: 0, restock_cost: null };

// ?branch_id= only for another branch (null: the user's own, the server's choice)
const withBranch = (branch, params = {}) => (branch ? { ...params, branch_id: branch } : params);

/**
 * Get all low stock alerts (status: all, out_of_stock, critical or low).
 * `branch`: another branch to look at (cloud phase 4), or null for the
 * user's own.
 */
export const getLowStockAlerts = async (branch, options = {}) => {
	try {
		const { status = "all", searchTerm } = options;

		const response = await api.get("/alerts/stock", withBranch(branch, {
			status,
			search: searchTerm || undefined,
		}));

		return response.data || [];
	} catch (error) {
		log.error("Error getting low stock alerts:", error);
		throw error;
	}
};

/**
 * Get low stock summary stats: { out_of_stock, critical, low, total }, each
 * { count, restock_cost } (restock_cost is null without cost-price access)
 */
export const getLowStockSummary = async (branch = null) => {
	try {
		const response = await api.get("/alerts/stock/summary", withBranch(branch));
		return (
			response.data || {
				out_of_stock: EMPTY_TALLY,
				critical: EMPTY_TALLY,
				low: EMPTY_TALLY,
				total: EMPTY_TALLY,
			}
		);
	} catch (error) {
		log.error("Error getting low stock summary:", error);
		throw error;
	}
};

/**
 * Generate reorder list (`branch` as for getLowStockAlerts)
 */
export const generateReorderList = async (branch = null) => {
	try {
		const response = await api.get("/alerts/stock/reorder-list", withBranch(branch));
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
