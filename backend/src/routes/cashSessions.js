import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requireFeature } from '../middleware/features.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { generateId, now, today, successResponse, errorResponse, parsePagination, paginatedResponse, nextDocumentNumber, createAuditLog, parseNumber, ApiError, handleRouteError } from '../utils/helpers.js';
import { lockForUpdate } from '../db/dialect.js';
import { toPesewas, formatPlain, formatMoney, parseMoney } from '../constants/money.js';
import { toDb, toApi, fromDb, rowToApi, moneyToApi, MONEY_COLUMNS } from '../utils/moneyDb.js';
import {
  CASH_MONEY,
  SUMMARY_MONEY,
  computeSessionCash,
  storedSessionCash,
  cashSalesOutsideSessions,
  refundsOutsideSessions,
  summarizeClosedSessions,
  findTillSession,
  saleCashForRefund,
} from '../services/cashSessions.js';
import { tillBranch, assertBranchWritable, SALE_OF_ANOTHER_BRANCH } from '../services/branchWrites.js';
import { seesEveryBranch } from '../services/reportAccess.js';
import { cashSessionRequired } from '../services/runtimeSettings.js';
import { controlSettings, varianceNeedsReview } from '../services/controlSettings.js';
import { readDenominations, denominationTotal } from '../constants/denominations.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// How sales and refunds are attributed to a till, and how its expected cash
// is worked out: services/cashSessions.js

const canViewAll = (req) => hasPermission(req, 'cash_sessions.view_all');

