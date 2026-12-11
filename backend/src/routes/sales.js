import express from "express";
import db from "../config/database.js";
import { isUniqueViolation, noIndexSql, nocaseSql } from "../db/dialect.js";
import { authenticate } from "../middleware/auth.js";
import { tenantIsolation } from "../middleware/tenant.js";
import { requirePermission, hasPermission } from "../middleware/permissions.js";
import {
	generateId,
	now,
	successResponse,
	errorResponse,
	paginatedResponse,
	nextDocumentNumber,
	createAuditLog,
	today,
	parseNumber,
	ApiError,
	handleRouteError,
} from "../utils/helpers.js";
import { toPesewas, multiply, sum, allocate, formatPlain, formatMoney } from "../constants/money.js";
import {
	fromDb,
	fromDbOr0,
	toDb,
	toApi,
	rowToApi,
	rowsToApi,
	moneyToApi,
	MONEY_COLUMNS,
} from "../utils/moneyDb.js";
import { STORE_CREDIT, isStoreCredit, spendCredit } from "../services/storeCredit.js";
import {
	parseListQuery,
	applySort,
	parseStatusList,
	parseDateWindow,
	whereInWindow,
	whereSearch,
	queryText,
	isExport,
	assertExportWindow,
} from "../utils/listQuery.js";
import { findTillSession } from "../services/cashSessions.js";
import { whereCounted, TAKINGS_MONEY, paymentsToApi } from "../services/salesMetrics.js";
import { reportScope, canSeeStockCost, seesEveryBranch } from "../services/reportAccess.js";
import { windowDates, PERIOD_LABELS } from "../services/reportPeriods.js";
import {
	SALE_STATUSES,
	SUMMARY_MAX_DAYS,
	salesViewer,
	whereSaleStatus,
	saleSearch,
	wherePaymentMethod,
	salesSummary,
} from "../services/salesHistory.js";
import { tillBranch } from "../services/branchWrites.js";
import { cashSessionRequired } from "../services/runtimeSettings.js";
import { assertPlanIncludes } from "../middleware/features.js";
import { controlSettings, discountNeedsApproval } from "../services/controlSettings.js";
import { useApproval } from "../services/approvals.js";
import { linesNeedingPharmacist } from "../services/medicineRules.js";
import { planDispensing, applyDispensing } from "../services/prescriptionDispensing.js";
import { linePack, packColumns, packsOf, packToApi, assertWholePacks } from "../services/productPacks.js";
import { packPrice } from "../constants/packSizes.js";
import { photosOf } from "../services/attachments.js";

const router = express.Router();

// A sale, its lines and its payments as the API sends them (cedis). A line's
// quantity and quantity_refunded count the product's smallest unit;
// sold_quantity and sold_quantity_refunded count the line's own unit (its
// pack, pack_name, of pack_size units; migration 044), the unit unit_price is for.
const saleToApi = (sale) => rowToApi(sale, MONEY_COLUMNS.sales);
const saleItemsToApi = (items) =>
	rowsToApi(items, MONEY_COLUMNS.sale_items).map((item) => {
		const size = Number(item.pack_size) || 1;
		return {
			...item,
			pack_size: size,
			sold_quantity: (Number(item.quantity) || 0) / size,
			sold_quantity_refunded: (Number(item.quantity_refunded) || 0) / size,
		};
	});
// What each line cost the pharmacy, only for users who may see stock at cost
// (inventory.view_cost_prices or reports.view_financial): a cashier opening
// their own sale must not read the pharmacy's margins
const linesForViewer = (req, items) => {
	if (canSeeStockCost(req)) return items;
	return items.map((item) => {
		const { cost_price: _cost, ...line } = item;
		return line;
	});
};
const paymentsRowsToApi = (payments) => rowsToApi(payments, MONEY_COLUMNS.sale_payments);

router.use(authenticate);
router.use(tenantIsolation);

// Sorts of the sales list; rowid makes ties stable and keeps the
// (branch_id, sale_date) indexes usable for the order
const SALE_SORTS = {
	sale_date: { columns: ["s.sale_date", "s.rowid"], order: "desc" },
	total_amount: { columns: ["s.total_amount", "s.rowid"], order: "desc" },
	sale_number: { columns: ["s.sale_number", "s.rowid"], order: "desc" },
};

