/**
 * Expenses (1.5.0, migration 040): money spent other than on stock, by
 * category (constants/expenses.js), numbered EXP-YYYY-NNNN per organization.
 * Plan feature `expenses` (owner's decision: its own feature, set per plan in
 * the admin platform's Tier Configs); expenses.view / expenses.manage
 * (admins and accountants by default).
 *
 * Owner's decision: an expense paid in cash from the till (paid_from_till)
 * also records a pay-out at the user's own open till, so cash-up expects less
 * cash. That needs what a pay-out needs: cash_sessions.pay_in_out, Cash
 * Reconciliation in the plan, an open till, and no more than the drawer
 * should hold.
 *
 * Voiding keeps the expense, marked voided, out of the totals. A pay-out it
 * made stays (the cash left the drawer): if the cash came back, record a
 * pay-in.
 */
import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature, assertPlanIncludes } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { generateId, now, today, successResponse, paginatedResponse, createAuditLog, nextDocumentNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { parseListQuery, parseStatusList, parseDateWindow, queryText, whereSearch } from '../utils/listQuery.js';
import { localDateKey } from '../services/reportPeriods.js';
import { reportScope, whereInScope } from '../services/reportAccess.js';
import { writeBranch } from '../services/branchWrites.js';
import { computeSessionCash } from '../services/cashSessions.js';
import { parseMoney, formatPlain } from '../constants/money.js';
import { fromDbSum, toDb, toApi, rowToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';
import { EXPENSE_CATEGORIES, EXPENSE_PAYMENT_METHODS } from '../constants/expenses.js';

const router = express.Router();
router.use(authenticate);
router.use(tenantIsolation);
router.use(requireFeature('expenses'));

const STATUSES = ['recorded', 'voided'];
const toApiRow = (row) => {
  const api = rowToApi(row, MONEY_COLUMNS.expenses);
  api.paid_from_till = Number(api.paid_from_till) === 1;
  return api;
};

function text(value, label, { required = false, max = 300 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ApiError(400, 'VALIDATION_ERROR', `${label} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', `${label} must be text`);
  const trimmed = value.trim();
  if (!trimmed && required) throw new ApiError(400, 'VALIDATION_ERROR', `${label} is required`);
  return trimmed.slice(0, max) || null;
}

// The expenses a list or summary covers: the scope's, in the window of
// expense dates (local days), by category and status
function filteredExpenses(req, scope, window, { categories, statuses, search }) {
  const query = db('expenses as e').where('e.organization_id', scope.organizationId);
  whereInScope(query, scope, 'e.branch_id');
  if (window?.start) query.where('e.expense_date', '>=', localDateKey(window.start));
  if (window?.end) query.where('e.expense_date', '<', localDateKey(window.end));
  if (categories) query.whereIn('e.category', categories);
  if (statuses) query.whereIn('e.status', statuses);
  whereSearch(query, ['e.description', 'e.payee', 'e.expense_number', 'e.reference'], search);
  return query;
}

// GET /api/v1/expenses - newest first. ?period= or ?date_from=&date_to=
// (expense date), ?category=, ?status= (default recorded), ?search=
router.get('/', requirePermission('expenses.view', 'expenses.manage'), async (req, res, next) => {
  try {
    const list = parseListQuery(req.query);
    const scope = await reportScope(db, req, 'expenses');
    const window = parseDateWindow(req.query);
    const categories = parseStatusList(req.query.category, Object.keys(EXPENSE_CATEGORIES), 'category');
    const statuses = parseStatusList(req.query.status, STATUSES) || ['recorded'];
    const filters = { categories, statuses, search: list.search };
    const { count } = await filteredExpenses(req, scope, window, filters).count('* as count').first();
    const rows = await filteredExpenses(req, scope, window, filters)
      .leftJoin('users as u', 'e.created_by', 'u.id')
      .select('e.*', 'u.full_name as created_by_name')
      .orderBy([{ column: 'e.expense_date', order: 'desc' }, { column: 'e.created_at', order: 'desc' }, { column: 'e.id', order: 'desc' }])
      .limit(list.limit)
      .offset(list.offset);
    res.json(paginatedResponse(rows.map(toApiRow), Number(count) || 0, list.page, list.limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/expenses/summary - recorded expenses of the period by category
router.get('/summary', requirePermission('expenses.view', 'expenses.manage'), async (req, res, next) => {
  try {
    const scope = await reportScope(db, req, 'expenses');
    const window = parseDateWindow(req.query, { defaultPeriod: 'month' });
    const rows = await filteredExpenses(req, scope, window, { statuses: ['recorded'] })
      .groupBy('e.category')
      .select('e.category', db.raw('COUNT(*) AS count'), db.raw('SUM(e.amount) AS total'));
    const byCategory = rows
      .map((row) => ({ category: row.category, label: EXPENSE_CATEGORIES[row.category] || row.category, count: Number(row.count) || 0, total: fromDbSum(row.total) }))
      .sort((a, b) => b.total - a.total);
    const total = byCategory.reduce((sum, row) => sum + row.total, 0);
    res.json(successResponse({
      period: window?.period || 'all',
      total: toApi(total),
      count: byCategory.reduce((sum, row) => sum + row.count, 0),
      byCategory: byCategory.map((row) => ({ ...row, total: toApi(row.total) })),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/expenses - { expense_date, category, description, payee,
// amount (cedis), payment_method, reference, paid_from_till, branch_id (admins) }
router.post('/', requirePermission('expenses.manage'), async (req, res, next) => {
  try {
    const body = req.body || {};
    const category = queryText(body.category);
    if (!EXPENSE_CATEGORIES[category]) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose the kind of expense');
    const paymentMethod = queryText(body.payment_method) || 'cash';
    if (!EXPENSE_PAYMENT_METHODS[paymentMethod]) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose how it was paid');
    const description = text(body.description, 'What it was for', { required: true });
    const payee = text(body.payee, 'Who was paid', { max: 200 });
    const reference = text(body.reference, 'The receipt or reference', { max: 100 });
    const expenseDate = queryText(body.expense_date) || today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || expenseDate > today()) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'The date must be today or earlier (YYYY-MM-DD)');
    }
    const { value: amount, error } = parseMoney(body.amount, { label: 'The amount', allowZero: false });
    if (error) throw new ApiError(400, 'VALIDATION_ERROR', error);

    const paidFromTill = body.paid_from_till === true;
    if (paidFromTill) {
      if (paymentMethod !== 'cash') throw new ApiError(400, 'VALIDATION_ERROR', 'Only a cash expense can be paid from the till');
      if (!hasPermission(req, 'cash_sessions.pay_in_out')) {
        throw new ApiError(403, 'FORBIDDEN', 'Paying an expense from the till is a pay-out: you need permission to record pay-ins and pay-outs');
      }
      await assertPlanIncludes(db, req.organizationId, 'cashReconciliation', req);
    }
    const branchId = await writeBranch(db, req, body.branch_id);

    const id = await db.transaction(async (trx) => {
      const expenseId = generateId();
      const number = await nextDocumentNumber(trx, 'expense', req.organizationId, { branchId });
      let movementId = null;
      if (paidFromTill) {
        const session = await trx('cash_sessions')
          .where({ user_id: req.user.id, branch_id: branchId, status: 'open' })
          .orderBy('opened_at', 'desc')
          .first();
        if (!session) throw new ApiError(409, 'NO_OPEN_TILL', 'You have no till open in this branch. Open your till, or record the expense without "Paid from the till".');
        const cash = await computeSessionCash(trx, session);
        if (amount > cash.expectedBalance) {
          throw new ApiError(400, 'NOT_ENOUGH_CASH', 'The drawer doesn\'t hold that much cash, so it can\'t pay this expense.');
        }
        movementId = generateId();
        const reason = `Expense ${number}: ${description}`.slice(0, 200);
        await trx('cash_movements').insert({
          id: movementId,
          organization_id: req.organizationId,
          branch_id: branchId,
          cash_session_id: session.id,
          user_id: req.user.id,
          direction: 'out',
          amount: toDb(amount),
          reason,
          created_at: now(),
        });
        await createAuditLog(trx, {
          organizationId: req.organizationId,
          userId: req.user.id,
          branchId,
          entityType: 'cash_session',
          entityId: session.id,
          action: 'pay_out',
          description: `Pay-out of ${formatPlain(amount)} at till ${session.session_number}: ${reason}`,
          newValues: { movement_id: movementId, direction: 'out', amount: toApi(amount), reason },
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
        });
      }
      await trx('expenses').insert({
        id: expenseId,
        organization_id: req.organizationId,
        branch_id: branchId,
        expense_number: number,
        expense_date: expenseDate,
        category,
        description,
        payee,
        amount: toDb(amount),
        payment_method: paymentMethod,
        reference,
        paid_from_till: paidFromTill ? 1 : 0,
        cash_movement_id: movementId,
        status: 'recorded',
        created_by: req.user.id,
        created_at: now(),
        updated_at: now(),
      });
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId,
        entityType: 'expense',
        entityId: expenseId,
        action: 'create',
        description: `Expense ${number}: ${formatPlain(amount)} for ${EXPENSE_CATEGORIES[category]} (${description})${paidFromTill ? ', paid from the till' : ''}`,
        newValues: { expense_number: number, category, amount: toApi(amount), payment_method: paymentMethod, paid_from_till: paidFromTill },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return expenseId;
    });
    res.status(201).json(successResponse(toApiRow(await db('expenses').where('id', id).first())));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/expenses/:id/void - { reason }
router.post('/:id/void', requirePermission('expenses.manage'), async (req, res, next) => {
  try {
    const reason = text(req.body?.reason, 'The reason', { required: true, max: 500 });
    const expense = await db.transaction(async (trx) => {
      const scope = { organizationId: req.organizationId, branchId: req.user.role === 'admin' ? null : req.branchId };
      const query = trx('expenses').where({ id: String(req.params.id), organization_id: req.organizationId });
      if (scope.branchId) query.where('branch_id', scope.branchId);
      const row = await query.first();
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'Expense not found');
      const changed = await trx('expenses')
        .where({ id: row.id, status: 'recorded' })
        .update({ status: 'voided', void_reason: reason, voided_by: req.user.id, voided_at: now(), updated_at: now() });
      if (changed === 0) throw new ApiError(409, 'ALREADY_VOIDED', 'This expense is already voided');
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: row.branch_id,
        entityType: 'expense',
        entityId: row.id,
        action: 'void',
        description: `Expense ${row.expense_number} voided: ${reason}`,
        newValues: { status: 'voided', reason },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return trx('expenses').where('id', row.id).first();
    });
    res.json(successResponse(toApiRow(expense)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
