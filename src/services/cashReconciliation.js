/**
 * Cash Reconciliation Service - API-Only Mode
 *
 * All cash reconciliation operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("cashReconciliation");

// Session status
export const SESSION_STATUS = {
	OPEN: "open",
	CLOSED: "closed",
};

// Variance thresholds
export const VARIANCE_THRESHOLDS = {
	ACCEPTABLE: 5,
	WARNING: 20,
	CRITICAL: 50,
};

/**
 * Open a new cash session (start of shift)
 */
export const openCashSession = async (sessionData) => {
	try {
		const { branchId, userId, openingBalance, notes } = sessionData;

		if (!branchId) throw new Error("Branch ID is required");
		if (!userId) throw new Error("User ID is required");
		if (openingBalance === undefined || openingBalance < 0) {
			throw new Error("Valid opening balance is required");
		}

		const response = await api.cashSessions.open({
			opening_balance: parseFloat(openingBalance),
			opening_notes: notes?.trim() || null,
		});

		return response.data;
	} catch (error) {
		log.error("Error opening cash session:", error);
		throw error;
	}
};

/**
 * Get current open session for user
 */
export const getCurrentSession = async (branchId, userId) => {
	try {
		if (!branchId || !userId) {
			log.warn("getCurrentSession: branchId and userId are required");
			return null;
		}

		const response = await api.get("/cash-sessions/current");
		return response.data;
	} catch (error) {
		if (error.status === 404) {
			return null;
		}
		log.error("Error getting current session:", error);
		throw error;
	}
};

/**
 * The cash a session's drawer should hold, worked out by the server with the
 * same rule the close uses (for a closed session: the figures it was closed
 * with). { openingBalance, cashSales, cashRefunds, expectedBalance,
 * transactionCount, refundCount, salesCount, status }
 */
export const getSessionExpected = async (sessionId) => {
	try {
		const response = await api.get(`/cash-sessions/${sessionId}/expected`);
		return response.data;
	} catch (error) {
		log.error("Error getting expected cash:", error);
		throw error;
	}
};

/**
 * A till's pay-ins and pay-outs, newest first: [{ id, direction: 'in' | 'out',
 * amount, reason, user_name, created_at }]
 */
export const getSessionMovements = async (sessionId) => {
	try {
		const response = await api.get(`/cash-sessions/${sessionId}/movements`);
		return response.data || [];
	} catch (error) {
		log.error("Error getting pay-ins and pay-outs:", error);
		throw error;
	}
};

/**
 * Record cash put into the drawer (direction 'in') or taken out of it
 * ('out') for another reason than a sale: { amount (cedis), reason }
 */
export const recordCashMovement = async (sessionId, { direction, amount, reason }) => {
	try {
		const response = await api.post(`/cash-sessions/${sessionId}/movements`, { direction, amount, reason });
		return response.data;
	} catch (error) {
		log.error("Error recording a pay-in or pay-out:", error);
		throw error;
	}
};

const NO_REFUNDS = { count: 0, cashTotal: 0 };

/**
 * Cash sales made and cash refunds paid out today while no cash session was
 * open, so no cash-up counts them: { count, cashTotal, scope, refunds:
 * { count, cashTotal } } (count and cashTotal are the sales; scope 'own' =
 * the user's own, 'branch' = the whole branch's)
 */
export const getSalesWithoutSession = async (branchId) => {
	try {
		if (!branchId) {
			return { count: 0, cashTotal: 0, scope: "own", refunds: { ...NO_REFUNDS } };
		}
		const response = await api.get("/cash-sessions/sales-without-session", {
			branch_id: branchId,
		});
		const data = response.data || { count: 0, cashTotal: 0, scope: "own" };
		return { ...data, refunds: data.refunds || { ...NO_REFUNDS } };
	} catch (error) {
		log.error("Error getting sales made without a cash session:", error);
		throw error;
	}
};

/**
 * The till a refund of this sale is paid from, as the server books it (the
 * user's own open till in the sale's branch, otherwise that branch's most
 * recently opened one): { till: { id, sessionNumber, userName, own } | null,
 * cashRefundNeedsTill, sale: { totalAmount, cashPaid, refundedSoFar } }.
 * cashRefundNeedsTill: the pharmacy refuses a refund that pays out cash while
 * no till is open ("Require cash session", with Cash Reconciliation).
 */
export const getRefundTill = async (saleId) => {
	try {
		const response = await api.get("/cash-sessions/till", { sale_id: saleId });
		return response.data || null;
	} catch (error) {
		log.error("Error getting the till for a refund:", error);
		throw error;
	}
};

