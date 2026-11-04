/**
 * Sales Service - API-Only Mode
 *
 * All sales operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("sales");

/**
 * Get all sales for a branch
 */
export const getSales = async (branchId, options = {}) => {
	try {
		const { startDate, endDate, status, limit = 100, offset = 0 } = options;

		const response = await api.sales.list({
			start_date: startDate,
			end_date: endDate,
			status,
			limit,
			offset,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error getting sales:", error);
		throw error;
	}
};

/**
 * Get a single sale by ID
 */
export const getSale = async (saleId) => {
	try {
		const response = await api.sales.get(saleId);
		return response.data;
	} catch (error) {
		if (error.status === 404) {
			return null;
		}
		log.error("Error getting sale:", error);
		throw error;
	}
};

const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const newIdempotencyKey = () =>
	globalThis.crypto?.randomUUID?.() ??
	`${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

// Checkouts still waiting for the backend, by request body: a second click on
// Complete Sale while the first request runs gets the first request's result
const pendingSales = new Map();

/**
 * Create a new sale
 *
 * The backend prices the items from their batches and checks the total and
 * the tenders (`payments`: one { method, amount, reference } per tender) add
 * up. Pass `idempotencyKey` (one per checkout) to make retries safe; without
 * it a key is generated for this request.
 */
export const createSale = async (saleData) => {
	const {
		saleNumber,
		customerId,
		subtotal,
		discountAmount,
		totalAmount,
		paymentMethod,
		isMixedPayment,
		amountTendered,
		items,
		paymentSplits = [],
		idempotencyKey,
	} = saleData;

	const payments = isMixedPayment
		? paymentSplits.map((split) => ({
				method: split.method,
				amount: roundMoney(parseFloat(split.amount) || 0),
				reference: split.reference || null,
			}))
		: [{ method: paymentMethod, amount: roundMoney(totalAmount) }];

	const body = {
		sale_number: saleNumber,
		customer_id: customerId || null,
		subtotal,
		discount_amount: discountAmount,
		total_amount: totalAmount,
		payment_method: paymentMethod,
		is_mixed_payment: isMixedPayment,
		amount_tendered: amountTendered || totalAmount,
		items: items.map((item) => ({
			product_id: item.id || item.product_id,
			batch_number: item.batch_number,
			expiry_date: item.expiry_date,
			quantity: item.quantity,
			unit_price: item.price || item.unit_price,
			discount_amount: item.discount_amount || 0,
		})),
		payments,
	};

	const fingerprint = JSON.stringify([idempotencyKey ?? null, body]);
	if (pendingSales.has(fingerprint)) {
		return pendingSales.get(fingerprint);
	}

	const request = api.sales
		.create({ ...body, idempotency_key: idempotencyKey || newIdempotencyKey() })
		.then((response) => {
			const sale = response.data;
			return { id: sale.id, saleNumber: sale.sale_number || saleNumber };
		})
		.catch((error) => {
			log.error("Error creating sale:", error);
			throw error;
		})
		.finally(() => pendingSales.delete(fingerprint));

	pendingSales.set(fingerprint, request);
	return request;
};

/**
 * Get sales summary for a branch/period
 */
export const getSalesSummary = async (branchId, startDate, endDate) => {
	try {
		const response = await api.get("/sales/summary", {
			start_date: startDate,
			end_date: endDate,
		});

		return (
			response.data || {
				totalSales: 0,
				totalRevenue: 0,
				totalDiscount: 0,
				averageSale: 0,
				paymentBreakdown: {},
			}
		);
	} catch (error) {
		log.error("Error getting sales summary:", error);
		throw error;
	}
};

/**
 * Get today's sales for a branch
 */
export const getTodaysSales = async (branchId) => {
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const tomorrow = new Date(today);
	tomorrow.setDate(tomorrow.getDate() + 1);

	return getSales(branchId, {
		startDate: today.toISOString(),
		endDate: tomorrow.toISOString(),
		limit: 1000,
	});
};

/**
 * Void a sale
 */
export const voidSale = async (
	saleId,
	userId,
	branchId,
	organizationId,
	reason
) => {
	try {
		await api.put(`/sales/${saleId}/void`, { reason });
		return true;
	} catch (error) {
		log.error("Error voiding sale:", error);
		throw error;
	}
};

/**
 * Get sale items for a sale
 */
export const getSaleItems = async (saleId) => {
	try {
		const response = await api.get(`/sales/${saleId}/items`);
		return response.data || [];
	} catch (error) {
		log.error("Error getting sale items:", error);
		throw error;
	}
};

/**
 * Generate next sale number
 */
export const generateSaleNumber = async (branchId) => {
	try {
		const response = await api.get("/sales/next-number");
		return response.data?.sale_number || `SL-${Date.now()}`;
	} catch (error) {
		log.error("Error generating sale number:", error);
		return `SL-${Date.now()}`;
	}
};

export default {
	getSales,
	getSale,
	createSale,
	getSalesSummary,
	getTodaysSales,
	voidSale,
	getSaleItems,
	generateSaleNumber,
};
