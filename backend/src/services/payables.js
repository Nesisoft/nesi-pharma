/**
 * Accounts payable (1.5.0): how old the money owed to suppliers is, and
 * supplier credit from returns paying their invoices.
 *
 * Aging: each posted or part-paid invoice with something left to pay is
 * counted by how many days past its due date it is on the chosen day (an
 * invoice without a due date is due on its invoice date): not yet due, 1-30,
 * 31-60, 61-90 and over 90 days. Days are this PC's local days (YYYY-MM-DD).
 *
 * Supplier credit: a return to a supplier (routes/supplierReturns.js) is
 * owed back as credit. Applying it to one of their open invoices works like a
 * payment (owner's decision: someone chooses the invoice): a
 * supplier_payments row with payment_method 'credit_note' and
 * credit_return_id, the invoice's and the supplier account's balances, and
 * the return's credit_applied, in one transaction.
 */
import { generateId, now, today, createAuditLog, nextDocumentNumber, ApiError } from '../utils/helpers.js';
import { fromDbOr0, fromDbSum, toDb, toApi, moneySql } from '../utils/moneyDb.js';
import { formatPlain } from '../constants/money.js';

export const AGING_BUCKETS = Object.freeze(['current', 'days_1_30', 'days_31_60', 'days_61_90', 'over_90']);

const DAY_KEY = /^\d{4}-\d{2}-\d{2}/;

