import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { generateId, now, today, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { toPesewas, sum, formatPlain } from '../constants/money.js';
import { fromDb, fromDbOr0, fromDbSum, toDb, toApi, rowToApi, rowsToApi, moneySql, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { parseListQuery, applySort, parseStatusList, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { reportScope, whereInScope, whereVisibleBranch } from '../services/reportAccess.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { assertOwnRecords, assertLinesOf } from '../services/ownRecords.js';
import { AGING_BUCKETS, buildAging, agingRowToApi, supplierCredits } from '../services/payables.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);
// Plan features on the server (middleware/features.js)
router.use(requireFeature('supplierInvoicing'));

// An invoice, its lines and payments as the API sends them (cedis)
const invoiceToApi = (row) => rowToApi(row, MONEY_COLUMNS.supplier_invoices);

// Overdue: posted or part-paid, something still to pay, and due before
// today (this PC's local day). One rule for the list and the statistics.
const OVERDUE = (alias) =>
  `${alias}.status IN ('posted', 'partial') AND COALESCE(${alias}.balance_due, 0) > 0
    AND ${alias}.due_date IS NOT NULL AND ${alias}.due_date != '' AND substr(${alias}.due_date, 1, 10) < ?`;

const INVOICE_STATUSES = ['draft', 'posted', 'partial', 'paid', 'cancelled', 'voided'];
const INVOICE_SORTS = {
  created_at: { columns: ['si.created_at', 'si.id'], order: 'desc' },
  invoice_date: { columns: ['si.invoice_date', 'si.id'], order: 'desc' },
  due_date: { columns: ["COALESCE(NULLIF(si.due_date, ''), '9999-12-31')", 'si.id'], order: 'asc' },
  balance_due: { columns: ['si.balance_due', 'si.id'], order: 'desc' },
};

// GET /api/v1/supplier-invoices - invoices of the user's branch (another
// branch of the organization for admins, as in reports), newest first, each
// with is_overdue. ?search= (our and the supplier's invoice number, supplier
// name), ?status=, ?supplier_id=, ?overdue_only=1, ?period= or
// ?date_from=&date_to= (invoice date)
router.get('/', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: INVOICE_SORTS, defaultSort: 'created_at' });
    const scope = await reportScope(db, req, 'supplier invoices');
    const onDate = today();

    const query = db('supplier_invoices as si')
      .join('suppliers as s', 'si.supplier_id', 's.id')
      .where('si.organization_id', req.organizationId);
    whereInScope(query, scope, 'si.branch_id');
    const statuses = parseStatusList(req.query.status, INVOICE_STATUSES);
    if (statuses) query.whereIn('si.status', statuses);
    const supplierId = queryText(req.query.supplier_id);
    if (supplierId) query.where('si.supplier_id', supplierId);
    if (['1', 'true'].includes(queryText(req.query.overdue_only))) query.whereRaw(OVERDUE('si'), [onDate]);
    whereInWindow(query, 'si.invoice_date', parseDateWindow(req.query), { dateOnly: true });
    whereSearch(query, ['si.invoice_number', 'si.supplier_invoice_number', 's.name'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const invoices = await applySort(query, INVOICE_SORTS, list)
      .select('si.*', 's.name as supplier_name', db.raw(`CASE WHEN ${OVERDUE('si')} THEN 1 ELSE 0 END AS is_overdue`, [onDate]))
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(invoices.map(invoiceToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/supplier-invoices/statistics - Get invoicing statistics
router.get('/statistics', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const { period = 'month' } = req.query;
    // The lists' branch: the user's own, another for users who see every branch
    const scope = await reportScope(db, req, 'supplier invoices');

    // Calculate date range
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

    const query = db('supplier_invoices')
      .where('organization_id', scope.organizationId)
      .where('created_at', '>=', startDate.toISOString());
    whereInScope(query, scope, 'branch_id');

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

    // Get overdue invoices (the list's rule), in the same branch
    const overdueStats = await whereInScope(db('supplier_invoices as si'), scope, 'si.branch_id')
      .where('si.organization_id', scope.organizationId)
      .whereRaw(OVERDUE('si'), [today()])
      .select(
        db.raw('COUNT(*) as overdue_count'),
        db.raw('COALESCE(SUM(balance_due), 0) as overdue_amount')
      )
      .first();

    res.json(successResponse({
      totalInvoices: parseInt(stats.total_invoices) || 0,
      totalInvoiced: toApi(fromDbSum(stats.total_invoiced)),
      totalPaid: toApi(fromDbSum(stats.total_paid)),
      totalOutstanding: toApi(fromDbSum(stats.total_outstanding)),
      draftInvoices: parseInt(stats.draft_count) || 0,
      postedInvoices: parseInt(stats.posted_count) || 0,
      partialInvoices: parseInt(stats.partial_count) || 0,
      paidInvoices: parseInt(stats.paid_count) || 0,
      cancelledInvoices: parseInt(stats.cancelled_count) || 0,
      overdueCount: parseInt(overdueStats?.overdue_count) || 0,
      overdueAmount: toApi(fromDbSum(overdueStats?.overdue_amount)),
      period
    }));
  } catch (error) {
    next(error);
  }
});


// GET /api/v1/supplier-invoices/aging - what is owed to each supplier, by how
// long past due (services/payables.js), on ?as_of= (default today), for the
// user's branch (another branch of the organization for admins, ?branch_id=),
// with each supplier's unused credit from returns
router.get('/aging', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req, 'supplier invoices');
    const asOf = queryText(req.query.as_of) || today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'as_of must be a date (YYYY-MM-DD)');
    }
    const query = db('supplier_invoices as si')
      .join('suppliers as s', 'si.supplier_id', 's.id')
      .where('si.organization_id', scope.organizationId)
      .whereIn('si.status', ['posted', 'partial'])
      .where('si.balance_due', '>', 0)
      .select('si.supplier_id', 's.name as supplier_name', 'si.balance_due', 'si.invoice_date', 'si.due_date');
    whereInScope(query, scope, 'si.branch_id');
    const rows = (await query).map((row) => ({ ...row, balance_due: fromDbOr0(row.balance_due) }));
    const credits = await supplierCredits(db, scope.organizationId, [...new Set(rows.map((row) => row.supplier_id))]);
    const aging = buildAging(rows, credits, asOf);
    res.json(successResponse({
      as_of: aging.as_of,
      buckets: AGING_BUCKETS,
      suppliers: aging.suppliers.map(agingRowToApi),
      totals: agingRowToApi(aging.totals),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/supplier-invoices/:id
router.get('/:id', requirePermission('supplier_invoices.view'), async (req, res, next) => {
  try {
    const invoice = await whereVisibleBranch(db('supplier_invoices as si'), req, 'si.branch_id')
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

    res.json(successResponse({
      ...invoiceToApi(invoice),
      items: rowsToApi(items, MONEY_COLUMNS.supplier_invoice_items),
      payments: rowsToApi(payments, MONEY_COLUMNS.supplier_payments),
    }));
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
      // In pesewas: the line total is the quantity times the cost as entered
      return { ...item, quantity, unit_cost: toPesewas(unitCost), line_total: toPesewas(quantity * unitCost) };
    });

    // The pharmacy's own products and goods receipt, and lines of that
    // receipt only (services/ownRecords.js)
    await assertOwnRecords(db, 'product', invoiceItems.map((item) => item.product_id), req.organizationId);
    await assertOwnRecords(db, 'goodsReceipt', grn_id, req.organizationId);
    await assertLinesOf(db, {
      table: 'goods_receipt_items',
      documentColumn: 'grn_id',
      documentId: grn_id,
      ids: invoiceItems.map((item) => item.grn_item_id),
      label: 'Goods receipt line',
    });

    const taxCedis = parseNumber(req.body.tax_amount || 0);
    const discountCedis = parseNumber(req.body.discount_amount || 0);
    if (taxCedis === null || taxCedis < 0 || discountCedis === null || discountCedis < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Tax and discount must be zero or more'));
    }
    const taxAmount = toPesewas(taxCedis);
    const discountAmount = toPesewas(discountCedis);

    const subtotal = sum(invoiceItems.map(item => item.line_total));
    const totalAmount = subtotal + taxAmount - discountAmount;
    if (totalAmount < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'The discount is more than the invoice total'));
    }

    // The user's own branch; another one only for an admin (services/branchWrites.js)
    const targetBranch = await writeBranch(db, req, branch_id);
    // A receipt is invoiced in its own branch
    if (grn_id) {
      const receipt = await db('goods_receipts').where({ id: String(grn_id), organization_id: req.organizationId }).first('branch_id');
      if (receipt && receipt.branch_id !== targetBranch) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'This goods receipt is for another branch: invoice it there.');
      }
    }

    const invoice = await db.transaction(async trx => {
      const supplier = await trx('suppliers')
        .where('id', supplier_id)
        .where('organization_id', req.organizationId)
        .first();
      if (!supplier) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Supplier not found');
      }

      const invoiceNumber = await nextDocumentNumber(trx, 'supplier_invoice', req.organizationId, { branchId: targetBranch });

      const invoice = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: targetBranch,
        invoice_number: invoiceNumber,
        supplier_invoice_number: supplier_invoice_number || null,
        supplier_id,
        grn_id: grn_id || null,
        status: 'draft',
        invoice_date: invoice_date || new Date().toISOString().split('T')[0],
        due_date: due_date || null,
        subtotal: toDb(subtotal),
        tax_amount: toDb(taxAmount),
        discount_amount: toDb(discountAmount),
        total_amount: toDb(totalAmount),
        amount_paid: toDb(0),
        balance_due: toDb(totalAmount),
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
          unit_cost: toDb(item.unit_cost),
          line_total: toDb(item.line_total),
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
        description: `Created supplier invoice ${invoice.invoice_number} for ${formatPlain(totalAmount)}`,
        // Audit entries keep cedis
        newValues: { invoice_number: invoice.invoice_number, supplier_id, total_amount: toApi(totalAmount) },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return invoice;
    });

    res.status(201).json(successResponse(invoiceToApi(invoice)));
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
      await assertBranchWritable(trx, req, invoice.branch_id, 'This invoice belongs to another branch: change it there.');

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
          // Rounded to the pesewa every time: unrounded REAL sums drifted,
          // and a fully paid supplier was listed as owing 0.0000000001
          total_invoiced: trx.raw(moneySql('COALESCE(total_invoiced, 0) + ?'), [toDb(fromDb(invoice.total_amount))]),
          balance_due: trx.raw(moneySql('COALESCE(balance_due, 0) + ?'), [toDb(fromDb(invoice.total_amount))]),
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
        description: `Posted supplier invoice ${invoice.invoice_number} for ${formatPlain(fromDbOr0(invoice.total_amount))}`,
        oldValues: { status: 'draft' },
        newValues: { status: 'posted' },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return trx('supplier_invoices').where('id', id).first();
    });

    res.json(successResponse(invoiceToApi(updated)));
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
      await assertBranchWritable(trx, req, invoice.branch_id, 'This invoice belongs to another branch: change it there.');

      if (!['draft', 'posted', 'partial'].includes(invoice.status)) {
        throw new ApiError(400, 'INVALID_STATUS', `Cannot cancel ${invoice.status} invoices`);
      }
      // Cancelling would take the invoice off the account but leave its
      // payments counted as paid (the app only cancels drafts)
      if (fromDbOr0(invoice.amount_paid) > 0) {
        throw new ApiError(409, 'INVOICE_HAS_PAYMENTS',
          'This invoice has payments recorded against it, so it can\'t be cancelled. Void it instead.');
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
            total_invoiced: trx.raw(moneySql('COALESCE(total_invoiced, 0) - ?'), [toDb(fromDb(invoice.total_amount))]),
            balance_due: trx.raw(moneySql('COALESCE(balance_due, 0) - ?'), [toDb(fromDb(invoice.balance_due))]),
            updated_at: now()
          });
      }

      return trx('supplier_invoices').where('id', id).first();
    });

    res.json(successResponse(invoiceToApi(updated)));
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
      await assertBranchWritable(trx, req, invoice.branch_id, 'This invoice belongs to another branch: change it there.');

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
            total_invoiced: toDb(Math.max(0, fromDbOr0(account.total_invoiced) - fromDbOr0(invoice.total_amount))),
            total_paid: toDb(Math.max(0, fromDbOr0(account.total_paid) - fromDbOr0(invoice.amount_paid))),
            balance_due: toDb(Math.max(0, fromDbOr0(account.balance_due) - fromDbOr0(invoice.balance_due))),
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
        oldValues: { status: invoice.status, total_amount: toApi(fromDb(invoice.total_amount)) },
        newValues: { status: 'voided', void_reason: reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return trx('supplier_invoices').where('id', id).first();
    });

    res.json(successResponse(invoiceToApi(updated)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