// The notes and coins counted at closing (a JSON column), or null
function parseDenominations(value) {
  if (!value) return null;
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// A session row as the API sends it (cedis)
const sessionToApi = (session) => {
  const row = rowToApi(session, MONEY_COLUMNS.cash_sessions);
  if (Object.prototype.hasOwnProperty.call(row, 'closing_denominations')) {
    row.closing_denominations = parseDenominations(row.closing_denominations);
  }
  if (Object.prototype.hasOwnProperty.call(row, 'blind_count')) row.blind_count = Number(row.blind_count) === 1;
  return row;
};

// Blind cash count (Settings > System, services/controlSettings.js): the
// expected cash of an open till is kept from users without view_all
async function countsBlind(knex, req) {
  return !canViewAll(req) && (await controlSettings(knex, req.organizationId)).blindCashCount;
}

// What an open till's expected cash looks like to a user counting blind:
// only what they know already
const blindCash = (session) => ({
  sessionId: session.id,
  sessionNumber: session.session_number,
  status: session.status,
  openedAt: session.opened_at,
  closedAt: null,
  blind: true,
  openingBalance: toApi(fromDb(session.opening_balance)),
});

// Cash sessions of the user's organization, with the till user's name
function organizationSessions(knex, req) {
  return knex('cash_sessions as cs')
    .join('branches as b', 'cs.branch_id', 'b.id')
    .leftJoin('users as u', 'cs.user_id', 'u.id')
    .where('b.organization_id', req.organizationId);
}

// A session of the organization by id. The caller's own session is found
// even when its branch is not (or no longer) one of the organization's: a
// till opened in a branch that doesn't exist must still be closable, or its
// user could neither close it nor open another.
async function findOrganizationSession(knex, req, id) {
  const session = await organizationSessions(knex, req)
    .where('cs.id', id)
    .select('cs.*', 'u.full_name as user_name')
    .first();
  if (session) return session;
  return knex('cash_sessions as cs')
    .join('users as u', 'cs.user_id', 'u.id')
    .where('cs.id', id)
    .where('cs.user_id', req.user.id)
    .where('u.organization_id', req.organizationId)
    .select('cs.*', 'u.full_name as user_name')
    .first();
}

// A session the user may see: their own, or any with cash_sessions.view_all.
// Anything else is answered as not found.
async function findVisibleSession(req, id) {
  const session = await findOrganizationSession(db, req, id);
  const own = session?.user_id === req.user.id;
  // Another branch's till: for users who may see every branch (cloud phase 4)
  const otherBranch = Boolean(session && req.branchId && session.branch_id !== req.branchId && !seesEveryBranch(req));
  if (!session || (!own && (!canViewAll(req) || otherBranch))) {
    throw new ApiError(404, 'NOT_FOUND', 'Cash session not found');
  }
  return session;
}

// The figures cash-up shows: worked out now for an open session, as saved
// for a closed one (pesewas: cashToApi for the answer)
async function sessionCash(knex, session) {
  const figures = session.status === 'open' ? await computeSessionCash(knex, session) : storedSessionCash(session);
  return {
    sessionId: session.id,
    sessionNumber: session.session_number,
    status: session.status,
    openedAt: session.opened_at,
    closedAt: session.closed_at || null,
    ...figures,
  };
}

const cashToApi = (cash) => moneyToApi(cash, CASH_MONEY);

// A branch the request may look at: the user's own, or another branch of the
// organization for users who may see every branch (admins and
// reports.view_all_branches, as every list: cloud phase 4). Anyone else asking
// for another branch gets their own. Without cash_sessions.view_all a user
// still sees only their own tills there.
async function requestedBranch(req) {
  const asked = req.query.branch_id;
  if (!asked || asked === req.branchId || !seesEveryBranch(req)) return req.branchId;
  const branch = await db('branches').where({ id: asked, organization_id: req.organizationId }).first('id');
  if (!branch) throw new ApiError(404, 'NOT_FOUND', 'Branch not found');
  return branch.id;
}

// GET /api/v1/cash-sessions
router.get('/', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { user_id, status, review } = req.query;
    const branchId = await requestedBranch(req);

    let query = organizationSessions(db, req);
    if (branchId) query = query.where('cs.branch_id', branchId);

    // Without cash_sessions.view_all (e.g. cashiers) users only see their own tills
    if (!canViewAll(req)) {
      query = query.where('cs.user_id', req.user.id);
    } else if (user_id) {
      query = query.where('cs.user_id', user_id);
    }
    if (status) query = query.where('cs.status', status);
    // Tills closed further off than the tolerance, not looked into yet
    if (review === 'pending') query = query.where('cs.review_status', 'pending');

    const total = await query.clone().count('* as count').first();
    const sessions = await query
      .select('cs.*', 'u.full_name as user_name')
      .orderBy('cs.opened_at', 'desc')
      .limit(limit)
      .offset(offset);

    res.json(paginatedResponse(sessions.map(sessionToApi), total.count, page, limit));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/cash-sessions/current - Get current open session for user
// Older versions could open two sessions for one user at the same moment;
// the newest one is the current session
router.get('/current', requirePermission('pos.access'), async (req, res, next) => {
  try {
    const session = await db('cash_sessions')
      .where('user_id', req.user.id)
      .where('status', 'open')
      .orderBy('opened_at', 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .first();

    if (!session) {
      return res.json(successResponse(null));
    }

    res.json(successResponse(sessionToApi(session)));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/calculate-expected - Expected cash of the
// caller's open session (the same figures as GET /:id/expected). Kept for
// older screens: opened_at and branch_id in the query are ignored.
router.get('/calculate-expected', requirePermission('pos.access'), async (req, res, next) => {
  try {
    const session = await db('cash_sessions')
      .where('user_id', req.user.id)
      .where('status', 'open')
      .orderBy('opened_at', 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .first();
    if (!session) {
      return res.json(successResponse(null));
    }

    if (await countsBlind(db, req)) {
      return res.json(successResponse(blindCash(session)));
    }
    const cash = await sessionCash(db, session);
    res.json(successResponse({
      ...cashToApi(cash),
      // The names older screens read
      totalCashSales: toApi(cash.cashSales),
      totalCashRefunds: toApi(cash.cashRefunds),
      netCash: toApi(cash.cashSales - cash.cashRefunds),
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/stats - Totals over sessions closed in the period.
// Users without cash_sessions.view_all get their own sessions only.
router.get('/stats', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const { period = 'month' } = req.query;
    const branchId = await requestedBranch(req);

    // Calculate date range based on period
    const current = new Date();
    let startDate;
    switch (period) {
      case 'today':
        startDate = new Date(current.getFullYear(), current.getMonth(), current.getDate());
        break;
      case 'week':
        startDate = new Date(current.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'year':
        startDate = new Date(current.getFullYear(), 0, 1);
        break;
      case 'month':
      default:
        startDate = new Date(current.getFullYear(), current.getMonth(), 1);
        break;
    }

    let query = organizationSessions(db, req)
      .where('cs.status', 'closed')
      .where('cs.closed_at', '>=', startDate.toISOString());
    if (branchId) query = query.where('cs.branch_id', branchId);
    const ownOnly = !canViewAll(req);
    if (ownOnly) query = query.where('cs.user_id', req.user.id);

    const sessions = await query.select('cs.variance', 'cs.cash_sales');

    // Waiting for review, whenever they were closed
    let pending = organizationSessions(db, req).where('cs.review_status', 'pending');
    if (branchId) pending = pending.where('cs.branch_id', branchId);
    if (ownOnly) pending = pending.where('cs.user_id', req.user.id);
    const { count: pendingReviews } = await pending.count('* as count').first();

    res.json(successResponse({
      ...moneyToApi(summarizeClosedSessions(sessions), SUMMARY_MONEY),
      pendingReviews: Number(pendingReviews) || 0,
      scope: ownOnly ? 'own' : 'all',
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/cash-sessions/sales-without-session - Cash sales made and
// cash refunds paid out today while no cash session was open, so no cash-up
// counts them. The user's own, or the whole branch's with
// cash_sessions.view_all. { count, cashTotal } are the sales (as in 1.2.0),
// refunds: { count, cashTotal } the refunds.
router.get('/sales-without-session', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const branchId = await requestedBranch(req);
    const ownOnly = !canViewAll(req);
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);

    const todayInBranch = {
      branchId,
      userId: ownOnly ? req.user.id : null,
      from: start.toISOString(),
      to: end.toISOString(),
    };
    const none = { count: 0, cashTotal: 0 };
    const sales = branchId ? await cashSalesOutsideSessions(db, todayInBranch) : none;
    const refunds = branchId ? await refundsOutsideSessions(db, todayInBranch) : none;

    res.json(successResponse({
      date: today(),
      scope: ownOnly ? 'own' : 'branch',
      ...moneyToApi(sales, ['cashTotal']),
      refunds: moneyToApi(refunds, ['cashTotal']),
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/cash-sessions/till?sale_id= - The till a refund or sale made
// now goes into (findTillSession): the user's own open session in the
// branch, otherwise the branch's most recently opened one, or null. With
// sale_id: the sale's branch (refunds are booked there) and the cash the sale
// took, so the refund dialog can tell whether a refund pays out cash.
// cashRefundNeedsTill: the pharmacy requires an open till (Require cash
// session, with Cash Reconciliation in the plan), so a refund that pays out
// cash is refused without one.
router.get('/till', requirePermission('pos.access', 'sales.process_refund'), async (req, res, next) => {
  try {
    let branchId = req.branchId || null;
    let sale = null;
    if (req.query.sale_id) {
      const found = await db('sales as s')
        .join('branches as b', 's.branch_id', 'b.id')
        .where('s.id', String(req.query.sale_id))
        .where('b.organization_id', req.organizationId)
        .first('s.id', 's.branch_id');
      if (!found) {
        throw new ApiError(404, 'NOT_FOUND', 'Sale not found');
      }
      branchId = await assertBranchWritable(db, req, found.branch_id, SALE_OF_ANOTHER_BRANCH);
      const cash = await saleCashForRefund(db, found.id);
      sale = { id: found.id, totalAmount: toApi(cash.totalAmount), cashPaid: toApi(cash.cashPaid), refundedSoFar: toApi(cash.refundedSoFar) };
    }

    let till = null;
    const tillId = branchId ? await findTillSession(db, branchId, req.user.id) : null;
    if (tillId) {
      const row = await db('cash_sessions as cs')
        .leftJoin('users as u', 'cs.user_id', 'u.id')
        .where('cs.id', tillId)
        .first('cs.id', 'cs.session_number', 'cs.user_id', 'cs.opened_at', 'u.full_name as user_name');
      till = {
        id: row.id,
        sessionNumber: row.session_number,
        userId: row.user_id,
        userName: row.user_name || null,
        openedAt: row.opened_at,
        own: row.user_id === req.user.id,
      };
    }

    res.json(successResponse({
      branchId,
      till,
      cashRefundNeedsTill: await cashSessionRequired(db, req.organizationId),
      sale,
    }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/cash-sessions/:id/expected - The cash the drawer should hold
// (the figures the close will save)
router.get('/:id/expected', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const session = await findVisibleSession(req, req.params.id);
    if (session.status === 'open' && (await countsBlind(db, req))) {
      return res.json(successResponse(blindCash(session)));
    }
    res.json(successResponse({ ...cashToApi(await sessionCash(db, session)), blind: false }));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// GET /api/v1/cash-sessions/:id
router.get('/:id', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    res.json(successResponse(sessionToApi(await findVisibleSession(req, req.params.id))));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/cash-sessions/open - Open a new cash session
// The open-session check, the number and the insert run in one transaction,
// so two clicks (or two requests queued behind a backup) can't open two
// sessions for one user or give two sessions the same number. The till is
// always opened in the user's own branch: a different branch_id in the body
// is ignored (services/branchWrites.js).
router.post('/open', requireFeature('cashReconciliation'), requirePermission('pos.access'), async (req, res, next) => {
  try {
    const { opening_balance, opening_notes, branch_id } = req.body;

    const counted = parseNumber(opening_balance);
    if (counted === null || counted < 0) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Enter the cash in the drawer as an amount of 0 or more'));
    }
    // In pesewas
    const openingBalance = toPesewas(counted);

    const targetBranch = tillBranch(req, branch_id, 'open a till');

    const session = await db.transaction(async (trx) => {
      // The user's row is locked until the till is open: the same user
      // opening a till twice at once gets one (PostgreSQL; SQLite runs one
      // at a time)
      await lockForUpdate(trx('users').where('id', req.user.id).first('id'));

      // Check if user already has an open session
      const existingSession = await trx('cash_sessions')
        .where('user_id', req.user.id)
        .where('status', 'open')
        .first('id');

      if (existingSession) {
        throw new ApiError(400, 'SESSION_EXISTS', 'You already have an open cash session');
      }

      const sessionNumber = await nextDocumentNumber(trx, 'cash_session', targetBranch);

      const session = {
        id: generateId(),
        session_number: sessionNumber,
        branch_id: targetBranch,
        user_id: req.user.id,
        opening_balance: toDb(openingBalance),
        status: 'open',
        opened_at: now(),
        opening_notes: opening_notes || null,
        created_at: now(),
        updated_at: now()
      };

      await trx('cash_sessions').insert(session);

      // Create audit log for opening cash session
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: targetBranch,
        entityType: 'cash_session',
        entityId: session.id,
        action: 'open',
        description: `Cash session ${session.session_number} opened with balance ${formatPlain(openingBalance)}`,
        newValues: {
          session_number: session.session_number,
          opening_balance: toApi(openingBalance)
        },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return session;
    });

    res.status(201).json(successResponse(sessionToApi(session)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// Pay-ins and pay-outs (services/cashSessions.js counts them in the expected cash)
const MOVEMENT_REASON_MAX = 200;
const movementToApi = (row) => rowToApi(row, MONEY_COLUMNS.cash_movements);

// GET /api/v1/cash-sessions/:id/movements - a till's pay-ins and pay-outs,
// newest first (for whoever may see the till)
router.get('/:id/movements', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const session = await findVisibleSession(req, req.params.id);
    const rows = await db('cash_movements as m')
      .leftJoin('users as u', 'm.user_id', 'u.id')
      .where('m.cash_session_id', session.id)
      .orderBy('m.created_at', 'desc')
      .orderBy('m.id', 'desc')
      .select('m.*', 'u.full_name as user_name');
    res.json(successResponse(rows.map(movementToApi)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/cash-sessions/:id/movements - record cash put into the drawer
// (direction 'in') or taken out of it ('out') for another reason than a sale.
// Body: { direction, amount (cedis, above 0), reason }. Needs
// cash_sessions.pay_in_out, at the user's own open till, or another user's
// with cash_sessions.close_others. A pay-out can't be more than the drawer
// should hold. In the audit trail.
router.post('/:id/movements', requireFeature('cashReconciliation'), requirePermission('cash_sessions.pay_in_out'), async (req, res, next) => {
  try {
    const direction = req.body?.direction;
    if (direction !== 'in' && direction !== 'out') {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Choose a pay-in or a pay-out'));
    }
    const { value: amount, error: amountError } = parseMoney(req.body?.amount, { allowZero: false, label: 'The amount' });
    if (amountError) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', amountError));
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, MOVEMENT_REASON_MAX) : '';
    if (!reason) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Say what the cash was for (for example: paid the delivery, change brought in)'));
    }

    const movement = await db.transaction(async (trx) => {
      const session = await findOrganizationSession(trx, req, req.params.id);
      if (!session) {
        throw new ApiError(404, 'NOT_FOUND', 'Cash session not found');
      }
      const ownSession = session.user_id === req.user.id;
      if (!ownSession && !hasPermission(req, 'cash_sessions.close_others')) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only record pay-ins and pay-outs at your own till');
      }
      if (session.status !== 'open') {
        throw new ApiError(400, 'INVALID_STATUS', 'This cash session is closed');
      }
      if (direction === 'out') {
        const cash = await computeSessionCash(trx, session);
        if (amount > cash.expectedBalance) {
          throw new ApiError(
            400,
            'NOT_ENOUGH_CASH',
            `The drawer should hold only ${formatPlain(Math.max(0, cash.expectedBalance))}, so the pay-out can't be more than that.`
          );
        }
      }

      const row = {
        id: generateId(),
        organization_id: req.organizationId,
        branch_id: session.branch_id,
        cash_session_id: session.id,
        user_id: req.user.id,
        direction,
        amount: toDb(amount),
        reason,
        created_at: now(),
      };
      await trx('cash_movements').insert(row);

      const what = direction === 'in' ? 'Pay-in' : 'Pay-out';
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: session.branch_id,
        entityType: 'cash_session',
        entityId: session.id,
        action: direction === 'in' ? 'pay_in' : 'pay_out',
        description: `${what} of ${formatPlain(amount)} at till ${session.session_number}${ownSession ? '' : ` of ${session.user_name || 'another user'}`}: ${reason}`,
        // Audit entries keep cedis
        newValues: { movement_id: row.id, direction, amount: toApi(amount), reason },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });

      return { ...row, user_name: (await trx('users').where('id', req.user.id).first('full_name'))?.full_name || null };
    });

    res.status(201).json(successResponse(movementToApi(movement)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/cash-sessions/:id/close - Close a cash session
// Users close their own session; closing someone else's (a till left open)
// needs cash_sessions.close_others. The expected cash is worked out with the
// same function as the preview, and the session is closed only if it is still
// open, all in one transaction.
router.post('/:id/close', requirePermission('pos.access', 'cash_sessions.close_others'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { closing_notes } = req.body;

    // The count: notes and coins (constants/denominations.js), or a total
    let denominations = null;
    let closingBalance = null;
    if (req.body.denominations !== undefined && req.body.denominations !== null) {
      const read = readDenominations(req.body.denominations);
      if (read.error) return res.status(400).json(errorResponse('VALIDATION_ERROR', read.error));
      denominations = read.counts;
      closingBalance = denominationTotal(denominations);
    }
    if (req.body.closing_balance !== undefined && req.body.closing_balance !== null && req.body.closing_balance !== '') {
      const counted = parseNumber(req.body.closing_balance);
      if (counted === null || counted < 0) {
        return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Enter the cash counted in the drawer as an amount of 0 or more'));
      }
      // In pesewas
      if (closingBalance !== null && toPesewas(counted) !== closingBalance) {
        return res.status(400).json(errorResponse('VALIDATION_ERROR', 'The total does not match the notes and coins counted'));
      }
      closingBalance = toPesewas(counted);
    }
    if (closingBalance === null) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Enter the cash counted in the drawer as an amount of 0 or more'));
    }
    const reasonText = typeof req.body.variance_reason === 'string' ? req.body.variance_reason.trim().slice(0, 500) : '';

    const closed = await db.transaction(async (trx) => {
      const session = await findOrganizationSession(trx, req, id);

      if (!session) {
        throw new ApiError(404, 'NOT_FOUND', 'Cash session not found');
      }
      const ownSession = session.user_id === req.user.id;
      if (!ownSession && !hasPermission(req, 'cash_sessions.close_others')) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only close your own cash session');
      }
      if (session.status !== 'open') {
        throw new ApiError(400, 'INVALID_STATUS', 'This cash session is already closed');
      }

      const cash = await computeSessionCash(trx, session);
      const variance = closingBalance - cash.expectedBalance;
      const closedAt = now();

      // Off by more than the tolerance: a reason from whoever could see the
      // expected cash, and a review (services/controlSettings.js)
      const rules = await controlSettings(trx, req.organizationId);
      const blind = rules.blindCashCount && !canViewAll(req);
      const needsReview = varianceNeedsReview(rules, variance);
      if (needsReview && !blind && !reasonText) {
        throw new ApiError(400, 'VARIANCE_REASON_REQUIRED', `The count is ${variance < 0 ? 'short' : 'over'} by ${formatMoney(Math.abs(variance))}. Say why before closing, or count again.`);
      }

      const updated = await trx('cash_sessions')
        .where({ id, status: 'open' })
        .update({
          closing_balance: toDb(closingBalance),
          expected_balance: toDb(cash.expectedBalance),
          variance: toDb(variance),
          cash_sales: toDb(cash.cashSales),
          cash_refunds: toDb(cash.cashRefunds),
          pay_ins: toDb(cash.payIns),
          pay_outs: toDb(cash.payOuts),
          transaction_count: cash.transactionCount,
          refund_count: cash.refundCount,
          status: 'closed',
          closed_at: closedAt,
          closing_notes: closing_notes || null,
          closing_denominations: denominations ? JSON.stringify(denominations) : null,
          blind_count: blind ? 1 : 0,
          variance_reason: reasonText || null,
          review_status: needsReview ? 'pending' : null,
          updated_at: closedAt
        });
      if (updated === 0) {
        throw new ApiError(400, 'INVALID_STATUS', 'This cash session is already closed');
      }

      const difference = variance === 0
        ? 'no difference'
        : `${variance < 0 ? 'short' : 'over'} by ${formatPlain(Math.abs(variance))}`;
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: session.branch_id,
        entityType: 'cash_session',
        entityId: id,
        action: 'close',
        description: `Cash session ${session.session_number}${ownSession ? '' : ` of ${session.user_name || 'another user'}`} closed: ${formatPlain(closingBalance)} counted, ${formatPlain(cash.expectedBalance)} expected, ${difference}`,
        // Audit entries keep cedis
        oldValues: {
          opening_balance: sessionToApi(session).opening_balance,
          status: 'open'
        },
        newValues: {
          closing_balance: toApi(closingBalance),
          expected_balance: toApi(cash.expectedBalance),
          variance: toApi(variance),
          cash_sales: toApi(cash.cashSales),
          cash_refunds: toApi(cash.cashRefunds),
          pay_ins: toApi(cash.payIns),
          pay_outs: toApi(cash.payOuts),
          transaction_count: cash.transactionCount,
          refund_count: cash.refundCount,
          status: 'closed',
          closed_by: req.user.id,
          blind_count: blind,
          variance_reason: reasonText || null,
          review: needsReview ? 'pending' : null
        },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return findOrganizationSession(trx, req, id);
    });

    res.json(successResponse(sessionToApi(closed)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/cash-sessions/:id/review - look into a till closed further
// off than the tolerance (cash_sessions.review_variances). Body: { notes }
// (what was found or done). A user can't review their own till, except an admin.
router.post('/:id/review', requirePermission('cash_sessions.review_variances'), async (req, res, next) => {
  try {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 1000) : '';
    if (!notes) throw new ApiError(400, 'VALIDATION_ERROR', 'Write what was found or done about the difference');

    const reviewed = await db.transaction(async (trx) => {
      const session = await findOrganizationSession(trx, req, req.params.id);
      if (!session || (session.user_id !== req.user.id && !canViewAll(req))) {
        throw new ApiError(404, 'NOT_FOUND', 'Cash session not found');
      }
      if (session.review_status !== 'pending') {
        throw new ApiError(409, 'NOTHING_TO_REVIEW', 'This till has no difference waiting for review');
      }
      if (session.user_id === req.user.id && req.user.role !== 'admin') {
        throw new ApiError(403, 'OWN_TILL', 'Someone else has to review a difference at your own till');
      }
      const stamp = now();
      const changed = await trx('cash_sessions')
        .where({ id: session.id, review_status: 'pending' })
        .update({ review_status: 'reviewed', reviewed_by: req.user.id, reviewed_at: stamp, review_notes: notes, updated_at: stamp });
      if (changed === 0) throw new ApiError(409, 'NOTHING_TO_REVIEW', 'This till has no difference waiting for review');
      const variance = fromDb(session.variance) || 0;
      await createAuditLog(trx, {
        organizationId: req.organizationId,
        userId: req.user.id,
        branchId: session.branch_id,
        entityType: 'cash_session',
        entityId: session.id,
        action: 'variance_reviewed',
        description: `Difference at till ${session.session_number} of ${session.user_name || 'a user'} reviewed (${variance < 0 ? 'short' : 'over'} by ${formatPlain(Math.abs(variance))})`,
        newValues: { review_status: 'reviewed', review_notes: notes },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });
      return findOrganizationSession(trx, req, session.id);
    });
    res.json(successResponse(sessionToApi(reviewed)));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

export default router;
