/**
 * Accounts payable (1.5.0): payables aging, returns to suppliers and their
 * credit, and expenses. The rules live on the server
 * (backend/src/services/payables.js, routes/supplierReturns.js, routes/expenses.js).
 */
import { api } from "../api/client";
import { withBranch } from "../utils/branchScope";
import { EXPENSE_CATEGORIES, EXPENSE_PAYMENT_METHODS } from "../../backend/src/constants/expenses.js";

export { EXPENSE_CATEGORIES, EXPENSE_PAYMENT_METHODS };

// The aging columns, in order (GET /supplier-invoices/aging)
export const AGING_COLUMNS = [
	{ key: "current", label: "Not yet due" },
	{ key: "days_1_30", label: "1-30 days" },
	{ key: "days_31_60", label: "31-60 days" },
	{ key: "days_61_90", label: "61-90 days" },
	{ key: "over_90", label: "Over 90 days" },
];

/** What each supplier is owed by age, on asOf (YYYY-MM-DD; today when empty), in the branch shown (null: the user's own) */
export const getPayablesAging = async (asOf, branch = null) => (await api.get("/supplier-invoices/aging", withBranch(branch, asOf ? { as_of: asOf } : {}))).data;

export const getSupplierReturn = async (id) => (await api.get(`/supplier-returns/${id}`)).data;

/**
 * Return batches to a supplier: { supplierId, reason, creditNoteNumber,
 * notes, lines: [{ inventoryId, quantity, unitCost }], applyToInvoiceId }
 */
export const createSupplierReturn = async ({ supplierId, reason, creditNoteNumber, notes, lines, applyToInvoiceId }) =>
	(
		await api.post("/supplier-returns", {
			supplier_id: supplierId,
			reason,
			supplier_credit_note_number: creditNoteNumber || undefined,
			notes: notes || undefined,
			items: lines.map((line) => ({
				inventory_id: line.inventoryId,
				quantity: Number(line.quantity),
				...(line.unitCost === "" || line.unitCost === null || line.unitCost === undefined ? {} : { unit_cost: Number(line.unitCost) }),
				// Quantity and unit cost per pack (pack sizes)
				...(line.packId ? { pack_id: line.packId } : {}),
			})),
			apply_to_invoice_id: applyToInvoiceId || undefined,
		})
	).data;

/** Pay one of the supplier's open invoices with a return's credit (amount: cedis, or all it can) */
export const applySupplierCredit = async (returnId, invoiceId, amount = null) =>
	(await api.post(`/supplier-returns/${returnId}/apply`, { invoice_id: invoiceId, ...(amount ? { amount } : {}) })).data;

/** A supplier's open (posted or part-paid) invoices, oldest due first */
export const getOpenInvoices = async (supplierId) => {
	const response = await api.get("/supplier-invoices", { supplier_id: supplierId, status: "posted,partial", sort: "due_date", limit: 100 });
	return Array.isArray(response?.data) ? response.data : [];
};

export const getExpenseSummary = async (period, branch = null) => (await api.get("/expenses/summary", withBranch(branch, { period }))).data;

/** { expenseDate, category, description, payee, amount, paymentMethod, reference, paidFromTill } */
export const createExpense = async (expense) =>
	(
		await api.post("/expenses", {
			expense_date: expense.expenseDate || undefined,
			category: expense.category,
			description: expense.description,
			payee: expense.payee || undefined,
			amount: Number(expense.amount),
			payment_method: expense.paymentMethod,
			reference: expense.reference || undefined,
			paid_from_till: Boolean(expense.paidFromTill),
		})
	).data;

export const voidExpense = async (id, reason) => (await api.post(`/expenses/${id}/void`, { reason })).data;
