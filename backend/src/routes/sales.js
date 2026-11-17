import express from "express";
import db from "../config/database.js";
import { authenticate } from "../middleware/auth.js";
import { tenantIsolation } from "../middleware/tenant.js";
import { requirePermission, loadPermissions, hasPermission } from "../middleware/permissions.js";
import {
	generateId,
	now,
	successResponse,
	errorResponse,
	parsePagination,
	paginatedResponse,
	nextDocumentNumber,
	createAuditLog,
	today,
	roundMoney,
	parseNumber,
	ApiError,
	handleRouteError,
} from "../utils/helpers.js";
import { findTillSession } from "../services/cashSessions.js";
import { tillBranch } from "../services/branchWrites.js";
import { cashSessionRequired } from "../services/runtimeSettings.js";

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/sales
router.get("/", requirePermission("sales.view", "sales.view_all"), async (req, res, next) => {
	try {
		const { page, limit, offset } = parsePagination(req.query);
		const { branch_id, status, customer_id, date_from, date_to, created_by } =
			req.query;

		let query = db("sales as s")
			.leftJoin("customers as c", "s.customer_id", "c.id")
			.leftJoin("users as u", "s.created_by", "u.id")
			.select(
				"s.*",
				"c.full_name as customer_name",
				"u.full_name as cashier_name"
			);

		// Filter by branch (use user's branch if not admin)
		if (branch_id) {
			query = query.where("s.branch_id", branch_id);
		} else if (req.branchId && req.user.role !== "admin") {
			query = query.where("s.branch_id", req.branchId);
		}

		if (status) query = query.where("s.status", status);
		if (customer_id) query = query.where("s.customer_id", customer_id);
		// Without sales.view_all (e.g. cashiers) users only see their own sales
		if (!hasPermission(req, "sales.view_all")) {
			query = query.where("s.created_by", req.user.id);
		} else if (created_by) {
			query = query.where("s.created_by", created_by);
		}
		if (date_from) query = query.where("s.sale_date", ">=", date_from);
		if (date_to) query = query.where("s.sale_date", "<=", date_to);

		const total = await query.clone().count("* as count").first();
		const sales = await query
			.orderBy("s.sale_date", "desc")
			.limit(limit)
			.offset(offset);

		// Get item counts for each sale
		const saleIds = sales.map(s => s.id);
		const itemCounts = await db("sale_items")
			.select("sale_id")
			.sum("quantity as item_count")
			.whereIn("sale_id", saleIds)
			.groupBy("sale_id");

		const itemCountMap = {};
		itemCounts.forEach(ic => {
			itemCountMap[ic.sale_id] = parseInt(ic.item_count) || 0;
		});

		// Enrich sales with item counts
		const enrichedSales = sales.map(sale => ({
			...sale,
			item_count: itemCountMap[sale.id] || sale.net_item_count || 0,
		}));

		res.json(paginatedResponse(enrichedSales, total.count, page, limit));
	} catch (error) {
		next(error);
	}
});

