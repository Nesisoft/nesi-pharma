import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber, createAuditLog, roundMoney, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/supplier-invoices
router.get('/', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { status, supplier_id, branch_id } = req.query;

    let query = db('supplier_invoices as si')
      .join('suppliers as s', 'si.supplier_id', 's.id')
      .where('si.organization_id', req.organizationId)
      .select('si.*', 's.name as supplier_name');

    if (status) query = query.where('si.status', status);
    if (supplier_id) query = query.where('si.supplier_id', supplier_id);
    if (branch_id) query = query.where('si.branch_id', branch_id);

    const total = await query.clone().count('* as count').first();
    const invoices = await query.orderBy('si.created_at', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(invoices, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/supplier-invoices/statistics - Get invoicing statistics
router.get('/statistics', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const { period = 'month', branch_id } = req.query;

    // Calculate date range
    const endDate = new Date();
    let startDate = new Date();
    switch (period) {
      case 'today':
        startDate.setHours(0, 0, 0, 0);
        break;
      case 'week':
        startDate.setDate(startDate.getDate() - 7);
        break;
      case 'month':
      default:
        startDate.setMonth(startDate.getMonth() - 1);
        break;
      case 'year':
        startDate.setFullYear(startDate.getFullYear() - 1);
        break;
    }

    let query = db('supplier_invoices')
      .where('organization_id', req.organizationId)
      .where('created_at', '>=', startDate.toISOString());

    if (branch_id) {
      query = query.where('branch_id', branch_id);
    }

    const stats = await query.clone()
      .select(
        db.raw('COUNT(*) as total_invoices'),
        db.raw('COALESCE(SUM(total_amount), 0) as total_invoiced'),
        db.raw('COALESCE(SUM(amount_paid), 0) as total_paid'),
        db.raw('COALESCE(SUM(balance_due), 0) as total_outstanding'),
        db.raw("COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft_count"),
        db.raw("COUNT(CASE WHEN status = 'posted' THEN 1 END) as posted_count"),
        db.raw("COUNT(CASE WHEN status = 'partial' THEN 1 END) as partial_count"),
        db.raw("COUNT(CASE WHEN status = 'paid' THEN 1 END) as paid_count"),
        db.raw("COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_count")
      )
      .first();

    // Get overdue invoices
    const today = new Date().toISOString().split('T')[0];
    const overdueStats = await db('supplier_invoices')
      .where('organization_id', req.organizationId)
      .where('due_date', '<', today)
      .whereIn('status', ['posted', 'partial'])
      .select(
        db.raw('COUNT(*) as overdue_count'),
        db.raw('COALESCE(SUM(balance_due), 0) as overdue_amount')
      )
      .first();

    res.json(successResponse({
      totalInvoices: parseInt(stats.total_invoices) || 0,
      totalInvoiced: parseFloat(stats.total_invoiced) || 0,
      totalPaid: parseFloat(stats.total_paid) || 0,
      totalOutstanding: parseFloat(stats.total_outstanding) || 0,
      draftInvoices: parseInt(stats.draft_count) || 0,
      postedInvoices: parseInt(stats.posted_count) || 0,
      partialInvoices: parseInt(stats.partial_count) || 0,
      paidInvoices: parseInt(stats.paid_count) || 0,
      cancelledInvoices: parseInt(stats.cancelled_count) || 0,
      overdueCount: parseInt(overdueStats?.overdue_count) || 0,
      overdueAmount: parseFloat(overdueStats?.overdue_amount) || 0,
      period
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/supplier-invoices/next-number - Get next invoice number
router.get('/next-number', requirePermission('supplier_invoices.manage'), async (req, res, next) => {
  try {
    const invoiceNumber = await generateReferenceNumber(db, 'supplier_invoices', 'invoice_number', 'SI', req.organizationId);
    res.json(successResponse({ invoice_number: invoiceNumber }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/supplier-invoices/:id
router.get('/:id', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const invoice = await db('supplier_invoices as si')
      .join('suppliers as s', 'si.supplier_id', 's.id')
      .where('si.id', req.params.id)
      .where('si.organization_id', req.organizationId)
      .select('si.*', 's.name as supplier_name')
      .first();

    if (!invoice) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Invoice not found'));
    }

    // Get items
    const items = await db('supplier_invoice_items as sii')
      .join('products as p', 'sii.product_id', 'p.id')
      .where('sii.invoice_id', invoice.id)
      .select('sii.*', 'p.name as product_name');

    // Get payments
    const payments = await db('supplier_payments')
      .where('invoice_id', invoice.id)
      .orderBy('payment_date', 'desc');

    res.json(successResponse({ ...invoice, items, payments }));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/supplier-invoices
// Subtotal and total are worked out here from the items; tax and discount are
// taken from the supplier's invoice as entered.
router.post('/', requirePermission('supplier_invoices.manage'), async (req, res, next) => {
  try {
    const { supplier_id, branch_id, grn_id, supplier_invoice_number, invoice_date, due_date, notes, items } = req.body;

    if (!supplier_id || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier and at least one item are required'));
    }

    const invoiceItems = items.map(item => {
      const quantity = parseNumber(item?.quantity);
      const unitCost = parseNumber(item?.unit_cost);
      if (!item?.product_id || quantity === null || quantity <= 0 || unitCost === null || unitCost < 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Each item needs a product, a quantity above zero and a unit cost of zero or more');
      }
      return { ...item, quantity, unit_cost: roundMoney(unitCost), line_total: roundMoney(quantity * unitCost) };
    });

    const taxAmount = parseNumber(req.body.tax_amount || 0);
    const discountAmount = parseNumber(req.body.discount_amount || 0);
    if (taxAmount === null || taxAmount < 0 || discountAmount === null || discountAmount < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Tax and discount must be zero or more'));
    }

    const subtotal = roundMoney(invoiceItems.reduce((sum, item) => sum + item.line_total, 0));
    const totalAmount = roundMoney(subtotal + taxAmount - discountAmount);
    if (totalAmount < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'The discount is more than the invoice total'));
    }

    const invoice = await db.transaction(async trx => {
      const supplier = await trx('suppliers')
        .where('id', supplier_id)
        .where('organization_id', req.organizationId)
        .first();
      if (!supplier) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Supplier not found');
      }

      const invoiceNumber = await generateReferenceNumber(trx, 'supplier_invoices', 'invoice_number', 'SI', req.organizationId);

      const invoice = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: branch_id || req.branchId,
        invoice_number: invoiceNumber,
        supplier_invoice_number: supplier_invoice_number || null,
        supplier_id,
        grn_id: grn_id || null,
        status: 'draft',
        invoice_date: invoice_date || new Date().toISOString().split('T')[0],
        due_date: due_date || null,
        subtotal,
        tax_amount: roundMoney(taxAmount),
        discount_amount: roundMoney(discountAmount),
        total_amount: totalAmount,
        amount_paid: 0,
        balance_due: totalAmount,
        notes: notes || null,
        created_by: req.user.id,
        created_at: now(),
        updated_at: now()
      };

      await trx('supplier_invoices').insert(invoice);

      for (const item of invoiceItems) {
        await trx('supplier_invoice_items').insert({
          id: generateId(),
          invoice_id: invoice.id,
          product_id: item.product_id,
          grn_item_id: item.grn_item_id || null,
          description: item.description || null,
          quantity: item.quantity,
          unit_cost: item.unit_cost,
          line_total: item.line_total,
          created_at: now()
        });
      }

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: invoice.branch_id,
        entityType: 'supplier_invoice',
        entityId: invoice.id,
        action: 'create',
        description: `Created supplier invoice ${invoice.invoice_number} for ${totalAmount.toFixed(2)}`,
        newValues: { invoice_number: invoice.invoice_number, supplier_id, total_amount: totalAmount },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return invoice;
    });

    res.status(201).json(successResponse(invoice));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/supplier-invoices/:id/post
router.post('/:id/post', requirePermission('supplier_invoices.manage'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const updated = await db.transaction(async trx => {
      const invoice = await trx('supplier_invoices')
        .where('id', id)
        .where('organization_id', req.organizationId)
        .first();

      if (!invoice) {
        throw new ApiError(404, 'NOT_FOUND', 'Invoice not found');
      }

      // Flip draft -> posted first so the account is only charged once
      const flipped = await trx('supplier_invoices').where('id', id).where('status', 'draft').update({
        status: 'posted',
        posted_at: now(),
        posted_by: req.user.id,
        updated_at: now()
      });

      if (flipped === 0) {
        throw new ApiError(400, 'INVALID_STATUS', 'Can only post draft invoices');
      }

      await trx('supplier_accounts')
        .where('supplier_id', invoice.supplier_id)
        .where('organization_id', req.organizationId)
        .update({
          total_invoiced: trx.raw('COALESCE(total_invoiced, 0) + ?', [invoice.total_amount]),
          balance_due: trx.raw('COALESCE(balance_due, 0) + ?', [invoice.total_amount]),
          last_invoice_date: invoice.invoice_date,
          updated_at: now()
        });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: invoice.branch_id,
        entityType: 'supplier_invoice',
        entityId: id,
        action: 'post',
        description: `Posted supplier invoice ${invoice.invoice_number} for ${invoice.total_amount}`,
        oldValues: { status: 'draft' },
        newValues: { status: 'posted' },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return trx('supplier_invoices').where('id', id).first();
    });

    res.json(successResponse(updated));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/supplier-invoices/:id/cancel
router.post('/:id/cancel', requirePermission('supplier_invoices.void'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const updated = await db.transaction(async trx => {
      const invoice = await trx('supplier_invoices')
        .where('id', id)
        .where('organization_id', req.organizationId)
        .first();

      if (!invoice) {
        throw new ApiError(404, 'NOT_FOUND', 'Invoice not found');
      }

      if (!['draft', 'posted', 'partial'].includes(invoice.status)) {
        throw new ApiError(400, 'INVALID_STATUS', `Cannot cancel ${invoice.status} invoices`);
      }

      // Guarded on the status and balance read above, so a payment recorded
      // at the same moment is never lost from the account
      const cancelled = await trx('supplier_invoices')
        .where('id', id)
        .where('status', invoice.status)
        .where('balance_due', invoice.balance_due)
        .update({
          status: 'cancelled',
          cancellation_reason: reason || null,
          cancelled_at: now(),
          cancelled_by: req.user.id,
          updated_at: now()
        });

      if (cancelled === 0) {
        throw new ApiError(409, 'CONFLICT', 'The invoice was changed at the same time; reload it and try again');
      }

      // Reverse supplier account if posted
      if (invoice.status === 'posted' || invoice.status === 'partial') {
        await trx('supplier_accounts')
          .where('supplier_id', invoice.supplier_id)
          .where('organization_id', req.organizationId)
          .update({
            total_invoiced: trx.raw('COALESCE(total_invoiced, 0) - ?', [invoice.total_amount]),
            balance_due: trx.raw('COALESCE(balance_due, 0) - ?', [invoice.balance_due]),
            updated_at: now()
          });
      }

      return trx('supplier_invoices').where('id', id).first();
    });

    res.json(successResponse(updated));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// PUT /api/v1/supplier-invoices/:id/void - Void a paid or posted invoice
router.put('/:id/void', requirePermission('supplier_invoices.void'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    if (!reason) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Reason is required for voiding an invoice'));
    }

    const updated = await db.transaction(async trx => {
      const invoice = await trx('supplier_invoices')
        .where('id', id)
        .where('organization_id', req.organizationId)
        .first();

      if (!invoice) {
        throw new ApiError(404, 'NOT_FOUND', 'Invoice not found');
      }

      if (invoice.status === 'draft') {
        throw new ApiError(400, 'INVALID_STATUS', 'Cannot void draft invoices. Use cancel instead.');
      }

      if (invoice.status === 'voided') {
        throw new ApiError(400, 'INVALID_STATUS', 'Invoice is already voided');
      }

      if (invoice.status === 'cancelled') {
        throw new ApiError(400, 'INVALID_STATUS', 'Cannot void cancelled invoices');
      }

      // Guarded on the status and balance read above, so the account is
      // reversed once and with the amounts that are actually on the invoice
      const voided = await trx('supplier_invoices')
        .where('id', id)
        .where('status', invoice.status)
        .where('balance_due', invoice.balance_due)
        .update({
          status: 'voided',
          void_reason: reason,
          voided_at: now(),
          voided_by: req.user.id,
          updated_at: now()
        });

      if (voided === 0) {
        throw new ApiError(409, 'CONFLICT', 'The invoice was changed at the same time; reload it and try again');
      }

      // Reverse supplier account - handle both invoiced amount and any payments made
      const account = await trx('supplier_accounts')
        .where('supplier_id', invoice.supplier_id)
        .where('organization_id', req.organizationId)
        .first();

      if (account) {
        await trx('supplier_accounts')
          .where('id', account.id)
          .update({
            total_invoiced: Math.max(0, roundMoney(parseFloat(account.total_invoiced) - parseFloat(invoice.total_amount))),
            total_paid: Math.max(0, roundMoney(parseFloat(account.total_paid) - parseFloat(invoice.amount_paid))),
            balance_due: Math.max(0, roundMoney(parseFloat(account.balance_due) - parseFloat(invoice.balance_due))),
            updated_at: now()
          });
      }

      // Mark all payments for this invoice as voided (for audit trail)
      await trx('supplier_payments')
        .where('invoice_id', id)
        .update({
          notes: trx.raw("COALESCE(notes, '') || ' [VOIDED: Invoice voided]'")
        });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: invoice.branch_id,
        entityType: 'supplier_invoice',
        entityId: id,
        action: 'void',
        description: `Voided supplier invoice ${invoice.invoice_number} - ${reason}`,
        oldValues: { status: invoice.status, total_amount: invoice.total_amount },
        newValues: { status: 'voided', void_reason: reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return trx('supplier_invoices').where('id', id).first();
    });

    res.json(successResponse(updated));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