/** Whole days from one local day (YYYY-MM-DD) to another; null for a missing date */
export function daysBetween(fromKey, toKey) {
  if (!DAY_KEY.test(String(fromKey || '')) || !DAY_KEY.test(String(toKey || ''))) return null;
  const [fy, fm, fd] = String(fromKey).slice(0, 10).split('-').map(Number);
  const [ty, tm, td] = String(toKey).slice(0, 10).split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

/** The bucket of an invoice `daysOverdue` days past its due date */
export function agingBucket(daysOverdue) {
  if (daysOverdue === null || daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return 'days_1_30';
  if (daysOverdue <= 60) return 'days_31_60';
  if (daysOverdue <= 90) return 'days_61_90';
  return 'over_90';
}

const emptyRow = () => Object.fromEntries([...AGING_BUCKETS, 'total'].map((key) => [key, 0]));

/**
 * Pure: the aging of open invoices (rows with supplier_id, supplier_name,
 * balance_due and invoice_date / due_date, money in pesewas) on day asOf,
 * with each supplier's unused credit (credits: { supplierId: pesewas }).
 * Suppliers owed the most first. Money in pesewas.
 */
export function buildAging(invoices, credits = {}, asOf = today()) {
  const bySupplier = new Map();
  const totals = emptyRow();
  for (const invoice of invoices) {
    const balance = Number(invoice.balance_due) || 0;
    if (balance <= 0) continue;
    const due = invoice.due_date || invoice.invoice_date;
    const days = daysBetween(due, asOf);
    const bucket = agingBucket(days);
    let row = bySupplier.get(invoice.supplier_id);
    if (!row) {
      row = { supplier_id: invoice.supplier_id, supplier_name: invoice.supplier_name, ...emptyRow(), invoices: 0, oldest_due_date: null, most_days_overdue: 0 };
      bySupplier.set(invoice.supplier_id, row);
    }
    row[bucket] += balance;
    row.total += balance;
    row.invoices += 1;
    const dueKey = String(due || '').slice(0, 10) || null;
    if (dueKey && (!row.oldest_due_date || dueKey < row.oldest_due_date)) row.oldest_due_date = dueKey;
    row.most_days_overdue = Math.max(row.most_days_overdue, days || 0);
    totals[bucket] += balance;
    totals.total += balance;
  }
  const suppliers = [...bySupplier.values()]
    .map((row) => ({ ...row, credit_available: Number(credits[row.supplier_id]) || 0 }))
    .sort((a, b) => b.total - a.total || String(a.supplier_name).localeCompare(String(b.supplier_name)));
  return { as_of: asOf, suppliers, totals };
}

/** An aging row (pesewas) as the API sends it (cedis) */
export function agingRowToApi(row) {
  const copy = { ...row };
  for (const key of [...AGING_BUCKETS, 'total', 'credit_available']) {
    if (key in copy) copy[key] = toApi(copy[key]);
  }
  return copy;
}

/**
 * Inside a transaction: pay invoice `invoice` with `amount` pesewas of the
 * credit of supplier return `creditReturn`. Both rows as read in the
 * transaction. Returns the supplier_payments row written.
 */
export async function applySupplierCredit(trx, req, { creditReturn, invoice, amount }) {
  if (creditReturn.supplier_id !== invoice.supplier_id) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'That invoice belongs to another supplier.');
  }
  if (!['posted', 'partial'].includes(invoice.status)) {
    throw new ApiError(400, 'INVALID_STATUS', 'Credit can only pay a posted invoice with something left to pay.');
  }
  const remaining = fromDbOr0(creditReturn.total_credit) - fromDbOr0(creditReturn.credit_applied);
  const balance = fromDbOr0(invoice.balance_due);
  if (!(amount > 0)) throw new ApiError(400, 'VALIDATION_ERROR', 'The amount must be above zero.');
  if (amount > remaining) {
    throw new ApiError(400, 'NOT_ENOUGH_CREDIT', `Only ${formatPlain(remaining)} of this return's credit is left.`);
  }
  if (amount > balance) {
    throw new ApiError(400, 'VALIDATION_ERROR', `The invoice has only ${formatPlain(balance)} left to pay.`);
  }

  // Guarded on the balances read above: a payment or credit that raced this
  // one changes them, and then this one is refused instead of overpaying
  const newPaid = fromDbOr0(invoice.amount_paid) + amount;
  const newBalance = fromDbOr0(invoice.total_amount) - newPaid;
  const invoiceUpdated = await trx('supplier_invoices')
    .where({ id: invoice.id, balance_due: invoice.balance_due })
    .whereIn('status', ['posted', 'partial'])
    .update({ amount_paid: toDb(newPaid), balance_due: toDb(newBalance), status: newBalance <= 0 ? 'paid' : 'partial', updated_at: now() });
  const creditUpdated = await trx('supplier_returns')
    .where({ id: creditReturn.id, credit_applied: creditReturn.credit_applied })
    .update({ credit_applied: toDb(fromDbOr0(creditReturn.credit_applied) + amount), updated_at: now() });
  if (invoiceUpdated === 0 || creditUpdated === 0) {
    throw new ApiError(409, 'CONFLICT', 'The invoice or the credit was changed meanwhile; reload and try again.');
  }

  const payment = {
    id: generateId(),
    organization_id: req.organizationId,
    branch_id: req.branchId || invoice.branch_id,
    supplier_id: invoice.supplier_id,
    invoice_id: invoice.id,
    payment_reference: await nextDocumentNumber(trx, 'supplier_payment', req.organizationId, { branchId: req.branchId || invoice.branch_id }),
    amount: toDb(amount),
    payment_method: 'credit_note',
    payment_date: today(),
    reference_number: creditReturn.supplier_credit_note_number || creditReturn.return_number,
    notes: `Credit from return ${creditReturn.return_number}`,
    credit_return_id: creditReturn.id,
    created_by: req.user.id,
    created_at: now(),
  };
  await trx('supplier_payments').insert(payment);
  await trx('supplier_accounts')
    .where({ supplier_id: invoice.supplier_id, organization_id: req.organizationId })
    .update({
      total_paid: trx.raw(moneySql('COALESCE(total_paid, 0) + ?'), [toDb(amount)]),
      balance_due: trx.raw(moneySql('COALESCE(balance_due, 0) - ?'), [toDb(amount)]),
      last_payment_date: payment.payment_date,
      updated_at: now(),
    });
  await createAuditLog(trx, {
    organizationId: req.organizationId,
    userId: req.user.id,
    branchId: payment.branch_id,
    entityType: 'supplier_payment',
    entityId: payment.id,
    action: 'apply_credit',
    description: `Applied ${formatPlain(amount)} of credit from return ${creditReturn.return_number} to invoice ${invoice.invoice_number}`,
    newValues: { payment_reference: payment.payment_reference, amount: toApi(amount), return_number: creditReturn.return_number, invoice_number: invoice.invoice_number },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });
  return payment;
}

/** Unused credit per supplier of an organization (pesewas), for suppliers `supplierIds` (all when null) */
export async function supplierCredits(knex, organizationId, supplierIds = null) {
  const query = knex('supplier_returns')
    .where('organization_id', organizationId)
    .groupBy('supplier_id')
    .select('supplier_id', knex.raw('SUM(total_credit - credit_applied) AS remaining'));
  if (supplierIds) query.whereIn('supplier_id', supplierIds);
  const rows = await query;
  return Object.fromEntries(rows.map((row) => [row.supplier_id, Math.max(0, fromDbSum(row.remaining) || 0)]));
}
