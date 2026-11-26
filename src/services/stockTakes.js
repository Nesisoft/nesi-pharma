/**
 * Stock history and stock takes (1.5.0)
 *
 * - Stock history: every change to a batch (GET /inventory/movements) and
 *   the check that each batch's history ends at its current quantity
 *   (GET /inventory/reconciliation).
 * - Stock takes (/stock-takes): count the branch's stock, blind or not, and
 *   have someone with "Approve Stock Takes" apply the differences found.
 *   The rules live on the server (backend/src/routes/stockTakes.js).
 */
import { api } from "../api/client";

// What happened to a batch, as GET /inventory/movements names it (?kind=)
export const MOVEMENT_KIND_LABELS = {
	sale: "Sale",
	customer_refund: "Customer refund",
	goods_receipt: "Goods received",
	stock_added: "Stock added",
	opening_stock: "Opening stock (import)",
	adjustment: "Adjustment",
	stock_take: "Stock take",
	disposal: "Disposed",
	supplier_return: "Returned to supplier",
};

export const STOCK_TAKE_STATUS_LABELS = {
	counting: "Counting",
	submitted: "Waiting for approval",
	approved: "Approved",
	cancelled: "Cancelled",
};

// Reasons offered for a difference (any text is accepted)
export const VARIANCE_REASONS = [
	"Damaged or broken",
	"Expired, not recorded",
	"Missing or stolen",
	"Sold under another batch",
	"Received but not recorded",
	"Counting error last time",
	"Found (misplaced)",
];

/** Is a stock take still open (being counted or waiting for approval)? */
export const isOpenStockTake = (take) => take?.status === "counting" || take?.status === "submitted";

/**
 * A difference shown with its sign: "+2", "-1.5", "0"; "" when unknown.
 */
export function formatChange(value) {
	if (value === null || value === undefined || value === "") return "";
	const number = Number(value);
	if (!Number.isFinite(number)) return "";
	return number > 0 ? `+${number}` : String(number);
}

/**
 * The quantity typed into a count box, as the server takes it: null for an
 * empty box; otherwise a number of 0 or more with at most 2 decimals, or
 * undefined when it is not one (the box shows an error and nothing is saved).
 */
export function parseCountInput(text) {
	const value = String(text ?? "").trim();
	if (value === "") return null;
	if (!/^\d+(\.\d{1,2})?$/.test(value)) return undefined;
	return Number(value);
}

export const getStockMovements = (params = {}) => api.get("/inventory/movements", params);

export const checkStockHistory = async (params = {}) => (await api.get("/inventory/reconciliation", params)).data;

export const startStockTake = async ({ blind = false, categoryId = null, includeEmpty = false, notes = "" } = {}) =>
	(
		await api.post("/stock-takes", {
			blind,
			category_id: categoryId || undefined,
			include_empty: includeEmpty,
			notes: notes || undefined,
		})
	).data;

export const getStockTake = async (id) => (await api.get(`/stock-takes/${id}`)).data;

/** The branch's stock take that is still open, or null */
export const getOpenStockTake = async () => {
	const response = await api.get("/stock-takes", { status: "open", limit: 1 });
	return Array.isArray(response?.data) && response.data.length > 0 ? response.data[0] : null;
};

/** Save a count line: { counted_quantity } and/or { reason } */
export const saveCountLine = async (stockTakeId, lineId, changes) =>
	(await api.put(`/stock-takes/${stockTakeId}/lines/${lineId}`, changes)).data;

const action = (name) => async (id, notes) =>
	(await api.post(`/stock-takes/${id}/${name}`, notes ? { notes } : {})).data;

export const submitStockTake = action("submit");
export const approveStockTake = action("approve");
export const reopenStockTake = action("reopen");
export const cancelStockTake = action("cancel");
