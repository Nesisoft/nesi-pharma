/**
 * Expiry Alerts Service - API-Only Mode
 *
 * All expiry alert operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("expiryAlerts");

// Time range options for expiry alerts
export const EXPIRY_RANGES = {
	EXPIRED: "expired",
	CRITICAL: "critical",
	WARNING: "warning",
	UPCOMING: "upcoming",
};

export const EXPIRY_RANGE_LABELS = {
	[EXPIRY_RANGES.EXPIRED]: "Expired",
	[EXPIRY_RANGES.CRITICAL]: "Expires in 7 days",
	[EXPIRY_RANGES.WARNING]: "Expires in 30 days",
	[EXPIRY_RANGES.UPCOMING]: "Expires later, within the Expiring Soon days",
};

// Upcoming ends at Settings > System "Expiring Soon (days)" (default 90; the
// summary's upcoming.days says where), at least 30
export const EXPIRY_RANGE_DAYS = {
	[EXPIRY_RANGES.EXPIRED]: 0,
	[EXPIRY_RANGES.CRITICAL]: 7,
	[EXPIRY_RANGES.WARNING]: 30,
	[EXPIRY_RANGES.UPCOMING]: 90,
};

// ?branch_id= only for another branch (null: the user's own, the server's choice)
const withBranch = (branch, params = {}) => (branch ? { ...params, branch_id: branch } : params);

/**
 * Get all expiring/expired inventory items. `branch`: another branch to look
 * at (cloud phase 4), or null for the user's own.
 */
export const getExpiryAlerts = async (branch, options = {}) => {
	try {
		const { range = "all", searchTerm, includeZeroStock = false } = options;

		const response = await api.get("/alerts/expiry", withBranch(branch, {
			range,
			search: searchTerm,
			include_zero_stock: includeZeroStock,
		}));

		return response.data || [];
	} catch (error) {
		log.error("Error getting expiry alerts:", error);
		throw error;
	}
};

/**
 * Get expiry summary stats (`branch` as for getExpiryAlerts)
 */
export const getExpirySummary = async (branch = null) => {
	try {
		const response = await api.get("/alerts/expiry/summary", withBranch(branch));
		return (
			response.data || {
				expired: { count: 0, value: 0, units: 0 },
				critical: { count: 0, value: 0, units: 0 },
				warning: { count: 0, value: 0, units: 0 },
				upcoming: { count: 0, value: 0, units: 0 },
				total: { count: 0, value: 0, units: 0 },
			}
		);
	} catch (error) {
		log.error("Error getting expiry summary:", error);
		throw error;
	}
};

/**
 * Get products expiring within a specific date range
 */
export const getExpiringBetween = async (branchId, startDate, endDate) => {
	try {
		const response = await api.get("/alerts/expiry/between", {
			start_date: startDate?.toISOString(),
			end_date: endDate?.toISOString(),
		});
		return response.data || [];
	} catch (error) {
		log.error("Error getting expiring products:", error);
		throw error;
	}
};

/**
 * Mark expired items for disposal
 */
export const markForDisposal = async (
	inventoryId,
	branchId,
	userId,
	reason = "expired"
) => {
	try {
		const response = await api.post(`/inventory/${inventoryId}/dispose`, {
			reason,
		});
		return response.data || { success: true, disposedQuantity: 0 };
	} catch (error) {
		log.error("Error marking for disposal:", error);
		throw error;
	}
};

export default {
	EXPIRY_RANGES,
	EXPIRY_RANGE_LABELS,
	EXPIRY_RANGE_DAYS,
	getExpiryAlerts,
	getExpirySummary,
	getExpiringBetween,
	markForDisposal,
};