// The sales a list request asks for, as a function that builds the query
// (alias s, the sales table alone, so the count reads no other table): the
// viewer's scope, then the filters. Request errors (a bad status, date or
// payment method) are thrown here, before anything is read.
async function salesListQuery(req, viewer) {
	const statuses = parseStatusList(req.query.status, SALE_STATUSES);
	const customerId = queryText(req.query.customer_id);
	const paymentMethod = queryText(req.query.payment_method);
	const window = parseDateWindow(req.query);
	if (isExport(req.query)) assertExportWindow(window, "sales");
	const search = await saleSearch(db, req.query.search, viewer);

	// While searching, the scope columns are written +s.branch_id: the unary
	// plus keeps SQLite from walking every sale of the branch through the
	// branch indexes, so it finds the few matches through the receipt number
	// and customer indexes instead (backend/test/listIndexes.test.js)
	const column = (name) => (search ? noIndexSql(db, `s.${name}`) : `s.${name}`);

	return () => {
		const query = db("sales as s");
		if (viewer.branchId) {
			query.whereRaw(`${column("branch_id")} = ?`, [viewer.branchId]);
		} else {
			query.whereRaw(`${column("branch_id")} IN (SELECT b.id FROM branches b WHERE b.organization_id = ?)`, [
				viewer.organizationId,
			]);
		}
		if (viewer.createdBy) query.whereRaw(`${column("created_by")} = ?`, [viewer.createdBy]);
		whereSaleStatus(query, statuses);
		if (customerId) query.where("s.customer_id", customerId);
		if (paymentMethod) wherePaymentMethod(db, query, paymentMethod);
		whereInWindow(query, "s.sale_date", window);
		if (search) search(query);
		return query;
	};
}

// GET /api/v1/sales - Sales History, newest first, every status unless
// ?status= names some (completed, partially_refunded, refunded).
// ?search= finds a receipt by number (SL-2026-0006, SL-ACC-2026-0006, or just 6) or sales by
// customer name or phone; ?period= or ?date_from=&date_to= (local days)
// limit the dates; ?payment_method=cash|card|mobile_money|bank_transfer.
// Branch as in reports (another branch for admins only); users without
// sales.view_all see only their own sales.
router.get("/", requirePermission("sales.view", "sales.view_all"), async (req, res, next) => {
	try {
		const list = parseListQuery(req.query, { sorts: SALE_SORTS, defaultSort: "sale_date" });
		const viewer = salesViewer(req, await reportScope(db, req, 'sales'));
		const salesQuery = await salesListQuery(req, viewer);

		const { count } = await salesQuery().count("* as count").first();
		const sales = await applySort(salesQuery(), SALE_SORTS, list)
			.leftJoin("customers as c", "s.customer_id", "c.id")
			.leftJoin("users as u", "s.created_by", "u.id")
			.select("s.*", "c.full_name as customer_name", "c.phone as customer_phone", "u.full_name as cashier_name")
			.limit(list.limit)
			.offset(list.offset);

		// Units sold per sale (a pack counts once)
		const itemCounts = new Map(
			(
				await db("sale_items")
					.select("sale_id", db.raw("SUM(quantity / COALESCE(pack_size, 1)) AS item_count"))
					.whereIn("sale_id", sales.map((sale) => sale.id))
					.groupBy("sale_id")
			).map((row) => [row.sale_id, parseInt(row.item_count) || 0])
		);
		const rows = sales.map((sale) => ({
			...saleToApi(sale),
			item_count: itemCounts.get(sale.id) || sale.net_item_count || 0,
		}));

		res.json(paginatedResponse(rows, Number(count) || 0, list.page, list.limit));
	} catch (error) {
		handleRouteError(error, res, next);
	}
});

