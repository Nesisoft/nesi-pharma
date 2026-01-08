import express from 'express';
import db from '../config/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/supplier-invoices
router.get('/', async (req, res, next) => {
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

// GET /api/v1/supplier-invoices/:id
router.get('/:id', async (req, res, next) => {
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
router.post('/', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { supplier_id, branch_id, grn_id, supplier_invoice_number, invoice_date, due_date, subtotal, tax_amount, discount_amount, notes, items } = req.body;

    if (!supplier_id || !items || items.length === 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Supplier and at least one item are required'));
    }

    const invoiceNumber = await generateReferenceNumber(db, 'supplier_invoices', 'invoice_number', 'SI', req.organizationId);

    const totalAmount = (subtotal || 0) + (tax_amount || 0) - (discount_amount || 0);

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
      subtotal: subtotal || 0,
      tax_amount: tax_amount || 0,
      discount_amount: discount_amount || 0,
      total_amount: totalAmount,
      amount_paid: 0,
      balance_due: totalAmount,
      notes: notes || null,
      created_by: req.user.id,
      created_at: now(),
      updated_at: now()
    };

    await db('supplier_invoices').insert(invoice);

    // Insert items
    for (const item of items) {
      await db('supplier_invoice_items').insert({
        id: generateId(),
        invoice_id: invoice.id,
        product_id: item.product_id,
        grn_item_id: item.grn_item_id || null,
        description: item.description || null,
        quantity: item.quantity,
        unit_cost: item.unit_cost,
        line_total: item.quantity * item.unit_cost,
        created_at: now()
      });
    }

    res.status(201).json(successResponse(invoice));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/supplier-invoices/:id/post
router.post('/:id/post', requireRole('admin', 'pharmacist'), async (req, res, next) => {
  try {
    const { id } = req.params;

    const invoice = await db('supplier_invoices')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!invoice) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Invoice not found'));
    }

    if (invoice.status !== 'draft') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Can only post draft invoices'));
    }

    // Update supplier account
    const account = await db('supplier_accounts')
      .where('supplier_id', invoice.supplier_id)
      .where('organization_id', req.organizationId)
      .first();

    if (account) {
      await db('supplier_accounts')
        .where('id', account.id)
        .update({
          total_invoiced: parseFloat(account.total_invoiced) + parseFloat(invoice.total_amount),
          balance_due: parseFloat(account.balance_due) + parseFloat(invoice.total_amount),
          last_invoice_date: invoice.invoice_date,
          updated_at: now()
        });
    }

    await db('supplier_invoices').where('id', id).update({
      status: 'posted',
      posted_at: now(),
      posted_by: req.user.id,
      updated_at: now()
    });

    const updated = await db('supplier_invoices').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/supplier-invoices/:id/cancel
router.post('/:id/cancel', requireRole('admin'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const invoice = await db('supplier_invoices')
      .where('id', id)
      .where('organization_id', req.organizationId)
      .first();

    if (!invoice) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Invoice not found'));
    }

    if (invoice.status === 'paid') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Cannot cancel paid invoices'));
    }

    // Reverse supplier account if posted
    if (invoice.status === 'posted' || invoice.status === 'partial') {
      const account = await db('supplier_accounts')
        .where('supplier_id', invoice.supplier_id)
        .where('organization_id', req.organizationId)
        .first();

      if (account) {
        await db('supplier_accounts')
          .where('id', account.id)
          .update({
            total_invoiced: parseFloat(account.total_invoiced) - parseFloat(invoice.total_amount),
            balance_due: parseFloat(account.balance_due) - parseFloat(invoice.balance_due),
            updated_at: now()
          });
      }
    }

    await db('supplier_invoices').where('id', id).update({
      status: 'cancelled',
      cancellation_reason: reason || null,
      cancelled_at: now(),
      cancelled_by: req.user.id,
      updated_at: now()
    });

    const updated = await db('supplier_invoices').where('id', id).first();
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

export default router;
