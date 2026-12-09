/**
 * Returns to suppliers (1.5.0, migration 040; plan feature supplierInvoicing).
 *
 * A return takes batches' units out of stock (stock movements out / return,
 * referencing SR-YYYY-NNNN) at an agreed unit cost (the batch's cost unless
 * given), and the total is credit the supplier owes the pharmacy. Owner's
 * decision: the credit stays with the supplier until someone applies it to
 * one of their open invoices, when recording the return (apply_to_invoice_id)
 * or later (POST /:id/apply). Applying it works like a payment
 * (services/payables.js).
 *
 * Only batches of that supplier (or with no supplier recorded) can go back
 * to them. Returns can't be undone: the stock has left.
 *
 * Packs (migration 046): a line can count one of the product's packs
 * (pack_id), like the purchasing lines: its quantity is whole packs and its
 * unit cost is per pack (default the batch's cost x the pack's size); the
 * return takes quantity x size of the smallest unit out of stock.
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { generateId, now, today, successResponse, paginatedResponse, createAuditLog, nextDocumentNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, queryText, whereSearch } from '../utils/listQuery.js';
import { reportScope, whereInScope, whereVisibleBranch } from '../services/reportAccess.js';
import { writeBranch, assertBranchWritable } from '../services/branchWrites.js';
import { parseMoney, multiply, sum, formatPlain } from '../constants/money.js';
import { fromDb, fromDbOr0, toDb, rowToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { roundQuantity } from '../services/stockMovements.js';
import { applySupplierCredit } from '../services/payables.js';
import { linePack, packColumns, assertWholePacks } from '../services/productPacks.js';

const router = express.Router();
router.use(authenticate);
router.use(tenantIsolation);
router.use(requireFeature('supplierInvoicing'));

const VIEW = ['supplier_returns.view', 'supplier_returns.manage', 'supplier_invoices.view'];
const MAX_TEXT = 500;
const MAX_LINES = 200;

const returnToApi = (row) => {
  const api = rowToApi(row, MONEY_COLUMNS.supplier_returns);
  api.credit_remaining = Math.round((Number(api.total_credit) - Number(api.credit_applied)) * 100) / 100;
  return api;
};
const itemToApi = (row) => rowToApi(row, MONEY_COLUMNS.supplier_return_items);

function text(value, label, { required = false, max = MAX_TEXT } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ApiError(400, 'VALIDATION_ERROR', `${label} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be text`);
  const trimmed = value.trim();
  if (!trimmed && required) throw new ApiError(400, 'VALIDATION_ERROR', `${label} is required`);
  return trimmed.slice(0, max) || null;
}

function quantityOf(value) {
  const number = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(number) || number <= 0 || roundQuantity(number) !== number) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Each quantity must be above 0, with at most 2 decimals');
  }
  return number;
}

// A return of the organization: its credit is the organization's, so any
// branch's can be applied; `visible`: only one the user may look at (its
// branch, or every branch for users who see them all)
async function findReturn(conn, req, id, { visible = false } = {}) {
  const query = conn('supplier_returns').where({ id: String(id), organization_id: req.organizationId });
  if (visible) whereVisibleBranch(query, req, 'branch_id');
  const row = await query.first();
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Supplier return not found');
  return row;
}

// The invoice credit is applied to: paying it is a change in its branch
async function findOpenInvoice(conn, req, id) {
  const invoice = await conn('supplier_invoices').where({ id: String(id), organization_id: req.organizationId }).first();
  if (!invoice) throw new ApiError(404, 'NOT_FOUND', 'Invoice not found');
  await assertBranchWritable(conn, req, invoice.branch_id, 'This invoice belongs to another branch: apply credit to it there.');
  return invoice;
}

// GET /api/v1/supplier-returns - the branch's returns (?branch_id= for
// admins), newest first. ?supplier_id=, ?with_credit=1 (credit left), ?search=
router.get('/', requirePermission(...VIEW), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query);
    const scope = await reportScope(db, req, 'supplier returns');
    const supplierId = queryText(req.query.supplier_id);
    const withCredit = ['1', 'true'].includes(queryText(req.query.with_credit));
    const filtered = () => {
      const query = db('supplier_returns as r').join('suppliers as s', 'r.supplier_id', 's.id').where('r.organization_id', scope.organizationId);
      // Credit to apply: the whole organization's, else the branch's returns
      if (!withCredit) whereInScope(query, scope, 'r.branch_id');
      if (supplierId) query.where('r.supplier_id', supplierId);
      if (withCredit) query.whereRaw('r.total_credit > r.credit_applied');
      whereSearch(query, ['r.return_number', 'r.supplier_credit_note_number', 's.name'], list.search);
      return query;
    };
    const { count } = await filtered().count('* as count').first();
    const rows = await filtered()
      .leftJoin('users as u', 'r.created_by', 'u.id')
      .select('r.*', 's.name as supplier_name', 'u.full_name as created_by_name')
      .orderBy([{ column: 'r.created_at', order: 'desc' }, { column: 'r.id', order: 'desc' }])
      .limit(list.limit)
      .offset(list.offset);
    res.json(paginatedResponse(rows.map(returnToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/supplier-returns/:id - with its lines and the invoices its credit paid
router.get('/:id', requirePermission(...VIEW), async (req, res, next) => {
  try {
    const row = await findReturn(db, req, req.params.id, { visible: true });
    const [supplier, items, applied] = await Promise.all([
      db('suppliers').where('id', row.supplier_id).first('name'),
      db('supplier_return_items as i').leftJoin('products as p', 'i.product_id', 'p.id').where('i.return_id', row.id).select('i.*', 'p.name as product_name'),
      db('supplier_payments as sp')
        .join('supplier_invoices as si', 'sp.invoice_id', 'si.id')
        .where('sp.credit_return_id', row.id)
        .select('sp.id', 'sp.payment_reference', 'sp.amount', 'sp.payment_date', 'si.invoice_number', 'si.supplier_invoice_number'),
    ]);
    res.json(successResponse({
      ...returnToApi(row),
      supplier_name: supplier?.name || null,
      items: items.map(itemToApi),
      applications: applied.map((payment) => rowToApi(payment, MONEY_COLUMNS.supplier_payments)),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/supplier-returns - { supplier_id, branch_id (admins),
// return_date, reason, supplier_credit_note_number, notes,
// items: [{ inventory_id, quantity, unit_cost (cedis, default the batch's cost),
// pack_id (quantity and unit_cost per pack) }],
// apply_to_invoice_id }
router.post('/', requirePermission('supplier_returns.manage'), async (req, res, next) => {
  try {
    const body = req.body || {};
    const supplierId = queryText(body.supplier_id);
    if (!supplierId) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose the supplier');
    const reason = text(body.reason, 'The reason', { required: true });
    const notes = text(body.notes, 'Notes');
    const creditNoteNumber = text(body.supplier_credit_note_number, 'The supplier\'s credit note number', { max: 100 });
    const returnDate = queryText(body.return_date) || today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(returnDate)) throw new ApiError(400, 'VALIDATION_ERROR', 'The return date must be a date (YYYY-MM-DD)');
    if (!Array.isArray(body.items) || body.items.length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'Add at least one batch to return');
    if (body.items.length > MAX_LINES) throw new ApiError(400, 'VALIDATION_ERROR', `At most ${MAX_LINES} batches in one return`);
    const lines = body.items.map((item) => {
      const unit = item?.unit_cost === undefined || item?.unit_cost === null || item?.unit_cost === '' ? null : parseMoney(item.unit_cost, { label: 'The unit cost' });
      if (unit?.error) throw new ApiError(400, 'VALIDATION_ERROR', unit.error);
      return {
        inventoryId: queryText(item?.inventory_id),
        quantity: quantityOf(item?.quantity),
        unitCost: unit ? unit.value : null,
        packId: queryText(item?.pack_id) || null,
      };
    });
    if (lines.some((line) => !line.inventoryId)) throw new ApiError(400, 'VALIDATION_ERROR', 'Each line needs a batch');
    if (new Set(lines.map((line) => line.inventoryId)).size !== lines.length) throw new ApiError(400, 'VALIDATION_ERROR', 'A batch is listed twice');

    const supplier = await db('suppliers').where({ id: supplierId, organization_id: req.organizationId }).first('id', 'name');
    if (!supplier) throw new ApiError(400, 'VALIDATION_ERROR', 'That supplier is not one of your pharmacy\'s suppliers');
    const branchId = await writeBranch(db, req, body.branch_id);
    const applyTo = queryText(body.apply_to_invoice_id) || null;
    if (applyTo && !hasPermission(req, 'supplier_returns.manage')) {
      throw new ApiError(403, 'FORBIDDEN', 'You don\'t have permission to apply supplier credit');
    }

    const id = await db.transaction(async (trx) => {
      const returnId = generateId();
      const number = await nextDocumentNumber(trx, 'supplier_return', req.organizationId, { branchId });
      const items = [];
      for (const line of lines) {
        const batch = await trx('inventory as i')
          .join('products as p', 'i.product_id', 'p.id')
          .where('i.id', line.inventoryId)
          .where('p.organization_id', req.organizationId)
          .first('i.*', 'p.name as product_name');
        if (!batch || batch.branch_id !== branchId) throw new ApiError(400, 'VALIDATION_ERROR', 'A batch is not in this branch');
        if (batch.supplier_id && batch.supplier_id !== supplier.id) {
          throw new ApiError(400, 'OTHER_SUPPLIER', `${batch.product_name} batch ${batch.batch_number} came from another supplier`);
        }
        const pack = await linePack(trx, batch.product_id, line.packId);
        assertWholePacks(line.quantity, pack, `The quantity of ${batch.product_name}`);
        // What leaves stock, in the smallest unit; the cost of one of the line's units
        const units = pack ? roundQuantity(line.quantity * pack.size) : line.quantity;
        const unitCost = line.unitCost ?? multiply(fromDbOr0(batch.cost_price), pack ? pack.size : 1);
        // Guarded update: never more than is in stock
        const changed = await trx('inventory')
          .where('id', batch.id)
          .where('quantity_in_stock', '>=', units)
          .update({ quantity_in_stock: trx.raw('quantity_in_stock - ?', [units]), updated_at: now() });
        if (changed === 0) {
          throw new ApiError(400, 'NOT_ENOUGH_STOCK', `Only ${Number(batch.quantity_in_stock)} of ${batch.product_name} batch ${batch.batch_number} are in stock`);
        }
        const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', batch.id).first('quantity_in_stock');
        await trx('stock_movements').insert({
          id: generateId(),
          branch_id: branchId,
          product_id: batch.product_id,
          batch_number: batch.batch_number,
          movement_type: 'out',
          quantity: units,
          previous_quantity: roundQuantity(Number(newQuantity) + units),
          new_quantity: newQuantity,
          reference_type: 'return',
          reference_id: returnId,
          reference_number: number,
          reason: `Returned to ${supplier.name}: ${reason}`,
          created_by: req.user.id,
          created_at: now(),
        });
        items.push({
          id: generateId(),
          return_id: returnId,
          inventory_id: batch.id,
          product_id: batch.product_id,
          batch_number: batch.batch_number,
          quantity: line.quantity,
          unit_cost: toDb(unitCost),
          line_total: toDb(multiply(unitCost, line.quantity)),
          ...packColumns(pack),
          productName: batch.product_name,
        });
      }
      const totalCredit = sum(items.map((item) => fromDb(item.line_total)));
      const record = {
        id: returnId,
        organization_id: req.organizationId,
        branch_id: branchId,
        supplier_id: supplier.id,
        return_number: number,
        return_date: returnDate,
        supplier_credit_note_number: creditNoteNumber,
        reason,
        notes,
        total_credit: toDb(totalCredit),
        credit_applied: toDb(0),
        created_by: req.user.id,
        created_at: now(),
        updated_at: now(),
      };
      await trx('supplier_returns').insert(record);
      await trx('supplier_return_items').insert(items.map(({ productName: _name, ...item }) => item));
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId,
        entityType: 'supplier_return',
        entityId: returnId,
        action: 'create',
        description: `Returned ${items.length} ${items.length === 1 ? 'batch' : 'batches'} to ${supplier.name} (${number}): ${formatPlain(totalCredit)} credit`,
        newValues: { return_number: number, supplier: supplier.name, total_credit: totalCredit / 100, reason, lines: items.map((item) => ({ product: item.productName, batch: item.batch_number, quantity: item.quantity, ...(item.pack_id ? { pack: `${item.pack_name} (${item.pack_size})` } : {}) })) },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      if (applyTo && totalCredit > 0) {
        const invoice = await findOpenInvoice(trx, req, applyTo);
        const amount = Math.min(totalCredit, fromDbOr0(invoice.balance_due));
        if (amount > 0) await applySupplierCredit(trx, req, { creditReturn: record, invoice, amount });
      }
      return returnId;
    });

    res.status(201).json(successResponse(returnToApi(await db('supplier_returns').where('id', id).first())));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/supplier-returns/:id/apply - { invoice_id, amount (cedis,
// default as much as both allow) }: pay one of the supplier's open invoices
// with this return's credit
router.post('/:id/apply', requirePermission('supplier_returns.manage', 'supplier_payments.create'), async (req, res, next) => {
  try {
    const invoiceId = queryText(req.body?.invoice_id);
    if (!invoiceId) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose the invoice to pay');
    let asked = null;
    if (req.body?.amount !== undefined && req.body?.amount !== null && req.body?.amount !== '') {
      const { value, error } = parseMoney(req.body.amount, { label: 'The amount', allowZero: false });
      if (error) throw new ApiError(400, 'VALIDATION_ERROR', error);
      asked = value;
    }
    const payment = await db.transaction(async (trx) => {
      const creditReturn = await findReturn(trx, req, req.params.id);
      const invoice = await findOpenInvoice(trx, req, invoiceId);
      const remaining = fromDbOr0(creditReturn.total_credit) - fromDbOr0(creditReturn.credit_applied);
      const amount = asked ?? Math.min(remaining, fromDbOr0(invoice.balance_due));
      return applySupplierCredit(trx, req, { creditReturn, invoice, amount });
    });
    res.status(201).json(successResponse(rowToApi(payment, MONEY_COLUMNS.supplier_payments)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
