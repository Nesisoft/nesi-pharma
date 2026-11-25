/**
 * Store credit (migration 035): money a customer can spend at the till
 * instead of being paid back.
 *
 * The rules (owner's decisions):
 * - A refund "as store credit" adds the refund to the credit of the sale's
 *   customer. A sale made without a customer needs one chosen at the refund.
 * - A sale can be paid, all or partly, with the customer's store credit (the
 *   "Store Credit" tender): never more than their balance.
 * - Store credit is only spent at the till, never paid out in cash. So a
 *   sale paid with it can't be refunded in cash: refunded to the original
 *   payment method, its store credit part goes back to the customer's
 *   credit (the same share rule as the cash part, cashSessions.js).
 * - The credit is the customer's in the whole organization: any branch can
 *   take it.
 *
 * customer_credits is a ledger: a row per refund that added credit (amount
 * above 0) and per sale that spent it (below 0). The balance is their sum.
 * Every amount here is in pesewas; the routes send cedis.
 */
import { generateId, now, ApiError } from '../utils/helpers.js';
import { fromDbOr0, fromDbSum, toDb } from '../utils/moneyDb.js';
import { formatPlain, roundHalfAwayFromZero } from '../constants/money.js';
import { tenderShareOfRefund } from './cashSessions.js';

// The tender's name, as the till sends it and sale_payments stores it
export const STORE_CREDIT = 'Store Credit';

const methodKey = (method) => String(method ?? '').toLowerCase().replace(/[^a-z]/g, '');

/** Is this payment method store credit ('Store Credit', 'store_credit'...)? */
export function isStoreCredit(method) {
  return methodKey(method) === 'storecredit';
}

/** A customer's store credit balance, in pesewas */
export async function creditBalance(knex, customerId) {
  const row = await knex('customer_credits').where('customer_id', customerId).first(knex.raw('COALESCE(SUM(amount), 0) AS balance'));
  return roundHalfAwayFromZero(fromDbSum(row?.balance)) || 0;
}

/**
 * The balance column for a query on customers (store_credit, in the stored
 * unit), for lists that show each customer's credit
 */
export function creditBalanceColumn(knex) {
  return knex('customer_credits as cc')
    .whereRaw('cc.customer_id = customers.id')
    .select(knex.raw('COALESCE(SUM(cc.amount), 0)'))
    .as('store_credit');
}

/**
 * Write a ledger row: amount above 0 adds credit, below 0 spends it.
 * Returns the row.
 */
async function writeCredit(trx, { organizationId, customerId, branchId, amount, kind, saleId = null, returnId = null, userId }) {
  const row = {
    id: generateId(),
    organization_id: organizationId,
    customer_id: customerId,
    branch_id: branchId,
    amount: toDb(amount),
    kind,
    sale_id: saleId,
    return_id: returnId,
    user_id: userId,
    created_at: now(),
  };
  await trx('customer_credits').insert(row);
  return row;
}

/**
 * Spend `amount` of the customer's credit on a sale (inside its
 * transaction). Refused with NOT_ENOUGH_CREDIT when the balance is less.
 */
export async function spendCredit(trx, { customer, amount, ...rest }) {
  const balance = await creditBalance(trx, customer.id);
  if (amount > balance) {
    throw new ApiError(
      400,
      'NOT_ENOUGH_CREDIT',
      `${customer.full_name} has ${formatPlain(balance)} of store credit, less than the ${formatPlain(amount)} asked for.`
    );
  }
  await writeCredit(trx, { ...rest, customerId: customer.id, amount: -amount, kind: 'sale' });
  return { balance: balance - amount };
}

/** Add `amount` (above 0) to the customer's credit from a refund */
export async function addRefundCredit(trx, { customer, amount, ...rest }) {
  await writeCredit(trx, { ...rest, customerId: customer.id, amount, kind: 'refund' });
  return { balance: await creditBalance(trx, customer.id) };
}

