import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, paginatedResponse, nextDocumentNumber, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { lockForUpdate } from '../db/dialect.js';
import { allocate, share, sum, formatPlain, formatMoney } from '../constants/money.js';
import { fromDb, fromDbOr0, toDb, toApi, rowToApi, rowsToApi, moneySql, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { parseListQuery, applySort, parseDateWindow, whereInWindow, whereSearch, queryText } from '../utils/listQuery.js';
import { findTillSession, normalizeRefundMethod, saleCashForRefund, refundCashPaidOut } from '../services/cashSessions.js';
import { reportScope, whereInScope } from '../services/reportAccess.js';
import { assertBranchWritable, SALE_OF_ANOTHER_BRANCH } from '../services/branchWrites.js';
import { cashSessionRequired } from '../services/runtimeSettings.js';
import { controlSettings, refundNeedsApproval } from '../services/controlSettings.js';
import { useApproval } from '../services/approvals.js';
import { undoDispensing } from '../services/prescriptionDispensing.js';
import { storeCreditPaidOnSale, creditOfRefund, refundCreditCustomer, addRefundCredit } from '../services/storeCredit.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// A refund and its lines as the API sends them (cedis)
const returnToApi = (row) => rowToApi(row, MONEY_COLUMNS.returns);
const returnItemsToApi = (items) => rowsToApi(items, MONEY_COLUMNS.return_items);

const RETURN_SORTS = {
  return_date: { columns: ['r.return_date', 'r.rowid'], order: 'desc' },
  total_refund_amount: { columns: ['r.total_refund_amount', 'r.rowid'], order: 'desc' },
};

// GET /api/v1/returns - refunds of the user's branch (another branch of the
// organization for admins, as in reports), newest first. ?sale_id=,
// ?search= (return or receipt number), ?period= or ?date_from=&date_to=.
router.get('/', requirePermission('sales.process_refund', 'sales.view'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query, { sorts: RETURN_SORTS, defaultSort: 'return_date' });
    const scope = await reportScope(db, req, 'refunds');

    const query = db('returns as r').join('sales as s', 'r.sale_id', 's.id');
    whereInScope(query, scope, 'r.branch_id');
    const saleId = queryText(req.query.sale_id);
    if (saleId) query.where('r.sale_id', saleId);
    whereInWindow(query, 'r.return_date', parseDateWindow(req.query));
    whereSearch(query, ['r.return_number', 's.sale_number'], list.search);

    const { count } = await query.clone().count('* as count').first();
    const returns = await applySort(query, RETURN_SORTS, list)
      .leftJoin('users as u', 'r.processed_by', 'u.id')
      .select('r.*', 's.sale_number', 'u.full_name as processed_by_name')
      .limit(list.limit)
      .offset(list.offset);

    res.json(paginatedResponse(returns.map(returnToApi), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/returns/:id - a refund of the user's branch (any branch of the
// organization for admins); 404 otherwise
router.get('/:id', requirePermission('sales.process_refund', 'sales.view'), async (req, res, next) => {
  try {
    const query = db('returns as r')
      .join('sales as s', 'r.sale_id', 's.id')
      .join('branches as b', 'r.branch_id', 'b.id')
      .leftJoin('users as u', 'r.processed_by', 'u.id')
      .where('r.id', req.params.id)
      .where('b.organization_id', req.organizationId)
      .select('r.*', 's.sale_number', 'u.full_name as processed_by_name');
    if (req.branchId && req.user.role !== 'admin') query.where('r.branch_id', req.branchId);
    const returnRecord = await query.first();

    if (!returnRecord) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Return not found'));
    }

    // Get items
    const items = await db('return_items as ri')
      .join('products as p', 'ri.product_id', 'p.id')
      .where('ri.return_id', returnRecord.id)
      .select('ri.*', 'p.name as product_name');

    res.json(successResponse({ ...returnToApi(returnRecord), items: returnItemsToApi(items) }));
  } catch (error) {
    next(error);
  }
});

/**
 * The returned lines of a refund request: each needs a sale item and a
 * quantity above zero. Throws a 400 otherwise.
 */
function readReturnLines({ sale_id, items }) {
  if (!sale_id || !Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Sale ID and at least one item are required');
  }
  return items.map(item => {
    const quantity = parseNumber(item?.quantity_returned);
    if (!item?.sale_item_id || quantity === null || quantity <= 0) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Each returned item needs a sale item and a quantity above zero');
    }
    return { saleItemId: item.sale_item_id, quantity, restoreInventory: item.restore_inventory !== false };
  });
}

/**
 * What returning these lines of a sale pays back, line by line and in total,
 * in pesewas. Reads only: POST / books the refund with these amounts and
 * POST /preview shows them in the refund dialog first, so the two never
 * disagree.
 *
 * Each line gives back its share of what it was paid (sale_items.paid_amount,
 * the sale total split over the lines): after this return, the units
 * returned so far get share(paid, returned so far, quantity), less what the
 * line has refunded already. So a line's refunds add up to exactly what it
 * was paid once every unit is back, whatever order and size the returns
 * came in, and never to more. The refund is the sum of its lines.
 */
async function priceReturn(trx, req, saleId, lines) {
  // Locked until the refund is saved: a second refund of the sale waits and
  // then counts this one's units (PostgreSQL; SQLite runs one at a time)
  const sale = await lockForUpdate(trx('sales as s')
    .join('branches as b', 's.branch_id', 'b.id')
    .where('s.id', saleId)
    .where('b.organization_id', req.organizationId)
    .select('s.*')
    .first(), 's');
  if (!sale) {
    throw new ApiError(404, 'NOT_FOUND', 'Sale not found');
  }

  // A refund is booked, restocked and paid in the sale's branch: only an
  // admin may refund another branch's sale (services/branchWrites.js)
  await assertBranchWritable(trx, req, sale.branch_id, SALE_OF_ANOTHER_BRANCH);

  if (sale.status === 'refunded') {
    throw new ApiError(400, 'INVALID_STATUS', 'Sale has already been fully refunded');
  }

  // In line order (the order allocate() split the total in)
  const saleItems = await trx('sale_items').where('sale_id', sale.id).orderByRaw('rowid');
  // What each line was paid; worked out the same way for a line saved
  // without it (a database restored from before 1.3.0 gets it in migration 030)
  let paid = saleItems.map(si => fromDb(si.paid_amount));
  if (paid.some(amount => amount === null)) {
    const split = allocate(fromDbOr0(sale.total_amount), saleItems.map(si => fromDbOr0(si.subtotal)));
    paid = paid.map((amount, index) => amount ?? split[index]);
  }
  // What each line has refunded so far
  const refundedRows = await trx('return_items')
    .where('sale_id', sale.id)
    .groupBy('sale_item_id')
    .select('sale_item_id', trx.raw('SUM(refund_amount) AS refunded'));
  const refundedSoFar = new Map(refundedRows.map(row => [row.sale_item_id, fromDbOr0(row.refunded)]));

  const saleItemMap = {};
  saleItems.forEach((si, index) => {
    const quantity = parseFloat(si.quantity);
    const returnedBefore = parseFloat(si.quantity_refunded || 0);
    saleItemMap[si.id] = {
      ...si,
      paid: paid[index],
      quantity,
      returned: returnedBefore,
      refunded: refundedSoFar.get(si.id) || 0,
      remaining: quantity - returnedBefore,
    };
  });

  // quantity_returned counts the line's own unit: whole packs on a line sold
  // in packs (migration 044). From here on quantity counts the smallest unit
  // (stock, quantity_refunded, prescriptions); soldQuantity the line's unit.
  const returnLines = lines.map(line => {
    const saleItem = saleItemMap[line.saleItemId];
    if (!saleItem) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'A returned item is not part of this sale');
    }
    const size = Number(saleItem.pack_size) || 1;
    if (size > 1 && !Number.isInteger(line.quantity)) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Batch ${saleItem.batch_number} was sold in ${saleItem.pack_name}s: return whole ${saleItem.pack_name}s`);
    }
    const soldQuantity = line.quantity;
    const quantity = soldQuantity * size;
    if (quantity > saleItem.remaining + 1e-9) {
      const left = size > 1 ? `${saleItem.remaining / size} ${saleItem.pack_name}(s)` : saleItem.remaining;
      throw new ApiError(400, 'VALIDATION_ERROR', `Cannot return more than was sold (${left} left to return for batch ${saleItem.batch_number})`);
    }
    line = { ...line, quantity, soldQuantity };
    saleItem.remaining -= line.quantity;
    saleItem.returned += line.quantity;
    // The share of the line's paid amount for every unit returned so far,
    // less what it refunded before; never below 0 or past what it was paid
    const owed = saleItem.remaining <= 1e-9 ? saleItem.paid : share(saleItem.paid, saleItem.returned, saleItem.quantity);
    const refundAmount = Math.min(Math.max(owed - saleItem.refunded, 0), Math.max(saleItem.paid - saleItem.refunded, 0));
    saleItem.refunded += refundAmount;
    return { ...line, saleItem, refundAmount };
  });

  const previousRefunds = fromDbOr0(sale.refund_total);
  const fullyReturned = Object.values(saleItemMap).every(si => si.remaining <= 1e-9);
  const totalRefund = sum(returnLines.map(line => line.refundAmount));
  return { sale, returnLines, totalRefund, previousRefunds, fullyReturned };
}

// POST /api/v1/returns/preview - what a refund of these lines would pay
// back, line by line, without booking it. The refund dialog shows these
// amounts: they take line and cart discounts into account.
router.post('/preview', requireFeature('salesRefund'), requirePermission('sales.process_refund'), async (req, res, next) => {
  try {
    const lines = readReturnLines(req.body);
    const priced = await db.transaction(trx => priceReturn(trx, req, req.body.sale_id, lines));
    // Would it need a supervisor's approval (services/approvals.js)?
    const needsApproval = !hasPermission(req, 'sales.approve_refunds') && refundNeedsApproval(await controlSettings(db, req.organizationId), priced.totalRefund);
    res.json(successResponse({
      sale_id: priced.sale.id,
      items: priced.returnLines.map(line => ({
        sale_item_id: line.saleItem.id,
        // In the line's own unit, as asked
        quantity_returned: line.soldQuantity,
        refund_amount: toApi(line.refundAmount),
      })),
      total_refund_amount: toApi(priced.totalRefund),
      is_full_refund: priced.fullyReturned,
      needs_approval: needsApproval,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/returns
// The return, its items, restored stock and the sale's refund totals are
// written in one transaction.
router.post('/', requireFeature('salesRefund'), requirePermission('sales.process_refund'), async (req, res, next) => {
  try {
    const { sale_id, refund_method, notes, customer_id, approval_id } = req.body;
    // The frontend service sends return_reason
    const refundReason = req.body.refund_reason || req.body.return_reason || 'Customer request';

    const lines = readReturnLines(req.body);

    // Cash-up takes cash refunds and the cash part of original-method
    // refunds out of the till; store credit pays out no cash
    const refundMethod = normalizeRefundMethod(refund_method);
    if (!refundMethod) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Choose how the refund is paid: cash, the original payment method or store credit'));
    }

    const result = await db.transaction(async trx => {
      const { sale, returnLines, totalRefund, previousRefunds, fullyReturned } = await priceReturn(trx, req, sale_id, lines);

      // Store credit (services/storeCredit.js): a store_credit refund adds
      // to the customer's credit, and so does the store credit part of a
      // sale paid with it when refunded to the original method. Such a sale
      // can't be refunded in cash.
      const creditPaid = await storeCreditPaidOnSale(trx, sale.id);
      const creditCustomer = await refundCreditCustomer(trx, req, { method: refundMethod, sale, creditPaid, chosenCustomerId: customer_id });
      const creditAmount = creditCustomer ? creditOfRefund({ method: refundMethod, amount: totalRefund, sale, creditPaid }) : 0;

      // The till the refund is paid from: the user's own open cash session,
      // or the branch's latest open one (a pharmacist refunding at a
      // cashier's till pays out of the cashier's drawer)
      const cashSessionId = await findTillSession(trx, sale.branch_id, req.user.id);

      // "Require cash session" (with Cash Reconciliation in the plan): a
      // refund that pays out cash needs an open till in the branch. Store
      // credit, and original_method on a sale paid without cash, don't.
      if (!cashSessionId && (await cashSessionRequired(trx, req.organizationId))) {
        const cashOut = refundCashPaidOut(await saleCashForRefund(trx, sale.id), { amount: totalRefund, method: refundMethod });
        if (cashOut > 0) {
          throw new ApiError(409, 'CASH_SESSION_REQUIRED', `No till is open in this branch. This refund pays out ${formatPlain(cashOut)} in cash: open a till first, or give store credit.`);
        }
      }

      // A refund above Settings' limit needs a supervisor's approval
      // (services/approvals.js), unless the user may approve refunds
      const returnId = generateId();
      let approvedBy = null;
      if (!hasPermission(req, 'sales.approve_refunds') && refundNeedsApproval(await controlSettings(trx, req.organizationId), totalRefund)) {
        approvedBy = await useApproval(trx, req, {
          id: approval_id,
          action: 'refund',
          amount: totalRefund,
          usedFor: returnId,
          requiredMessage: `A refund of ${formatMoney(totalRefund)} needs a supervisor's approval.`,
        });
      }

      const returnNumber = await nextDocumentNumber(trx, 'return', sale.branch_id);

      const returnRecord = {
        id: returnId,
        approved_by: approvedBy,
        branch_id: sale.branch_id,
        sale_id: sale.id,
        sale_number: sale.sale_number,
        return_number: returnNumber,
        return_date: now(),
        total_refund_amount: toDb(totalRefund),
        refund_reason: refundReason,
        refund_method: refundMethod,
        notes: notes || null,
        cash_session_id: cashSessionId,
        processed_by: req.user.id,
        created_at: now()
      };

      await trx('returns').insert(returnRecord);

      const returnItems = [];
      // A sale that dispensed a prescription gives the refunded quantities back to it
      if (sale.prescription_id) {
        await undoDispensing(trx, sale.prescription_id, returnLines.map((line) => ({ product_id: line.saleItem.product_id, quantity: line.quantity })));
      }

      for (const line of returnLines) {
        const { saleItem, quantity } = line;

        const returnItem = {
          id: generateId(),
          return_id: returnRecord.id,
          sale_id: sale.id,
          sale_item_id: saleItem.id,
          product_id: saleItem.product_id,
          batch_number: saleItem.batch_number,
          quantity_returned: quantity,
          unit_price: toDb(fromDb(saleItem.unit_price)),
          refund_amount: toDb(line.refundAmount),
          restore_inventory: line.restoreInventory,
          created_at: now()
        };
        await trx('return_items').insert(returnItem);
        returnItems.push(returnItem);

        await trx('sale_items').where('id', saleItem.id).update({
          quantity_refunded: trx.raw('COALESCE(quantity_refunded, 0) + ?', [quantity]),
          refunded_amount: trx.raw(moneySql('COALESCE(refunded_amount, 0) + ?'), [toDb(line.refundAmount)]),
          updated_at: now()
        });

        // Restore inventory if requested
        if (line.restoreInventory) {
          const inventory = await trx('inventory')
            .where('branch_id', sale.branch_id)
            .where('product_id', saleItem.product_id)
            .where('batch_number', saleItem.batch_number)
            .first();

          if (inventory) {
            await trx('inventory').where('id', inventory.id).update({
              quantity_in_stock: trx.raw('quantity_in_stock + ?', [quantity]),
              updated_at: now()
            });
            const { quantity_in_stock: newQuantity } = await trx('inventory').where('id', inventory.id).first('quantity_in_stock');

            await trx('stock_movements').insert({
              id: generateId(),
              branch_id: sale.branch_id,
              product_id: saleItem.product_id,
              batch_number: saleItem.batch_number,
              movement_type: 'return',
              quantity,
              previous_quantity: parseFloat(newQuantity) - quantity,
              new_quantity: newQuantity,
              reference_type: 'return',
              reference_id: returnRecord.id,
              reference_number: returnNumber,
              reason: refundReason,
              created_by: req.user.id,
              created_at: now()
            });
          }
        }
      }

      let storeCredit = null;
      if (creditCustomer && creditAmount > 0) {
        const { balance } = await addRefundCredit(trx, {
          customer: creditCustomer,
          amount: creditAmount,
          organizationId: req.organizationId,
          branchId: sale.branch_id,
          saleId: sale.id,
          returnId: returnRecord.id,
          userId: req.user.id,
        });
        storeCredit = { customer_id: creditCustomer.id, customer_name: creditCustomer.full_name, amount: toApi(creditAmount), balance: toApi(balance) };
        await createAuditLog(trx, {
          organizationId: req.organizationId,
          userId: req.user.id,
          branchId: sale.branch_id,
          entityType: 'customer',
          entityId: creditCustomer.id,
          action: 'store_credit_added',
          description: `Store credit of ${formatPlain(creditAmount)} added for ${creditCustomer.full_name} by return ${returnRecord.return_number} (balance ${formatPlain(balance)})`,
          newValues: { return_number: returnRecord.return_number, amount: toApi(creditAmount), balance: toApi(balance) },
          ipAddress: req.ip || req.connection?.remoteAddress,
          userAgent: req.headers['user-agent']
        });
      }

      const newRefundTotal = previousRefunds + totalRefund;
      await trx('sales').where('id', sale.id).update({
        status: fullyReturned ? 'refunded' : 'partially_refunded',
        refund_total: toDb(newRefundTotal),
        net_amount: toDb(fromDbOr0(sale.total_amount) - newRefundTotal),
        updated_at: now()
      });

      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: sale.branch_id,
        entityType: 'return',
        entityId: returnRecord.id,
        action: 'create',
        description: `Processed return ${returnRecord.return_number} for sale ${sale.sale_number} - refund ${formatPlain(totalRefund)}`,
        // Audit entries keep cedis
        newValues: { return_number: returnRecord.return_number, sale_number: sale.sale_number, total_refund: toApi(totalRefund), items_count: returnLines.length },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return { ...returnToApi(returnRecord), items: returnItemsToApi(returnItems), is_full_refund: fullyReturned, store_credit: storeCredit };
    });

    res.status(201).json(successResponse(result));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