// GET /api/v1/sales/pos-products - Get products with stock for POS
// Returns aggregated products with batch details for FEFO selection
router.get("/pos-products", async (req, res, next) => {
	try {
		const targetBranch = req.query.branch_id || req.branchId;

		if (!targetBranch) {
			return res
				.status(400)
				.json(errorResponse("VALIDATION_ERROR", "Branch ID is required"));
		}

		// Get all products with their inventory data for this branch.
		// Expired batches can't be sold, so they never reach the POS.
		const inventoryRecords = await db("products as p")
			.join("inventory as i", "p.id", "i.product_id")
			.leftJoin("product_categories as pc", "p.category_id", "pc.id")
			.where("p.organization_id", req.organizationId)
			.where("p.is_active", 1)
			.where("i.branch_id", targetBranch)
			.where("i.is_active", 1)
			.where("i.quantity_in_stock", ">", 0)
			.where((query) =>
				query
					.whereNull("i.expiry_date")
					.orWhere("i.expiry_date", "")
					.orWhere("i.expiry_date", ">=", today())
			)
			.whereNull("p.deleted_at")
			.select(
				"p.id",
				"p.name",
				"p.generic_name",
				"p.barcode",
				"p.dosage_form",
				"p.strength",
				"p.unit_of_measure",
				"p.requires_prescription",
				"p.category_id",
				"pc.name as category_name",
				"i.id as inventory_id",
				"i.quantity_in_stock as stock",
				"i.selling_price as price",
				"i.cost_price",
				"i.batch_number",
				"i.expiry_date"
			)
			.orderBy("p.name")
			.orderBy("i.expiry_date", "asc"); // FEFO: earliest expiry first

		// Aggregate products by product ID
		const productMap = new Map();

		for (const record of inventoryRecords) {
			const productId = record.id;

			if (!productMap.has(productId)) {
				// First batch for this product
				productMap.set(productId, {
					id: record.id,
					name: record.name,
					generic_name: record.generic_name,
					barcode: record.barcode,
					dosage_form: record.dosage_form,
					strength: record.strength,
					unit_of_measure: record.unit_of_measure,
					requires_prescription: record.requires_prescription,
					category_id: record.category_id,
					category_name: record.category_name,
					// Aggregated values
					stock: parseFloat(record.stock) || 0,
					// Use price from earliest expiry batch (FEFO)
					price: parseFloat(record.price) || 0,
					earliest_expiry: record.expiry_date,
					// Batch details array
					batches: [
						{
							inventory_id: record.inventory_id,
							batch_number: record.batch_number,
							expiry_date: record.expiry_date,
							stock: parseFloat(record.stock) || 0,
							price: parseFloat(record.price) || 0,
							cost_price: parseFloat(record.cost_price) || 0,
						},
					],
				});
			} else {
				// Additional batch for existing product
				const product = productMap.get(productId);
				product.stock += parseFloat(record.stock) || 0;
				product.batches.push({
					inventory_id: record.inventory_id,
					batch_number: record.batch_number,
					expiry_date: record.expiry_date,
					stock: parseFloat(record.stock) || 0,
					price: parseFloat(record.price) || 0,
					cost_price: parseFloat(record.cost_price) || 0,
				});
			}
		}

		// Convert map to array
		const productsWithInventory = Array.from(productMap.values());

		res.json(successResponse(productsWithInventory));
	} catch (error) {
		next(error);
	}
});

// GET /api/v1/sales/:id/receipt - Get sale data formatted for receipt
router.get("/:id/receipt", async (req, res, next) => {
	try {
		const sale = await db("sales as s")
			.leftJoin("customers as c", "s.customer_id", "c.id")
			.leftJoin("users as u", "s.created_by", "u.id")
			.leftJoin("branches as b", "s.branch_id", "b.id")
			.where("s.id", req.params.id)
			.select(
				"s.*",
				"c.full_name as customer_name",
				"c.phone as customer_phone",
				"u.full_name as cashier_name",
				"b.name as branch_name"
			)
			.first();

		if (!sale) {
			return res.status(404).json(errorResponse("NOT_FOUND", "Sale not found"));
		}

		// Get items with product details
		const items = await db("sale_items as si")
			.join("products as p", "si.product_id", "p.id")
			.where("si.sale_id", sale.id)
			.select(
				"si.*",
				"p.name as product_name",
				"p.generic_name",
				"p.dosage_form",
				"p.strength"
			);

		// Get payments
		const payments = await db("sale_payments").where("sale_id", sale.id);

		res.json(successResponse({ ...sale, items, payments }));
	} catch (error) {
		next(error);
	}
});

// GET /api/v1/sales/:id
router.get("/:id", async (req, res, next) => {
	try {
		const sale = await db("sales as s")
			.leftJoin("customers as c", "s.customer_id", "c.id")
			.leftJoin("users as u", "s.created_by", "u.id")
			.where("s.id", req.params.id)
			.select(
				"s.*",
				"c.full_name as customer_name",
				"u.full_name as cashier_name"
			)
			.first();

		if (!sale) {
			return res.status(404).json(errorResponse("NOT_FOUND", "Sale not found"));
		}

		// Get items
		const items = await db("sale_items as si")
			.join("products as p", "si.product_id", "p.id")
			.where("si.sale_id", sale.id)
			.select("si.*", "p.name as product_name", "p.generic_name");

		// Get payments
		const payments = await db("sale_payments").where("sale_id", sale.id);

		res.json(successResponse({ ...sale, items, payments }));
	} catch (error) {
		next(error);
	}
});

// Read the lines of a sale request. Prices come from the batches, so only what
// was picked (product, batch, quantity) and any line discount are used.
function parseSaleItems(items) {
	return items.map((item) => {
		if (!item?.product_id || !item?.batch_number) {
			throw new ApiError(400, "VALIDATION_ERROR", "Each item needs a product and a batch");
		}
		const quantity = parseNumber(item.quantity);
		if (quantity === null || quantity <= 0) {
			throw new ApiError(
				400,
				"VALIDATION_ERROR",
				`Quantity for batch ${item.batch_number} must be a number above zero`
			);
		}
		const discount = parseNumber(item.discount_amount || 0);
		if (discount === null || discount < 0) {
			throw new ApiError(400, "VALIDATION_ERROR", "Discounts must be zero or more");
		}
		return {
			product_id: item.product_id,
			batch_number: String(item.batch_number),
			quantity,
			discount_amount: roundMoney(discount),
		};
	});
}