/**
 * Close cash session (end of shift). The server works out the expected cash
 * and the difference; the result shows its figures.
 */
export const closeCashSession = async (sessionId, closingData) => {
	try {
		// denominations: { id: pieces } (backend/src/constants/denominations.js);
		// varianceReason: why the count is off (1.5.0)
		const { closingBalance, denominations, notes, varianceReason } = closingData;

		if (!denominations && (closingBalance === undefined || closingBalance < 0)) {
			throw new Error("Valid closing balance is required");
		}

		const response = await api.post(`/cash-sessions/${sessionId}/close`, {
			...(denominations ? { denominations } : { closing_balance: parseFloat(closingBalance) }),
			closing_notes: notes?.trim() || null,
			variance_reason: varianceReason?.trim() || undefined,
		});

		const result = response.data;

		return {
			sessionId,
			openingBalance: result.opening_balance,
			closingBalance: result.closing_balance,
			expectedBalance: result.expected_balance,
			variance: result.variance,
			cashSales: result.cash_sales,
			cashRefunds: result.cash_refunds,
			varianceStatus: getVarianceStatus(Math.abs(result.variance || 0)),
			// 'pending': off by more than Settings' tolerance, for review
			reviewStatus: result.review_status ?? null,
			blindCount: Boolean(result.blind_count),
		};
	} catch (error) {
		log.error("Error closing cash session:", error);
		throw error;
	}
};

/**
 * Get variance status based on amount
 */
export const getVarianceStatus = (absVariance) => {
	if (absVariance <= VARIANCE_THRESHOLDS.ACCEPTABLE) {
		return { level: "acceptable", label: "Acceptable", variant: "success" };
	}
	if (absVariance <= VARIANCE_THRESHOLDS.WARNING) {
		return { level: "warning", label: "Warning", variant: "warning" };
	}
	return { level: "critical", label: "Critical", variant: "danger" };
};

/**
 * Get session history
 */
/**
 * Is there a till this user should close (their own open session, or, for
 * a user who closes other tills, any open session in the branch)? Used to
 * keep Cash Reconciliation reachable while the feature is switched off.
 */
export const hasTillToClose = async ({ branchId, userId, canUseTill, canCloseOthers }) => {
	if (canUseTill && (await getCurrentSession(branchId, userId))) return true;
	if (!canCloseOthers) return false;
	const open = await getSessionHistory(branchId, { status: "open", limit: 1 });
	return open.length > 0;
};

export const getSessionHistory = async (branchId, options = {}) => {
	try {
		if (!branchId) {
			return [];
		}

		// review: 'pending' for tills waiting for review
		const { userId, status, review, startDate, endDate, limit = 50 } = options;

		const response = await api.cashSessions.list({
			branch_id: branchId,
			user_id: userId,
			status,
			review,
			start_date: startDate,
			end_date: endDate,
			limit,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error getting session history:", error);
		throw error;
	}
};

// Stats with no closed session to count
export const EMPTY_STATS = Object.freeze({
	totalSessions: 0,
	totalCashHandled: 0,
	netVariance: 0,
	totalShort: 0,
	totalOver: 0,
	sessionsShort: 0,
	sessionsOver: 0,
	sessionsWithVariance: 0,
	averageVariance: 0,
	accuracyRate: null,
	pendingReviews: 0,
});

/**
 * Totals over the sessions closed in the period (only the user's own
 * sessions without cash_sessions.view_all). Differences are signed:
 * netVariance is over minus short. accuracyRate is null when no session
 * can be rated.
 */
export const getReconciliationStats = async (branchId, period = "month") => {
	try {
		if (!branchId) {
			return { ...EMPTY_STATS };
		}

		const response = await api.get("/cash-sessions/stats", {
			branch_id: branchId,
			period,
		});

		return response.data || { ...EMPTY_STATS };
	} catch (error) {
		log.error("Error getting reconciliation stats:", error);
		throw error;
	}
};

/**
 * Review a till closed further off than Settings' tolerance
 * (cash_sessions.review_variances): what was found or done
 */
export const reviewCashSession = async (sessionId, notes) => {
	const response = await api.post(`/cash-sessions/${sessionId}/review`, { notes: notes?.trim() || "" });
	return response.data;
};

export default {
	SESSION_STATUS,
	VARIANCE_THRESHOLDS,
	openCashSession,
	getCurrentSession,
	getSessionExpected,
	getSalesWithoutSession,
	getRefundTill,
	closeCashSession,
	getVarianceStatus,
	getSessionHistory,
	getReconciliationStats,
};