/** The store credit a sale was paid with, in pesewas */
export async function storeCreditPaidOnSale(knex, saleId) {
  const tenders = await knex('sale_payments').where('sale_id', saleId).select('payment_method', 'amount');
  return tenders.filter((tender) => isStoreCredit(tender.payment_method)).reduce((total, tender) => total + fromDbOr0(tender.amount), 0);
}

/**
 * The store credit a refund gives back: all of it for a store_credit
 * refund, the store credit share of the sale for original_method, nothing
 * for cash (refused on a sale paid with store credit, see refundCreditRule).
 * sale: the sale row before the refund (its total and refund_total).
 */
export function creditOfRefund({ method, amount, sale, creditPaid }) {
  if (method === 'store_credit') return amount;
  if (method === 'original_method') {
    return tenderShareOfRefund({
      amount,
      saleTotal: fromDbOr0(sale.total_amount),
      paid: creditPaid,
      before: fromDbOr0(sale.refund_total),
    });
  }
  return 0;
}

/**
 * Who gets the store credit of a refund, checked before it is booked: the
 * sale's customer, or for a sale made without one the customer chosen at
 * the refund (chosenCustomerId). Returns the customer row, or null when
 * the refund gives no credit. Throws a 400 when the refund can't be made.
 */
export async function refundCreditCustomer(trx, req, { method, sale, creditPaid, chosenCustomerId }) {
  if (method === 'cash' && creditPaid > 0) {
    throw new ApiError(
      400,
      'STORE_CREDIT_NOT_CASH',
      'This sale was paid with store credit, which is not paid out in cash. Refund it to the original payment method (its store credit part goes back to the customer\'s credit) or as store credit.'
    );
  }
  const givesCredit = method === 'store_credit' || (method === 'original_method' && creditPaid > 0);
  if (!givesCredit) return null;

  const findCustomer = (id) => trx('customers').where('id', id).where('organization_id', req.organizationId).first();
  const chosen = typeof chosenCustomerId === 'string' && chosenCustomerId.trim() ? chosenCustomerId.trim() : null;

  if (sale.customer_id) {
    const customer = await findCustomer(sale.customer_id);
    if (chosen && chosen !== sale.customer_id) {
      throw new ApiError(400, 'VALIDATION_ERROR', `This sale is ${customer?.full_name || 'another customer'}'s: the store credit goes to them.`);
    }
    if (customer) return customer;
  }
  if (!chosen) {
    throw new ApiError(400, 'CUSTOMER_REQUIRED', 'This sale has no customer: choose the customer who gets the store credit.');
  }
  const customer = await findCustomer(chosen);
  if (!customer) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Customer not found');
  }
  return customer;
}

/**
 * A customer's store credit: { balance, entries } with the newest entries
 * first (limit of them), each with its sale or refund number and who
 * recorded it. Amounts in pesewas.
 */
export async function creditHistory(knex, customerId, { limit = 50 } = {}) {
  const balance = await creditBalance(knex, customerId);
  const entries = await knex('customer_credits as cc')
    .leftJoin('sales as s', 'cc.sale_id', 's.id')
    .leftJoin('returns as r', 'cc.return_id', 'r.id')
    .leftJoin('users as u', 'cc.user_id', 'u.id')
    .leftJoin('branches as b', 'cc.branch_id', 'b.id')
    .where('cc.customer_id', customerId)
    .orderBy('cc.created_at', 'desc')
    .orderByRaw('cc.rowid DESC')
    .limit(limit)
    .select(
      'cc.id',
      'cc.kind',
      'cc.amount',
      'cc.sale_id',
      'cc.return_id',
      'cc.created_at',
      's.sale_number',
      'r.return_number',
      'u.full_name as user_name',
      'b.name as branch_name'
    );
  return { balance, entries: entries.map((entry) => ({ ...entry, amount: fromDbOr0(entry.amount) })) };
}
