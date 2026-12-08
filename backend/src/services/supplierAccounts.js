/**
 * A supplier's account (supplier_accounts: invoiced, paid, owed), worked out
 * again from its invoices and payments, the rule migration 029 repaired every
 * account with: posted, part-paid and paid invoices count; payments count when
 * they are on such an invoice.
 *
 * The routes keep an account up to date as they post, pay, cancel and void.
 * On the cloud (sync, phase 3 step 3) every branch's invoices and payments
 * arrive from their PCs, and supplier_accounts isn't synced (each database
 * keeps its own), so the cloud works the accounts of the suppliers a batch
 * touched out again from everything it holds.
 */
import { generateId, now } from '../utils/helpers.js';
import { fromDbSum, toDb } from '../utils/moneyDb.js';

const COUNTED_STATUSES = ['posted', 'partial', 'paid'];

/**
 * Work out each supplier's account again (a missing account is added).
 * Suppliers that aren't the organization's are left out. Inside the caller's
 * transaction.
 */
export async function recomputeSupplierAccounts(trx, organizationId, supplierIds) {
  const ids = [...new Set((supplierIds || []).filter((id) => typeof id === 'string' && id))];
  for (const supplierId of ids) {
    const supplier = await trx('suppliers').where({ id: supplierId, organization_id: organizationId }).first('id');
    if (!supplier) continue;

    const invoices = await trx('supplier_invoices')
      .where({ supplier_id: supplierId, organization_id: organizationId })
      .whereIn('status', COUNTED_STATUSES)
      .first(
        trx.raw('COALESCE(SUM(total_amount), 0) AS invoiced'),
        trx.raw('COALESCE(SUM(balance_due), 0) AS due'),
        trx.raw('MAX(invoice_date) AS last_invoice_date')
      );
    const payments = await trx('supplier_payments as sp')
      .join('supplier_invoices as si', 'sp.invoice_id', 'si.id')
      .where('si.supplier_id', supplierId)
      .where('si.organization_id', organizationId)
      .whereIn('si.status', COUNTED_STATUSES)
      .first(trx.raw('COALESCE(SUM(sp.amount), 0) AS paid'), trx.raw('MAX(sp.payment_date) AS last_payment_date'));

    const at = now();
    const figures = {
      total_invoiced: toDb(fromDbSum(invoices?.invoiced)),
      total_paid: toDb(fromDbSum(payments?.paid)),
      balance_due: toDb(fromDbSum(invoices?.due)),
      last_invoice_date: invoices?.last_invoice_date || null,
      last_payment_date: payments?.last_payment_date || null,
      updated_at: at,
    };
    const updated = await trx('supplier_accounts').where({ supplier_id: supplierId, organization_id: organizationId }).update(figures);
    if (!Number(updated)) {
      await trx('supplier_accounts').insert({
        id: generateId(),
        organization_id: organizationId,
        supplier_id: supplierId,
        ...figures,
        created_at: at,
      });
    }
  }
}
