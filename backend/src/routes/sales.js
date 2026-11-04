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
	generateReferenceNumber,
	createAuditLog,
} from "../utils/helpers.js";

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

// GET /api/v1/sales/next-number - Get next sale number
router.get("/next-number", async (req, res, next) => {
	try {
		const targetBranch = req.query.branch_id || req.branchId;
		const saleNumber = await generateReferenceNumber(
			db,
			"sales",
			"sale_number",
			"SL",
			targetBranch,
			"branch_id"
		);
		res.json(successResponse({ sale_number: saleNumber }));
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

		// Get all products with their inventory data for this branch
		const inventoryRecords = await db("products as p")
			.join("inventory as i", "p.id", "i.product_id")
			.leftJoin("product_categories as pc", "p.category_id", "pc.id")
			.where("p.organization_id", req.organizationId)
			.where("p.is_active", 1)
			.where("i.branch_id", targetBranch)
			.where("i.is_active", 1)
			.where("i.quantity_in_stock", ">", 0)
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

// POST /api/v1/sales
router.post("/", requirePermission("pos.process_sale"), async (req, res, next) => {
	try {
		const {
			branch_id,
			customer_id,
			prescription_id,
			items,
			subtotal,
			discount_amount,
			tax_amount,
			total_amount,
			payment_method,
			is_mixed_payment,
			amount_tendered,
			change_amount,
			payments,
		} = req.body;

		if (!items || items.length === 0) {
			return res
				.status(400)
				.json(
					errorResponse("VALIDATION_ERROR", "At least one item is required")
				);
		}

		const targetBranch = branch_id || req.branchId;
		const saleNumber = await generateReferenceNumber(
			db,
			"sales",
			"sale_number",
			"SL",
			targetBranch,
			"branch_id"
		);

		const sale = {
			id: generateId(),
			branch_id: targetBranch,
			sale_number: saleNumber,
			sale_date: now(),
			customer_id: customer_id || null,
			prescription_id: prescription_id || null,
			subtotal: subtotal || 0,
			discount_amount: discount_amount || 0,
			tax_amount: tax_amount || 0,
			total_amount,
			payment_method,
			is_mixed_payment: is_mixed_payment || false,
			amount_tendered: amount_tendered || null,
			change_amount: change_amount || null,
			status: "completed",
			refund_total: 0,
			net_amount: total_amount,
			net_item_count: items.reduce((sum, item) => sum + item.quantity, 0),
			created_by: req.user.id,
			created_at: now(),
			updated_at: now(),
		};

		await db("sales").insert(sale);

		// Insert items and update inventory
		for (const item of items) {
			// Get current inventory
			const inventory = await db("inventory")
				.where("branch_id", targetBranch)
				.where("product_id", item.product_id)
				.where("batch_number", item.batch_number)
				.first();

			if (!inventory) {
				// Rollback sale
				await db("sales").where("id", sale.id).delete();
				return res
					.status(400)
					.json(
						errorResponse(
							"INVENTORY_ERROR",
							`Inventory not found for batch ${item.batch_number}`
						)
					);
			}

			if (inventory.quantity_in_stock < item.quantity) {
				await db("sales").where("id", sale.id).delete();
				return res
					.status(400)
					.json(
						errorResponse(
							"INSUFFICIENT_STOCK",
							`Insufficient stock for batch ${item.batch_number}`
						)
					);
			}

			// Insert sale item
			await db("sale_items").insert({
				id: generateId(),
				sale_id: sale.id,
				product_id: item.product_id,
				batch_number: item.batch_number,
				expiry_date: item.expiry_date || inventory.expiry_date,
				quantity: item.quantity,
				cost_price: inventory.cost_price,
				unit_price: item.unit_price,
				discount_amount: item.discount_amount || 0,
				subtotal: item.quantity * item.unit_price - (item.discount_amount || 0),
				created_at: now(),
			});

			// Update inventory
			const newQuantity =
				parseFloat(inventory.quantity_in_stock) - parseFloat(item.quantity);
			await db("inventory").where("id", inventory.id).update({
				quantity_in_stock: newQuantity,
				updated_at: now(),
			});

			// Record stock movement
			await db("stock_movements").insert({
				id: generateId(),
				branch_id: targetBranch,
				product_id: item.product_id,
				batch_number: item.batch_number,
				movement_type: "out",
				quantity: item.quantity,
				previous_quantity: inventory.quantity_in_stock,
				new_quantity: newQuantity,
				reference_type: "sale",
				reference_id: sale.id,
				reference_number: sale.sale_number,
				reason: "Sale completed",
				created_by: req.user.id,
				created_at: now(),
			});
		}

		// Insert payments if mixed payment
		if (is_mixed_payment && payments && payments.length > 0) {
			for (const payment of payments) {
				await db("sale_payments").insert({
					id: generateId(),
					sale_id: sale.id,
					payment_method: payment.payment_method,
					amount: payment.amount,
					reference: payment.reference || null,
					created_at: now(),
				});
			}
		}

		// Update customer total purchases if customer provided
		if (customer_id) {
			const customer = await db("customers").where("id", customer_id).first();
			if (customer) {
				await db("customers")
					.where("id", customer_id)
					.update({
						total_purchases:
							parseFloat(customer.total_purchases || 0) +
							parseFloat(total_amount),
						updated_at: now(),
					});
			}
		}

		// Create audit log for sale
		await createAuditLog(db, {
			organizationId: req.organizationId,
			userId: req.user.id,
			branchId: targetBranch,
			entityType: 'sale',
			entityId: sale.id,
			action: 'create',
			description: `Sale ${sale.sale_number} completed for ${total_amount.toFixed(2)}`,
			newValues: {
				sale_number: sale.sale_number,
				total_amount,
				payment_method,
				item_count: items.length
			},
			ipAddress: req.ip || req.connection?.remoteAddress,
			userAgent: req.headers['user-agent']
		});

		res.status(201).json(successResponse(sale));
	} catch (error) {
		next(error);
	}
});

export default router;