// GET /api/v1/sales/summary - Sales History cards for ?period= (default
// today) or ?date_from=&date_to=, at most 92 days, by the reports rules:
// gross by sale date, refunds by the day of the refund, takings per payment
// method from the tenders. Users without sales.view_all get their own sales
// and the refunds they processed (own: true). Registered before /:id.
router.get("/summary", requirePermission("sales.view", "sales.view_all"), async (req, res, next) => {
	try {
		const viewer = salesViewer(req, await reportScope(db, req, 'sales'));
		const window = parseDateWindow(req.query, { defaultPeriod: "today" });
		if (!window || !window.start || !window.end) {
			throw new ApiError(400, "PERIOD_REQUIRED", `Choose a period of up to ${SUMMARY_MAX_DAYS} days to see totals.`);
		}
		if (window.days > SUMMARY_MAX_DAYS) {
			throw new ApiError(
				400,
				"PERIOD_TOO_LONG",
				`Totals cover at most ${SUMMARY_MAX_DAYS} days. Choose a shorter period, or use Reports for longer ones.`
			);
		}

		const { payments, ...totals } = await salesSummary(db, viewer, window);
		res.json(
			successResponse({
				period: window.period,
				label: PERIOD_LABELS[window.period] || null,
				...windowDates(window),
				days: window.days,
				own: viewer.own,
				...moneyToApi(totals, TAKINGS_MONEY),
				payments: paymentsToApi(payments),
			})
		);
	} catch (error) {
		handleRouteError(error, res, next);
	}
});

// GET /api/v1/sales/pos-products - the till's products: products with
// sellable stock in the user's own branch (active, unexpired batches with
// stock), each with its batches soonest expiry first (FEFO). Kept small, as
// the catalogue can hold tens of thousands of products:
// - ?search= (name, generic name, brand, barcode): up to ?limit= (default 30,
//   at most 100) matches, by name;
// - ?barcode= (exact, also the product's extra barcodes; needs the plan's
//   Barcode Scanning): that product;
// - ?ids= (comma list, at most 100): those products (to refresh a cart);
// - none of these: the POS_TOP_SELLERS most sold in the branch in the last
//   POS_TOP_SELLER_DAYS days, topped up by name.
// Batch cost prices only for users who may see stock at cost.
const POS_TOP_SELLERS = 20;
const POS_TOP_SELLER_DAYS = 30;
const POS_MAX_RESULTS = 100;

