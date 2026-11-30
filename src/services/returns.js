/**
 * Returns & Refunds Service - API-Only Mode
 *
 * All return operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";
import { roundMoney } from "../utils/money";

const log = createLogger("returns");

// Refund reason options
export const REFUND_REASONS = {
	DAMAGED_PRODUCT: "damaged_product",
	WRONG_PRODUCT: "wrong_product",
	EXPIRED_PRODUCT: "expired_product",
	CUSTOMER_REQUEST: "customer_request",
	OVERCHARGE: "overcharge",
	OTHER: "other",
};

export const REFUND_REASON_LABELS = {
	[REFUND_REASONS.DAMAGED_PRODUCT]: "Damaged Product",
	[REFUND_REASONS.WRONG_PRODUCT]: "Wrong Product Dispensed",
	[REFUND_REASONS.EXPIRED_PRODUCT]: "Expired Product",
	[REFUND_REASONS.CUSTOMER_REQUEST]: "Customer Request",
	[REFUND_REASONS.OVERCHARGE]: "Overcharge/Pricing Error",
	[REFUND_REASONS.OTHER]: "Other",
};

/**
 * The cash a refund pays out of the drawer, by the rule cash-up uses
 * (backend services/cashSessions.js cashPaidOutOnRefund): all of a cash
 * refund; for original_method the sale's cash share of it, worked out over
 * the sale's refunds so far; nothing for store credit.
 * sale: { totalAmount, cashPaid, refundedSoFar } (GET /cash-sessions/till)
 */
export const refundCashPaidOut = ({ method, amount, sale }) => {
	const refund = roundMoney(amount);
	if (method === "cash") return refund;
	if (method !== "original_method" || !sale) return 0;
	const saleTotal = Number(sale.totalAmount) || 0;
	if (saleTotal <= 0) return 0;
	const cash = Number(sale.cashPaid) || 0;
	const before = Math.max(Number(sale.refundedSoFar) || 0, 0);
	const cashShareOf = (refunded) => roundMoney(cash * Math.min(refunded / saleTotal, 1));
	return roundMoney(cashShareOf(before + refund) - cashShareOf(before));
};

/**
 * What a refund of these lines would pay back (POST /returns/preview): the
 * server's own amounts, after line and cart discounts and earlier refunds,
 * the same the refund will book.
 * items: [{ saleItemId, quantityToReturn }]
 * Returns { totalRefundAmount, isFullRefund, lineAmounts: { [saleItemId]: amount } }
 */
export const previewRefund = async ({ saleId, items }) => {
	const response = await api.returns.preview({
		sale_id: saleId,
		items: items.map((item) => ({
			sale_item_id: item.saleItemId,
			quantity_returned: item.quantityToReturn,
		})),
	});
	const data = response.data || {};
	const lineAmounts = {};
	for (const line of data.items || []) {
		lineAmounts[line.sale_item_id] = roundMoney((lineAmounts[line.sale_item_id] || 0) + Number(line.refund_amount));
	}
	return {
		totalRefundAmount: Number(data.total_refund_amount) || 0,
		isFullRefund: Boolean(data.is_full_refund),
		lineAmounts,
		// Above Settings' limit for this user: a supervisor approves it first
		needsApproval: Boolean(data.needs_approval),
	};
};

/**
 * Get sale details for refund processing
 */
export const getSaleForRefund = async (saleId) => {
	try {
		const response = await api.sales.get(saleId);
		const sale = response.data;

		if (sale.status === "refunded") {
			throw new Error("This sale has already been fully refunded");
		}

		// Process items to calculate max returnable quantity, in the unit each
		// line was sold in (whole packs on a line sold in packs; the server
		// takes quantity_returned in that unit too)
		const processedItems = (sale.items || []).map((item) => {
			const size = Number(item.pack_size) || 1;
			const quantity = item.sold_quantity ?? (parseFloat(item.quantity) || 0) / size;
			const quantityRefunded = item.sold_quantity_refunded ?? (parseFloat(item.quantity_refunded) || 0) / size;
			const maxReturnable = quantity - quantityRefunded;

			return {
				...item,
				product_name: item.pack_name ? `${item.product_name} - ${item.pack_name} of ${size}` : item.product_name,
				quantity: quantity,
				quantity_refunded: quantityRefunded,
				max_returnable: maxReturnable,
				unit_price: parseFloat(item.unit_price) || 0,
			};
		});

		// Filter to only items that can still be refunded
		const refundableItems = processedItems.filter(
			(item) => item.max_returnable > 0
		);

		return {
			...sale,
			items: refundableItems,
			refund_total: parseFloat(sale.refund_total) || 0,
			net_amount: sale.net_amount ?? sale.total_amount,
		};
	} catch (error) {
		log.error("Error getting sale for refund:", error);
		throw error;
	}
};