// Read the tenders of a sale (payments[] of { method, amount, reference }, or
// just payment_method for one tender of the whole total). They must add up to
// the sale total exactly.
function parseTenders(payments, paymentMethod, total) {
	const list =
		Array.isArray(payments) && payments.length > 0
			? payments
			: [{ method: paymentMethod, amount: total }];

	const tenders = list.map((payment) => {
		const method = typeof payment?.method === "string" ? payment.method.trim() : "";
		if (!method) {
			throw new ApiError(400, "VALIDATION_ERROR", "Each payment needs a payment method");
		}
		const amount = parseNumber(payment.amount);
		// A sale discounted to 0.00 still records its one tender
		if (amount === null || amount < 0 || (amount === 0 && total > 0)) {
			throw new ApiError(400, "VALIDATION_ERROR", `The ${method} payment needs an amount above zero`);
		}
		return {
			method,
			amount: roundMoney(amount),
			reference: payment.reference ? String(payment.reference).trim() || null : null,
		};
	});

	// Cash-up reads one row per method, so a method may appear only once
	const methods = new Set(tenders.map((tender) => tender.method.toLowerCase()));
	if (methods.size !== tenders.length) {
		throw new ApiError(400, "VALIDATION_ERROR", "Each payment method can only be used once in a sale");
	}

	const paid = roundMoney(tenders.reduce((sum, tender) => sum + tender.amount, 0));
	if (paid !== total) {
		throw new ApiError(
			400,
			"PAYMENT_MISMATCH",
			`Payments add up to ${paid.toFixed(2)} but the sale total is ${total.toFixed(2)}`
		);
	}
	return tenders;
}

function isExpired(expiryDate, onDate) {
	return Boolean(expiryDate) && String(expiryDate).slice(0, 10) < onDate;
}