router.get("/pos-products", requirePermission("pos.access", "prescriptions.view", "prescriptions.create"), async (req, res, next) => {
	try {
		const asked = queryText(req.query.branch_id);
		if (asked && asked !== req.branchId) {
			throw new ApiError(403, "FORBIDDEN", "The till shows only your own branch's stock");
		}
		const targetBranch = req.branchId;
		const withCost = canSeeStockCost(req);

		if (!targetBranch) {
			return res
				.status(400)
				.json(errorResponse("VALIDATION_ERROR", "Branch ID is required"));
		}

		const onDate = today();
		const sellableBatch = (query, alias) =>
			query
				.where(`${alias}.branch_id`, targetBranch)
				.where(`${alias}.is_active`, 1)
				// Not on hold (quarantine or recall, services/batchHolds.js)
				.whereNull(`${alias}.hold_status`)
				.where(`${alias}.quantity_in_stock`, ">", 0)
				.where((q) => q.whereNull(`${alias}.expiry_date`).orWhere(`${alias}.expiry_date`, "").orWhere(`${alias}.expiry_date`, ">=", onDate));
		// Products of the organization with sellable stock in this branch
		const sellableProducts = () =>
			db("products as p")
				.where("p.organization_id", req.organizationId)
				.where("p.is_active", 1)
				.whereNull("p.deleted_at")
				.whereExists(function sellable() {
					sellableBatch(this.select(db.raw("1")).from("inventory as x").whereRaw("x.product_id = p.id"), "x");
				});

		const search = queryText(req.query.search).slice(0, 100);
		const barcode = queryText(req.query.barcode);
		// The exact barcode lookup (a scan) needs the plan's Barcode Scanning
		if (barcode) {
			await assertPlanIncludes(db, req.organizationId, "barcodeScanning", req);
		}
		const idsParam = queryText(req.query.ids);
		const limit = Math.min(Math.max(parseInt(queryText(req.query.limit), 10) || 30, 1), POS_MAX_RESULTS);
		const byName = `${nocaseSql(db, "p.name")}, p.id`;

		// Which products, in the order they are shown
		let productIds;
		if (idsParam) {
			const ids = [...new Set(idsParam.split(",").map((id) => id.trim()).filter(Boolean))].slice(0, POS_MAX_RESULTS);
			productIds = (await sellableProducts().whereIn("p.id", ids).orderByRaw(byName).select("p.id")).map((row) => row.id);
		} else if (barcode) {
			productIds = (
				await sellableProducts()
					.where((q) =>
						q
							.where("p.barcode", barcode)
							.orWhereIn("p.id", db("product_barcodes").select("product_id").where("barcode", barcode))
							// A pack's own barcode sells that pack (scanned_pack_id below)
							.orWhereIn("p.id", db("product_packs").select("product_id").where("barcode", barcode))
					)
					.orderByRaw(byName)
					.limit(1)
					.select("p.id")
			).map((row) => row.id);
		} else if (search) {
			const query = sellableProducts();
			whereSearch(query, ["p.name", "p.generic_name", "p.brand", "p.barcode"], search);
			productIds = (await query.orderByRaw(byName).limit(limit).select("p.id")).map((row) => row.id);
		} else {
			// The branch's best sellers of the last 30 days, then by name
			const since = new Date(Date.now() - POS_TOP_SELLER_DAYS * 24 * 60 * 60 * 1000).toISOString();
			const sold = db("sale_items as si")
				.join("sales as s", "si.sale_id", "s.id")
				.where("s.branch_id", targetBranch)
				.where("s.sale_date", ">=", since)
				.groupBy("si.product_id")
				.select("si.product_id", db.raw("SUM(si.quantity) AS sold"));
			whereCounted(sold);
			const best = await sellableProducts()
				.join(sold.as("top"), "top.product_id", "p.id")
				.orderBy("top.sold", "desc")
				.orderByRaw(byName)
				.limit(POS_TOP_SELLERS)
				.select("p.id");
			productIds = best.map((row) => row.id);
			if (productIds.length < POS_TOP_SELLERS) {
				const more = await sellableProducts()
					.whereNotIn("p.id", productIds)
					.orderByRaw(byName)
					.limit(POS_TOP_SELLERS - productIds.length)
					.select("p.id");
				productIds = [...productIds, ...more.map((row) => row.id)];
			}
		}

		if (productIds.length === 0) {
			return res.json(successResponse([]));
		}

		// Their sellable batches. Expired batches can't be sold, so they never
		// reach the POS.
		const inventoryRecords = await sellableBatch(
			db("products as p")
				.join("inventory as i", "p.id", "i.product_id")
				.leftJoin("product_categories as pc", "p.category_id", "pc.id")
				.whereIn("p.id", productIds),
			"i"
		)
			.select(
				"p.id",
				"p.name",
				"p.generic_name",
				"p.barcode",
				"p.dosage_form",
				"p.strength",
				"p.unit_of_measure",
				"p.requires_prescription",
				"p.medicine_class",
				"p.controlled_drug",
				"p.category_id",
				"pc.name as category_name",
				"i.id as inventory_id",
				"i.quantity_in_stock as stock",
				"i.selling_price as price",
				"i.cost_price",
				"i.batch_number",
				"i.expiry_date"
			)
			.orderBy("i.expiry_date", "asc"); // FEFO: earliest expiry first

		// One entry per product with its batches (FEFO order)
		const batchOf = (record) => {
			const batch = {
				inventory_id: record.inventory_id,
				batch_number: record.batch_number,
				expiry_date: record.expiry_date,
				stock: parseFloat(record.stock) || 0,
				price: toApi(fromDbOr0(record.price)),
			};
			if (withCost) batch.cost_price = toApi(fromDbOr0(record.cost_price));
			return batch;
		};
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
					medicine_class: record.medicine_class,
					controlled_drug: Number(record.controlled_drug) === 1,
					category_id: record.category_id,
					category_name: record.category_name,
					// Aggregated values
					stock: parseFloat(record.stock) || 0,
					// Use price from earliest expiry batch (FEFO)
					price: toApi(fromDbOr0(record.price)),
					earliest_expiry: record.expiry_date,
					batches: [batchOf(record)],
				});
			} else {
				// Additional batch for existing product
				const product = productMap.get(productId);
				product.stock += parseFloat(record.stock) || 0;
				product.batches.push(batchOf(record));
			}
		}

		// Their pack sizes (migration 044): the till sells a line by the unit or
		// by a pack, priced by this branch's price of the pack, else the
		// pharmacy's, else size x the batch's price (packPrice)
		const packs = await packsOf(db, productIds, { branchId: targetBranch });
		// ...and their photos (1.5.0), shown on the till's product cards
		const photos = await photosOf(db, "product", productIds);
		for (const product of productMap.values()) {
			product.packs = (packs.get(product.id) || []).map(packToApi);
			product.photo = photos.get(product.id) || null;
			const scanned = barcode && product.barcode !== barcode ? product.packs.find((pack) => pack.barcode === barcode) : null;
			if (scanned) product.scanned_pack_id = scanned.id;
		}

		// In the order chosen above
		res.json(successResponse(productIds.map((id) => productMap.get(id)).filter(Boolean)));
	} catch (error) {
		handleRouteError(error, res, next);
	}
});