/**
 * Process a refund (full or partial)
 */
export const processRefund = async (refundData) => {
	try {
		const { saleId, items, reason, notes, refundMethod, customerId, approvalId } = refundData;

		if (!saleId) throw new Error("Sale ID is required");
		if (!items || items.length === 0)
			throw new Error("No items selected for refund");
		if (!reason) throw new Error("Refund reason is required");

		const response = await api.returns.create({
			sale_id: saleId,
			return_reason: reason,
			refund_method: refundMethod || "cash",
			notes: notes?.trim() || null,
			// Store credit for a sale made without a customer: who gets it
			...(customerId ? { customer_id: customerId } : {}),
			// A supervisor's approval of a large refund (services/approvals.js)
			...(approvalId ? { approval_id: approvalId } : {}),
			items: items.map((item) => ({
				sale_item_id: item.saleItemId,
				quantity_returned: item.quantityToReturn,
				restore_inventory: item.restoreInventory !== false,
			})),
		});

		const returnRecord = response.data;

		return {
			returnRecord,
			returnItems: returnRecord.items || [],
			totalRefundAmount: returnRecord.total_refund_amount,
			isFullRefund: returnRecord.is_full_refund || false,
			// The till the refund was paid from; null = no till was open
			cashSessionId: returnRecord.cash_session_id ?? null,
			// Store credit it added: { customer_id, customer_name, amount, balance } or null
			storeCredit: returnRecord.store_credit ?? null,
		};
	} catch (error) {
		log.error("Error processing refund:", error);
		throw error;
	}
};

/**
 * Get all returns for a branch
 */
export const getReturns = async (branchId, options = {}) => {
	try {
		const { startDate, endDate, searchTerm, limit = 100, offset = 0 } = options;

		const response = await api.returns.list({
			start_date: startDate,
			end_date: endDate,
			search: searchTerm,
			limit,
			offset,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error getting returns:", error);
		throw error;
	}
};

/**
 * Get a single return by ID
 */
export const getReturn = async (returnId) => {
	try {
		const response = await api.returns.get(returnId);
		return response.data;
	} catch (error) {
		if (error.status === 404) {
			return null;
		}
		log.error("Error getting return:", error);
		throw error;
	}
};

/**
 * Get return details with items
 */
export const getReturnDetails = async (returnId) => {
	try {
		const response = await api.returns.get(returnId);
		return response.data;
	} catch (error) {
		log.error("Error getting return details:", error);
		throw error;
	}
};

/**
 * Get returns summary stats
 */
export const getReturnsSummary = async (branchId, period = "today") => {
	try {
		const response = await api.get("/returns/summary", { period });
		return (
			response.data || {
				totalReturns: 0,
				totalRefundAmount: 0,
				reasonBreakdown: {},
			}
		);
	} catch (error) {
		log.error("Error getting returns summary:", error);
		throw error;
	}
};

/**
 * Check if a sale has any returns
 */
export const getSaleReturns = async (saleId) => {
	try {
		const response = await api.get(`/sales/${saleId}/returns`);
		return response.data || [];
	} catch (error) {
		log.error("Error getting sale returns:", error);
		throw error;
	}
};

export default {
	REFUND_REASONS,
	REFUND_REASON_LABELS,
	refundCashPaidOut,
	getSaleForRefund,
	processRefund,
	getReturns,
	getReturn,
	getReturnDetails,
	getReturnsSummary,
	getSaleReturns,
};
