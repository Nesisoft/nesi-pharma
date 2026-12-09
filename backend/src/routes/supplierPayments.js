import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { lockForUpdate } from '../db/dialect.js';
import { toPesewas, formatPlain } from '../constants/money.js';
import { fromDbOr0, toDb, toApi, rowToApi, rowsToApi, moneySql, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { parseListQuery, applySort, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { reportScope, whereInScope } from '../services/reportAccess.js';
import { assertBranchWritable } from '../services/branchWrites.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('supplierInvoicing'));

const PAYMENT_SORTS = {
  payment_date: { columns: ['sp.payment_date', 'sp.id'], order: 'desc' },
  amount: { columns: ['sp.amount', 'sp.id'], order: 'desc' },
};

// GET /api/v1/supplier-payments - payments to suppliers of the organization
// (accounts payable are kept per organization), newest first. ?search=
// (payment reference, the supplier's reference, invoice number, supplier
// name), ?supplier_id=, ?invoice_id=, ?payment_method=, ?period= or
// ?date_from=&date_to= (payment date)
router.get('/', requirePermission('supplier_payments.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: PAYMENT_SORTS, defaultSort: 'payment_date' });

    // The invoices' branch: the user's own, another for users who see every branch
    const scope = await reportScope(db, req, 'supplier payments');
    const query = db('supplier_payments as sp')
      .join('suppliers as s', 'sp.supplier_id', 's.id')
      .join('supplier_invoices as si', 'sp.invoice_id', 'si.id')
      .where('sp.organization_id', scope.organizationId);
    whereInScope(query, scope, 'si.branch_id');
    for (const filter of ['supplier_id', 'invoice_id', 'payment_method']) {
      const value = queryText(req.query[filter]);
      if (value) query.where(`sp.${filter}`, value);
    }
    whereInWindow(query, 'sp.payment_date', parseDateWindow(req.query), { dateOnly: true });
    whereSearch(query, ['sp.payment_reference', 'sp.reference_number', 'si.invoice_number', 's.name'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const payments = await applySort(query, PAYMENT_SORTS, list)
      .select('sp.*', 's.name as supplier_name', 'si.invoice_number')
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(rowsToApi(payments, MONEY_COLUMNS.supplier_payments), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/supplier-payments
// The supplier comes from the invoice. The payment, the invoice balance and
// the supplier account are updated in one transaction.
router.post('/', requirePermission('supplier_payments.create'), async (req, res, next) => {
  try {
    const { invoice_id, payment_method, payment_date, reference_number, notes } = req.body;
    const amount = parseNumber(req.body.amount);

    if (!invoice_id || !payment_method) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Invoice, amount, and payment method are required'));
    }
    if (amount === null || amount <= 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Payment amount must be a number above zero'));
    }
    // In pesewas
    const paymentAmount = toPesewas(amount);

    const payment = await db.transaction(async trx => {
      // Locked until the payment is saved: a payment at the same moment waits
      // and then checks against the new balance
      const invoice = await lockForUpdate(trx('supplier_invoices')
        .where('id', invoice_id)
        .where('organization_id', req.organizationId)
        .first());

      if (!invoice) {
        throw new ApiError(404, 'NOT_FOUND', 'Invoice not found');
      }
      await assertBranchWritable(trx, req, invoice.branch_id, 'This invoice belongs to another branch: pay it there.');

      if (req.body.supplier_id && req.body.supplier_id !== invoice.supplier_id) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'The invoice belongs to a different supplier');
      }

      if (!['posted', 'partial'].includes(invoice.status)) {
        throw new ApiError(400, 'INVALID_STATUS', 'Can only pay posted invoices');
      }

      const balanceDue = fromDbOr0(invoice.balance_due);
      if (paymentAmount > balanceDue) {
        throw new ApiError(400, 'VALIDATION_ERROR', `Payment amount exceeds balance due (${formatPlain(balanceDue)})`);
      }

      const newAmountPaid = fromDbOr0(invoice.amount_paid) + paymentAmount;
      const newBalance = fromDbOr0(invoice.total_amount) - newAmountPaid;

      // Guarded on the balance read above: a payment that raced this one
      // changes it, and then this one is refused instead of overpaying
      const updated = await trx('supplier_invoices')
        .where('id', invoice.id)
        .where('balance_due', invoice.balance_due)
        .whereIn('status', ['posted', 'partial'])
        .update({
          amount_paid: toDb(newAmountPaid),
          balance_due: toDb(newBalance),
          status: newBalance <= 0 ? 'paid' : 'partial',
          updated_at: now()
        });
      if (updated === 0) {
        throw new ApiError(409, 'CONFLICT', 'The invoice was changed by another payment; reload it and try again');
      }

      const paymentRef = await nextDocumentNumber(trx, 'supplier_payment', req.organizationId, { branchId: req.branchId || invoice.branch_id });

      const payment = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: req.branchId || invoice.branch_id,
        supplier_id: invoice.supplier_id,
        invoice_id: invoice.id,
        payment_reference: paymentRef,
        amount: toDb(paymentAmount),
        payment_method,
        payment_date: payment_date || new Date().toISOString().split('T')[0],
        reference_number: reference_number || null,
        notes: notes || null,
        created_by: req.user.id,
        created_at: now()
      };

      await trx('supplier_payments').insert(payment);

      await trx('supplier_accounts')
        .where('supplier_id', invoice.supplier_id)
        .where('organization_id', req.organizationId)
        .update({
          total_paid: trx.raw(moneySql('COALESCE(total_paid, 0) + ?'), [toDb(paymentAmount)]),
          balance_due: trx.raw(moneySql('COALESCE(balance_due, 0) - ?'), [toDb(paymentAmount)]),
          last_payment_date: payment.payment_date,
          updated_at: now()
        });

      const supplier = await trx('suppliers').where('id', invoice.supplier_id).first();

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: payment.branch_id,
        entityType: 'supplier_payment',
        entityId: payment.id,
        action: 'create',
        description: `Recorded payment ${payment.payment_reference} of ${formatPlain(paymentAmount)} to ${supplier?.name || 'supplier'}`,
        // Audit entries keep cedis
        newValues: { payment_reference: payment.payment_reference, amount: toApi(paymentAmount), payment_method, invoice_number: invoice.invoice_number },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return payment;
    });

    res.status(201).json(successResponse(rowToApi(payment, MONEY_COLUMNS.supplier_payments)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