// Who may open one sale (details, receipt): the sales of the organization,
// in the user's own branch unless they may see every branch (admins and
// reports.view_all_branches) or have no branch, as in reports, and only their own sales without sales.view_all or
// sales.process_refund (refunds open any sale of the branch). Anything else
// answers 404, so sale ids can't be probed.
const SALE_READ_PERMISSIONS = ["sales.view", "sales.view_all", "sales.process_refund", "pos.access"];

function visibleSale(req) {
	const query = db("sales as s")
		.join("branches as b", "s.branch_id", "b.id")
		.where("s.id", req.params.id)
		.where("b.organization_id", req.organizationId);
	// Another branch's sale: for users who may see every branch (its list
	// is open to them too, reportScope)
	if (req.branchId && !seesEveryBranch(req)) {
		query.where("s.branch_id", req.branchId);
	}
	if (!hasPermission(req, "sales.view_all") && !hasPermission(req, "sales.process_refund")) {
		query.where("s.created_by", req.user.id);
	}
	return query;
}

// GET /api/v1/sales/:id/receipt - Get sale data formatted for receipt
router.get("/:id/receipt", requirePermission(...SALE_READ_PERMISSIONS), async (req, res, next) => {
	try {
		const sale = await visibleSale(req)
			.leftJoin("customers as c", "s.customer_id", "c.id")
			.leftJoin("users as u", "s.created_by", "u.id")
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
				"p.strength",
				"p.unit_of_measure"
			);

		// Get payments
		const payments = await db("sale_payments").where("sale_id", sale.id);

		res.json(successResponse({ ...saleToApi(sale), items: linesForViewer(req, saleItemsToApi(items)), payments: paymentsRowsToApi(payments) }));
	} catch (error) {
		next(error);
	}
});

// GET /api/v1/sales/:id
router.get("/:id", requirePermission(...SALE_READ_PERMISSIONS), async (req, res, next) => {
	try {
		const sale = await visibleSale(req)
			.leftJoin("customers as c", "s.customer_id", "c.id")
			.leftJoin("users as u", "s.created_by", "u.id")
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
			.select("si.*", "p.name as product_name", "p.generic_name", "p.unit_of_measure");

		// Get payments
		const payments = await db("sale_payments").where("sale_id", sale.id);

		res.json(successResponse({ ...saleToApi(sale), items: linesForViewer(req, saleItemsToApi(items)), payments: paymentsRowsToApi(payments) }));
	} catch (error) {
		next(error);
	}
});

// Read the lines of a sale request. Prices come from the batches, so only what
// was picked (product, batch, quantity, pack) and any line discount are used.
// quantity counts the line's unit: packs when pack_id names one of the
// product's packs (whole packs only), else the product's smallest unit.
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
			pack_id: item.pack_id || null,
			// In pesewas
			discount_amount: toPesewas(discount),
		};
	});
}

