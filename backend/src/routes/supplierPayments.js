import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber, createAuditLog } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/supplier-payments
router.get('/', requirePermission('supplier_payments.view'), async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { supplier_id, invoice_id, payment_method } = req.query;

    let query = db('supplier_payments as sp')
      .join('suppliers as s', 'sp.supplier_id', 's.id')
      .join('supplier_invoices as si', 'sp.invoice_id', 'si.id')
      .where('sp.organization_id', req.organizationId)
      .select('sp.*', 's.name as supplier_name', 'si.invoice_number');

    if (supplier_id) query = query.where('sp.supplier_id', supplier_id);
    if (invoice_id) query = query.where('sp.invoice_id', invoice_id);
    if (payment_method) query = query.where('sp.payment_method', payment_method);

    const total = await query.clone().count('* as count').first();
    const payments = await query.orderBy('sp.payment_date', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(payments, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/supplier-payments/next-reference - Get next payment reference
router.get('/next-reference', requirePermission('supplier_payments.create'), async (req, res, next) => {
  try {
    const paymentReference = await generateReferenceNumber(db, 'supplier_payments', 'payment_reference', 'PAY', req.organizationId);
    res.json(successResponse({ payment_reference: paymentReference }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/supplier-payments
router.post('/', requirePermission('supplier_payments.create'), async (req, res, next) => {
  try {
    const { supplier_id, invoice_id, amount, payment_method, payment_date, reference_number, notes } = req.body;

    if (!supplier_id || !invoice_id || !amount || !payment_method) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier, invoice, amount, and payment method are required'));
    }

    // Get invoice
    const invoice = await db('supplier_invoices')
      .where('id', invoice_id)
      .where('organization_id', req.organizationId)
      .first();

    if (!invoice) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Invoice not found'));
    }

    if (!['posted', 'partial'].includes(invoice.status)) {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only pay posted invoices'));
    }

    if (amount > invoice.balance_due) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Payment amount exceeds balance due'));
    }

    const paymentRef = await generateReferenceNumber(db, 'supplier_payments', 'payment_reference', 'PAY', req.organizationId);

    const payment = {
      id: generateId(),
      organization_id: req.organizationId,
      branch_id: req.branchId,
      supplier_id,
      invoice_id,
      payment_reference: paymentRef,
      amount,
      payment_method,
      payment_date: payment_date || new Date().toISOString().split('T')[0],
      reference_number: reference_number || null,
      notes: notes || null,
      created_by: req.user.id,
      created_at: now()
    };

    await db('supplier_payments').insert(payment);

    // Update invoice
    const newAmountPaid = parseFloat(invoice.amount_paid) + parseFloat(amount);
    const newBalance = parseFloat(invoice.total_amount) - newAmountPaid;
    const newStatus = newBalance <= 0 ? 'paid' : 'partial';

    await db('supplier_invoices').where('id', invoice_id).update({
      amount_paid: newAmountPaid,
      balance_due: newBalance,
      status: newStatus,
      updated_at: now()
    });

    // Update supplier account
    const account = await db('supplier_accounts')
      .where('supplier_id', supplier_id)
      .where('organization_id', req.organizationId)
      .first();

    if (account) {
      await db('supplier_accounts')
        .where('id', account.id)
        .update({
          total_paid: parseFloat(account.total_paid) + parseFloat(amount),
          balance_due: parseFloat(account.balance_due) - parseFloat(amount),
          last_payment_date: payment.payment_date,
          updated_at: now()
        });
    }

    // Get supplier name for audit log
    const supplier = await db('suppliers').where('id', supplier_id).first();

    // Audit log for supplier payment
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: req.branchId,
      entityType: 'supplier_payment',
      entityId: payment.id,
      action: 'create',
      description: `Recorded payment ${payment.payment_reference} of ${amount.toFixed(2)} to ${supplier?.name || 'supplier'}`,
      newValues: { payment_reference: payment.payment_reference, amount, payment_method, invoice_number: invoice.invoice_number },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json(successResponse(payment));
  } catch (error) {
    next(error);
  }
});

export default router;