// POST /api/v1/sales
// Everything a sale writes (sale, items, stock, payments, customer total,
// audit entry) happens in one transaction, so it is saved completely or not at
// all. Prices and totals are worked out here from the selected batches; the
// client's total is only checked against them.
router.post("/", requirePermission("pos.process_sale"), async (req, res, next) => {
	try {
		const {
			branch_id,
			customer_id,
			prescription_id,
			items,
			discount_amount,
			total_amount,
			payment_method,
			amount_tendered,
			payments,
			idempotency_key,
		} = req.body;

		if (!Array.isArray(items) || items.length === 0) {
			return res
				.status(400)
				.json(
					errorResponse("VALIDATION_ERROR", "At least one item is required")
				);
		}

		const idempotencyKey = idempotency_key || null;
		if (
			idempotencyKey !== null &&
			(typeof idempotencyKey !== "string" || idempotencyKey.length > 100)
		) {
			return res
				.status(400)
				.json(
					errorResponse(
						"VALIDATION_ERROR",
						"idempotency_key must be a string of up to 100 characters"
					)
				);
		}

		const lines = parseSaleItems(items);
		const cartDiscount = parseNumber(discount_amount || 0);
		if (cartDiscount === null || cartDiscount < 0) {
			return res
				.status(400)
				.json(errorResponse("VALIDATION_ERROR", "Discounts must be zero or more"));
		}
		const hasDiscount =
			cartDiscount > 0 || lines.some((line) => line.discount_amount > 0);
		if (hasDiscount && !hasPermission(req, "pos.apply_discount")) {
			return res
				.status(403)
				.json(
					errorResponse("FORBIDDEN", "You do not have permission to apply discounts")
				);
		}

		const clientTotal =
			total_amount === undefined || total_amount === null
				? null
				: parseNumber(total_amount);
		if (total_amount !== undefined && total_amount !== null && clientTotal === null) {
			return res
				.status(400)
				.json(errorResponse("VALIDATION_ERROR", "total_amount must be a number"));
		}

		// Always the seller's own branch: a different branch_id in the body is
		// ignored (services/branchWrites.js)
		const targetBranch = tillBranch(req, branch_id, "sale");

		const result = await db.transaction(async (trx) => {
			// The same checkout sent twice returns the first sale (before the
			// till check: a retry after the till was closed still gets its sale)
			if (idempotencyKey) {
				const existing = await trx("sales")
					.where("idempotency_key", idempotencyKey)
					.first();
				if (existing) {
					if (existing.created_by !== req.user.id) {
						throw new ApiError(
							409,
							"IDEMPOTENCY_CONFLICT",
							"This idempotency key was already used for another sale"
						);
					}
					const existingPayments = await trx("sale_payments").where(
						"sale_id",
						existing.id
					);
					return { sale: { ...existing, payments: existingPayments }, replayed: true };
				}
			}

			// "Require cash session" (with Cash Reconciliation in the plan): the
			// seller must have their own till open in the branch
			if (await cashSessionRequired(trx, req.organizationId)) {
				const ownTill = await trx("cash_sessions")
					.where({ branch_id: targetBranch, user_id: req.user.id, status: "open" })
					.first("id");
				if (!ownTill) {
					// e.g. an admin moved the user to another branch while their till was open
					const tillElsewhere = await trx("cash_sessions")
						.where({ user_id: req.user.id, status: "open" })
						.first("id");
					throw new ApiError(
						409,
						"CASH_SESSION_REQUIRED",
						tillElsewhere
							? "Your open till is in another branch. Close it on the Cash Reconciliation page, then open a till here."
							: "Open your till first: this pharmacy requires your own till to be open before you sell."
					);
				}
			}

			if (customer_id) {
				const customer = await trx("customers")
					.where("id", customer_id)
					.where("organization_id", req.organizationId)
					.first();
				if (!customer) {
					throw new ApiError(400, "VALIDATION_ERROR", "Customer not found");
				}
			}

			// Price every line from its batch
			const saleDay = today();
			const pricedLines = [];
			for (const line of lines) {
				const batch = await trx("inventory as i")
					.join("products as p", "i.product_id", "p.id")
					.where("i.branch_id", targetBranch)
					.where("i.product_id", line.product_id)
					.where("i.batch_number", line.batch_number)
					.where("i.is_active", 1)
					.where("p.organization_id", req.organizationId)
					.where("p.is_active", 1)
					.whereNull("p.deleted_at")
					.select("i.*", "p.name as product_name")
					.first();

				if (!batch) {
					throw new ApiError(
						400,
						"INVENTORY_ERROR",
						`Inventory not found for batch ${line.batch_number}`
					);
				}
				if (isExpired(batch.expiry_date, saleDay)) {
					throw new ApiError(
						400,
						"BATCH_EXPIRED",
						`${batch.product_name} batch ${batch.batch_number} expired on ${batch.expiry_date} and cannot be sold`
					);
				}

				const unitPrice = roundMoney(batch.selling_price);
				const lineTotal = roundMoney(line.quantity * unitPrice);
				if (line.discount_amount > lineTotal) {
					throw new ApiError(
						400,
						"VALIDATION_ERROR",
						`The discount on ${batch.product_name} is more than the line total`
					);
				}
				pricedLines.push({
					...line,
					batch,
					unitPrice,
					lineTotal,
					subtotal: roundMoney(lineTotal - line.discount_amount),
				});
			}

			const subtotal = roundMoney(
				pricedLines.reduce((sum, line) => sum + line.lineTotal, 0)
			);
			const discountTotal = roundMoney(
				pricedLines.reduce((sum, line) => sum + line.discount_amount, 0) +
					cartDiscount
			);
			if (discountTotal > subtotal) {
				throw new ApiError(
					400,
					"VALIDATION_ERROR",
					"The discount is more than the sale subtotal"
				);
			}
			const total = roundMoney(subtotal - discountTotal);

			if (clientTotal !== null && roundMoney(clientTotal) !== total) {
				throw new ApiError(
					409,
					"PRICE_CHANGED",
					`The sale total is ${total.toFixed(2)}, not ${roundMoney(clientTotal).toFixed(2)}. Prices may have changed: reload the products and try again.`
				);
			}

			const tenders = parseTenders(payments, payment_method, total);
			const isMixedPayment = tenders.length > 1;

			// Only a single cash tender can be more than the total (change given)
			let amountTendered = total;
			let changeAmount = 0;
			const cashHandedOver = parseNumber(amount_tendered);
			if (
				!isMixedPayment &&
				tenders[0].method.toLowerCase() === "cash" &&
				cashHandedOver !== null
			) {
				if (roundMoney(cashHandedOver) < total) {
					throw new ApiError(
						400,
						"VALIDATION_ERROR",
						"Amount tendered is less than the sale total"
					);
				}
				amountTendered = roundMoney(cashHandedOver);
				changeAmount = roundMoney(cashHandedOver - total);
			}

			const saleNumber = await nextDocumentNumber(trx, "sale", targetBranch);

			// The till the money goes into: the seller's open cash session, or
			// the branch's latest open one. Unless the pharmacy requires an open
			// till (above), a sale is never refused for want of a session;
			// without one it is in no cash-up.
			const cashSessionId = await findTillSession(trx, targetBranch, req.user.id);

			const sale = {
				id: generateId(),
				branch_id: targetBranch,
				sale_number: saleNumber,
				sale_date: now(),
				customer_id: customer_id || null,
				prescription_id: prescription_id || null,
				subtotal,
				discount_amount: discountTotal,
				tax_amount: 0,
				total_amount: total,
				payment_method: isMixedPayment
					? `Mixed (${tenders.map((tender) => tender.method).join(", ")})`
					: tenders[0].method,
				is_mixed_payment: isMixedPayment,
				amount_tendered: amountTendered,
				change_amount: changeAmount,
				status: "completed",
				refund_total: 0,
				net_amount: total,
				net_item_count: pricedLines.reduce((sum, line) => sum + line.quantity, 0),
				idempotency_key: idempotencyKey,
				cash_session_id: cashSessionId,
				created_by: req.user.id,
				created_at: now(),
				updated_at: now(),
			};

			await trx("sales").insert(sale);

			for (const line of pricedLines) {
				// Guarded decrement: stock never goes negative, and when two tills
				// sell the last units at the same time only one of them succeeds
				const updated = await trx("inventory")
					.where("id", line.batch.id)
					.where("quantity_in_stock", ">=", line.quantity)
					.update({
						quantity_in_stock: trx.raw("quantity_in_stock - ?", [line.quantity]),
						updated_at: now(),
					});
				const { quantity_in_stock: newQuantity } = await trx("inventory")
					.where("id", line.batch.id)
					.first("quantity_in_stock");

				if (updated === 0) {
					throw new ApiError(
						400,
						"INSUFFICIENT_STOCK",
						`Insufficient stock for ${line.batch.product_name} batch ${line.batch_number} (${newQuantity} left)`
					);
				}

				await trx("sale_items").insert({
					id: generateId(),
					sale_id: sale.id,
					product_id: line.product_id,
					batch_number: line.batch_number,
					expiry_date: line.batch.expiry_date,
					quantity: line.quantity,
					cost_price: line.batch.cost_price,
					unit_price: line.unitPrice,
					discount_amount: line.discount_amount,
					subtotal: line.subtotal,
					created_at: now(),
				});

				await trx("stock_movements").insert({
					id: generateId(),
					branch_id: targetBranch,
					product_id: line.product_id,
					batch_number: line.batch_number,
					movement_type: "out",
					quantity: line.quantity,
					previous_quantity: parseFloat(newQuantity) + line.quantity,
					new_quantity: newQuantity,
					reference_type: "sale",
					reference_id: sale.id,
					reference_number: sale.sale_number,
					reason: "Sale completed",
					created_by: req.user.id,
					created_at: now(),
				});
			}

			// One row per tender, single-tender sales included, so cash-up and
			// reports can always read the split from sale_payments
			const salePayments = tenders.map((tender) => ({
				id: generateId(),
				sale_id: sale.id,
				payment_method: tender.method,
				amount: tender.amount,
				reference: tender.reference,
				created_at: now(),
			}));
			await trx("sale_payments").insert(salePayments);

			if (customer_id) {
				await trx("customers")
					.where("id", customer_id)
					.update({
						total_purchases: trx.raw("COALESCE(total_purchases, 0) + ?", [total]),
						updated_at: now(),
					});
			}

			await createAuditLog(trx, {
				organizationId: req.organizationId,
				userId: req.user.id,
				branchId: targetBranch,
				entityType: "sale",
				entityId: sale.id,
				action: "create",
				description: `Sale ${sale.sale_number} completed for ${total.toFixed(2)}`,
				newValues: {
					sale_number: sale.sale_number,
					total_amount: total,
					payment_method: sale.payment_method,
					item_count: pricedLines.length,
				},
				ipAddress: req.ip || req.connection?.remoteAddress,
				userAgent: req.headers["user-agent"],
			});

			return { sale: { ...sale, payments: salePayments }, replayed: false };
		});

		res.status(result.replayed ? 200 : 201).json(successResponse(result.sale));
	} catch (error) {
		handleRouteError(error, res, next);
	}
});

export default router;