// Read the tenders of a sale (payments[] of { method, amount, reference } in
// cedis, or just payment_method for one tender of the whole total). They
// must add up to the sale total exactly. total and the amounts returned are
// in pesewas.
function parseTenders(payments, paymentMethod, total) {
	const list =
		Array.isArray(payments) && payments.length > 0
			? payments
			: [{ method: paymentMethod, pesewas: total }];

	const tenders = list.map((payment) => {
		const method = typeof payment?.method === "string" ? payment.method.trim() : "";
		if (!method) {
			throw new ApiError(400, "VALIDATION_ERROR", "Each payment needs a payment method");
		}
		const cedis = payment.pesewas === undefined ? parseNumber(payment.amount) : null;
		const amount = payment.pesewas ?? (cedis === null ? null : toPesewas(cedis));
		// A sale discounted to 0.00 still records its one tender
		if (amount === null || amount < 0 || (amount === 0 && total > 0)) {
			throw new ApiError(400, "VALIDATION_ERROR", `The ${method} payment needs an amount above zero`);
		}
		return {
			// Store credit under one name, however it was sent
			method: isStoreCredit(method) ? STORE_CREDIT : method,
			amount,
			reference: payment.reference ? String(payment.reference).trim() || null : null,
		};
	});

	// Cash-up reads one row per method, so a method may appear only once
	const methods = new Set(tenders.map((tender) => tender.method.toLowerCase()));
	if (methods.size !== tenders.length) {
		throw new ApiError(400, "VALIDATION_ERROR", "Each payment method can only be used once in a sale");
	}

	const paid = sum(tenders.map((tender) => tender.amount));
	if (paid !== total) {
		throw new ApiError(
			400,
			"PAYMENT_MISMATCH",
			`Payments add up to ${formatPlain(paid)} but the sale total is ${formatPlain(total)}`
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
			approval_id,
			pharmacist_approval_id,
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
		const cartDiscountCedis = parseNumber(discount_amount || 0);
		if (cartDiscountCedis === null || cartDiscountCedis < 0) {
			return res
				.status(400)
				.json(errorResponse("VALIDATION_ERROR", "Discounts must be zero or more"));
		}
		// Money from here on is in pesewas
		const cartDiscount = toPesewas(cartDiscountCedis);
		const hasDiscount =
			cartDiscount > 0 || lines.some((line) => line.discount_amount > 0);
		if (hasDiscount && !hasPermission(req, "pos.apply_discount")) {
			return res
				.status(403)
				.json(
					errorResponse("FORBIDDEN", "You do not have permission to apply discounts")
				);
		}
		// Plan features (middleware/features.js), checked before the transaction
		if (hasDiscount) {
			await assertPlanIncludes(db, req.organizationId, "discounts", req);
		}
		// More than one tender is a split payment
		if (Array.isArray(payments) && payments.length > 1) {
			await assertPlanIncludes(db, req.organizationId, "multiPayment", req);
		}
		// A sale against a prescription needs the plan's Prescriptions
		if (prescription_id) {
			await assertPlanIncludes(db, req.organizationId, "prescriptions", req);
		}

		const clientTotalCedis =
			total_amount === undefined || total_amount === null
				? null
				: parseNumber(total_amount);
		if (total_amount !== undefined && total_amount !== null && clientTotalCedis === null) {
			return res
				.status(400)
				.json(errorResponse("VALIDATION_ERROR", "total_amount must be a number"));
		}

		const clientTotal = clientTotalCedis === null ? null : toPesewas(clientTotalCedis);

		// Always the seller's own branch: a different branch_id in the body is
		// ignored (services/branchWrites.js)
		const targetBranch = tillBranch(req, branch_id, "sale");

		const checkout = async (trx) => {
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
					return { sale: { ...saleToApi(existing), payments: paymentsRowsToApi(existingPayments) }, replayed: true };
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

			let customer = null;
			if (customer_id) {
				customer = await trx("customers")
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
					.select("i.*", "p.name as product_name", "p.medicine_class", "p.controlled_drug")
					.first();

				if (!batch) {
					throw new ApiError(
						400,
						"INVENTORY_ERROR",
						`Inventory not found for batch ${line.batch_number}`
					);
				}
				if (batch.hold_status) {
					throw new ApiError(
						400,
						"BATCH_ON_HOLD",
						`${batch.product_name} batch ${batch.batch_number} is on hold (${batch.hold_reason || "quarantine"}) and cannot be sold`
					);
				}
				if (isExpired(batch.expiry_date, saleDay)) {
					throw new ApiError(
						400,
						"BATCH_EXPIRED",
						`${batch.product_name} batch ${batch.batch_number} expired on ${batch.expiry_date} and cannot be sold`
					);
				}

				// Sold by the unit, or by one of the product's packs (migration
				// 044): the branch's price of the pack (migration 049), else the
				// pharmacy's, else size x the batch's price.
				// quantity from here on counts the smallest unit (stock,
				// prescriptions, reports); soldQuantity the line's own unit.
				const pack = await linePack(trx, line.product_id, line.pack_id, { branchId: targetBranch });
				assertWholePacks(line.quantity, pack, `The quantity of ${batch.product_name}`);
				const unitPrice = packPrice(fromDbOr0(batch.selling_price), pack);
				const lineTotal = multiply(unitPrice, line.quantity);
				if (line.discount_amount > lineTotal) {
					throw new ApiError(
						400,
						"VALIDATION_ERROR",
						`The discount on ${batch.product_name} is more than the line total`
					);
				}
				pricedLines.push({
					...line,
					pack,
					soldQuantity: line.quantity,
					quantity: line.quantity * (pack ? pack.size : 1),
					batch,
					unitPrice,
					lineTotal,
					subtotal: lineTotal - line.discount_amount,
				});
			}

			const subtotal = sum(pricedLines.map((line) => line.lineTotal));
			const discountTotal =
				sum(pricedLines.map((line) => line.discount_amount)) + cartDiscount;
			if (discountTotal > subtotal) {
				throw new ApiError(
					400,
					"VALIDATION_ERROR",
					"The discount is more than the sale subtotal"
				);
			}
			const total = subtotal - discountTotal;

			if (clientTotal !== null && clientTotal !== total) {
				throw new ApiError(
					409,
					"PRICE_CHANGED",
					`The sale total is ${formatPlain(total)}, not ${formatPlain(clientTotal)}. Prices may have changed: reload the products and try again.`
				);
			}

			// A discount above Settings' limit needs a supervisor's approval
			// (services/approvals.js), unless the seller may approve discounts
			const saleId = generateId();
			let discountApprovedBy = null;
			if (
				!hasPermission(req, "pos.approve_discounts") &&
				discountNeedsApproval(await controlSettings(trx, req.organizationId), {
					discount: discountTotal,
					subtotal,
				})
			) {
				discountApprovedBy = await useApproval(trx, req, {
					id: approval_id,
					action: "discount",
					amount: discountTotal,
					usedFor: saleId,
					requiredMessage: `A discount of ${formatMoney(discountTotal)} on a ${formatMoney(subtotal)} sale needs a supervisor's approval.`,
				});
			}

			// Prescription-only, controlled and pharmacy medicines need a
			// pharmacist, and so does dispensing a prescription (owner's
			// decisions: services/medicineRules.js, prescriptionDispensing.js).
			// A seller who is one counts as the pharmacist.
			let pharmacistApprovedBy = null;
			const dispensing = prescription_id ? await planDispensing(trx, req, prescription_id, pricedLines, { branchId: targetBranch }) : null;
			const needPharmacist = linesNeedingPharmacist(pricedLines);
			if (needPharmacist.length > 0 || dispensing) {
				pharmacistApprovedBy = hasPermission(req, "prescriptions.dispense")
					? req.user.id
					: await useApproval(trx, req, {
							id: pharmacist_approval_id,
							action: "pharmacist",
							amount: subtotal,
							usedFor: saleId,
							requiredCode: "PHARMACIST_REQUIRED",
							invalidCode: "PHARMACIST_APPROVAL_INVALID",
							requiredMessage: dispensing
								? `Dispensing prescription ${dispensing.prescription.prescription_number} needs a pharmacist's check.`
								: `${needPharmacist.join(", ")} ${needPharmacist.length === 1 ? "needs" : "need"} a pharmacist.`,
						});
			}

			const tenders = parseTenders(payments, payment_method, total);
			const isMixedPayment = tenders.length > 1;

			// Paying with store credit needs the customer whose credit it is
			// (services/storeCredit.js); the balance is checked when it is spent
			const creditTender = tenders.find((tender) => tender.method === STORE_CREDIT);
			if (creditTender && !customer) {
				throw new ApiError(
					400,
					"CUSTOMER_REQUIRED",
					"Choose the customer whose store credit pays for this sale"
				);
			}

			// Only a single cash tender can be more than the total (change given)
			let amountTendered = total;
			let changeAmount = 0;
			const cashHandedOver = parseNumber(amount_tendered);
			if (
				!isMixedPayment &&
				tenders[0].method.toLowerCase() === "cash" &&
				cashHandedOver !== null
			) {
				const handedOver = toPesewas(cashHandedOver);
				if (handedOver < total) {
					throw new ApiError(
						400,
						"VALIDATION_ERROR",
						"Amount tendered is less than the sale total"
					);
				}
				amountTendered = handedOver;
				changeAmount = handedOver - total;
			}

			const saleNumber = await nextDocumentNumber(trx, "sale", targetBranch);

			// The till the money goes into: the seller's open cash session, or
			// the branch's latest open one. Unless the pharmacy requires an open
			// till (above), a sale is never refused for want of a session;
			// without one it is in no cash-up.
			const cashSessionId = await findTillSession(trx, targetBranch, req.user.id);

			const sale = {
				id: saleId,
				branch_id: targetBranch,
				sale_number: saleNumber,
				sale_date: now(),
				customer_id: customer_id || null,
				prescription_id: prescription_id || null,
				subtotal: toDb(subtotal),
				discount_amount: toDb(discountTotal),
				discount_approved_by: discountApprovedBy,
				pharmacist_approved_by: pharmacistApprovedBy,
				tax_amount: toDb(0),
				total_amount: toDb(total),
				payment_method: isMixedPayment
					? `Mixed (${tenders.map((tender) => tender.method).join(", ")})`
					: tenders[0].method,
				is_mixed_payment: isMixedPayment,
				amount_tendered: toDb(amountTendered),
				change_amount: toDb(changeAmount),
				status: "completed",
				refund_total: toDb(0),
				net_amount: toDb(total),
				// Units as sold (a pack counts once)
				net_item_count: pricedLines.reduce((sum, line) => sum + line.soldQuantity, 0),
				idempotency_key: idempotencyKey,
				cash_session_id: cashSessionId,
				created_by: req.user.id,
				created_at: now(),
				updated_at: now(),
			};

			await trx("sales").insert(sale);
			// What the sale dispensed of its prescription
			if (dispensing) await applyDispensing(trx, req, dispensing, sale);

			// What each line was paid: the total split over the lines by value
			// (largest remainder), so refunds, reports and receipts all read the
			// same amounts and they add up to the total
			const paidAmounts = allocate(total, pricedLines.map((line) => line.subtotal));

			for (const [index, line] of pricedLines.entries()) {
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
					// The smallest unit; unit_price is the price of one of the
					// line's own unit (a pack, pack_size of them)
					quantity: line.quantity,
					...packColumns(line.pack),
					// The batch cost of one smallest unit, as stored
					cost_price: toDb(fromDb(line.batch.cost_price)),
					unit_price: toDb(line.unitPrice),
					discount_amount: toDb(line.discount_amount),
					subtotal: toDb(line.subtotal),
					paid_amount: toDb(paidAmounts[index]),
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
				amount: toDb(tender.amount),
				reference: tender.reference,
				created_at: now(),
			}));
			await trx("sale_payments").insert(salePayments);

			if (creditTender) {
				const { balance } = await spendCredit(trx, {
					customer,
					amount: creditTender.amount,
					organizationId: req.organizationId,
					branchId: targetBranch,
					saleId: sale.id,
					userId: req.user.id,
				});
				await createAuditLog(trx, {
					organizationId: req.organizationId,
					userId: req.user.id,
					branchId: targetBranch,
					entityType: "customer",
					entityId: customer.id,
					action: "store_credit_used",
					description: `Store credit of ${formatPlain(creditTender.amount)} used by ${customer.full_name} on sale ${sale.sale_number} (balance ${formatPlain(balance)})`,
					newValues: { sale_number: sale.sale_number, amount: toApi(creditTender.amount), balance: toApi(balance) },
					ipAddress: req.ip || req.connection?.remoteAddress,
					userAgent: req.headers["user-agent"],
				});
			}

			await createAuditLog(trx, {
				organizationId: req.organizationId,
				userId: req.user.id,
				branchId: targetBranch,
				entityType: "sale",
				entityId: sale.id,
				action: "create",
				// Audit entries keep cedis
				description: `Sale ${sale.sale_number} completed for ${formatPlain(total)}`,
				newValues: {
					sale_number: sale.sale_number,
					total_amount: toApi(total),
					payment_method: sale.payment_method,
					item_count: pricedLines.length,
				},
				ipAddress: req.ip || req.connection?.remoteAddress,
				userAgent: req.headers["user-agent"],
			});

			return { sale: { ...saleToApi(sale), payments: paymentsRowsToApi(salePayments) }, replayed: false };
		};

		let result;
		try {
			result = await db.transaction(checkout);
		} catch (error) {
			// Both copies of one checkout at the same moment (PostgreSQL runs them
			// side by side): the first was saved, so this one returns it
			const sameCheckout = isUniqueViolation(error, { name: "sales_idempotency_key_unique", columns: "sales.idempotency_key" });
			if (!idempotencyKey || !sameCheckout) throw error;
			result = await db.transaction(checkout);
		}

		res.status(result.replayed ? 200 : 201).json(successResponse(result.sale));
	} catch (error) {
		handleRouteError(error, res, next);
	}
});

export default router;
