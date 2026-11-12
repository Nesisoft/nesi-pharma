import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { requirePermission, hasPermission } from '../middleware/permissions.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, nextDocumentNumber, createAuditLog, ApiError, handleRouteError } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/cash-sessions
router.get('/', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePagination(req.query);
    const { branch_id, user_id, status } = req.query;

    let query = db('cash_sessions as cs')
      .join('users as u', 'cs.user_id', 'u.id')
      .select('cs.*', 'u.full_name as user_name');

    if (branch_id) {
      query = query.where('cs.branch_id', branch_id);
    } else if (req.branchId) {
      query = query.where('cs.branch_id', req.branchId);
    }

    // Without cash_sessions.view_all (e.g. cashiers) users only see their own tills
    if (!hasPermission(req, 'cash_sessions.view_all')) {
      query = query.where('cs.user_id', req.user.id);
    } else if (user_id) {
      query = query.where('cs.user_id', user_id);
    }
    if (status) query = query.where('cs.status', status);

    const total = await query.clone().count('* as count').first();
    const sessions = await query.orderBy('cs.opened_at', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(sessions, total.count, page, limit));
  } catch (error) {
    next(error);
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

    res.json(successResponse(session));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/calculate-expected - Calculate expected cash for session
router.get('/calculate-expected', requirePermission('pos.access'), async (req, res, next) => {
  try {
    const { opened_at, branch_id } = req.query;
    const branchFilter = branch_id || req.branchId;

    if (!opened_at) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'opened_at parameter is required'));
    }

    // Get cash sales since session opened
    let salesQuery = db('sales')
      .where('sale_date', '>=', opened_at)
      .where('status', 'completed');

    if (branchFilter) {
      salesQuery = salesQuery.where('branch_id', branchFilter);
    }

    // Get sales with cash payment (either direct cash or mixed payments containing cash)
    const cashSales = await salesQuery
      .where(function() {
        this.where('payment_method', 'Cash')
          .orWhere('is_mixed_payment', true);
      })
      .select('id', 'total_amount', 'payment_method', 'is_mixed_payment');

    // For mixed payments, get the cash portion from sale_payments
    let totalCashSales = 0;
    let transactionCount = 0;

    for (const sale of cashSales) {
      if (sale.is_mixed_payment) {
        const cashPayment = await db('sale_payments')
          .where('sale_id', sale.id)
          .where('payment_method', 'Cash')
          .first();
        if (cashPayment) {
          totalCashSales += parseFloat(cashPayment.amount) || 0;
          transactionCount++;
        }
      } else {
        totalCashSales += parseFloat(sale.total_amount) || 0;
        transactionCount++;
      }
    }

    // Get cash refunds since session opened
    let refundsQuery = db('returns')
      .where('return_date', '>=', opened_at)
      .where('refund_method', 'cash');

    if (branchFilter) {
      refundsQuery = refundsQuery.where('branch_id', branchFilter);
    }

    const refunds = await refundsQuery.select('total_refund_amount');
    const totalCashRefunds = refunds.reduce((sum, r) => sum + (parseFloat(r.total_refund_amount) || 0), 0);
    const refundCount = refunds.length;

    const netCash = totalCashSales - totalCashRefunds;

    res.json(successResponse({
      totalCashSales,
      totalCashRefunds,
      netCash,
      transactionCount,
      refundCount
    }));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/stats - Get reconciliation statistics
router.get('/stats', requirePermission('cash_sessions.view_all'), async (req, res, next) => {
  try {
    const { branch_id, period = 'month' } = req.query;
    const branchFilter = branch_id || req.branchId;

    // Calculate date range based on period
    const now = new Date();
    let startDate;
    switch (period) {
      case 'today':
        startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        break;
      case 'week':
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'month':
      default:
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
        break;
      case 'year':
        startDate = new Date(now.getFullYear(), 0, 1);
        break;
    }

    let query = db('cash_sessions')
      .where('status', 'closed')
      .where('closed_at', '>=', startDate.toISOString());

    if (branchFilter) {
      query = query.where('branch_id', branchFilter);
    }

    const sessions = await query.select(
      'closing_balance',
      'expected_balance',
      'variance',
      'cash_sales',
      'cash_refunds'
    );

    const totalSessions = sessions.length;
    const totalCashHandled = sessions.reduce((sum, s) => sum + parseFloat(s.cash_sales || 0), 0);
    const totalVariance = sessions.reduce((sum, s) => sum + Math.abs(parseFloat(s.variance || 0)), 0);
    const sessionsWithVariance = sessions.filter(s => Math.abs(parseFloat(s.variance || 0)) > 0.01).length;

    const stats = {
      totalSessions,
      totalCashHandled,
      totalVariance,
      averageVariance: totalSessions > 0 ? totalVariance / totalSessions : 0,
      sessionsWithVariance,
      accuracyRate: totalSessions > 0 ? ((totalSessions - sessionsWithVariance) / totalSessions) * 100 : 100
    };

    res.json(successResponse(stats));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/:id
router.get('/:id', requirePermission('cash_sessions.view_all', 'pos.access'), async (req, res, next) => {
  try {
    const session = await db('cash_sessions as cs')
      .join('users as u', 'cs.user_id', 'u.id')
      .where('cs.id', req.params.id)
      .select('cs.*', 'u.full_name as user_name')
      .first();

    if (!session) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Cash session not found'));
    }

    res.json(successResponse(session));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/cash-sessions/open - Open a new cash session
// The open-session check, the number and the insert run in one transaction,
// so two clicks (or two requests queued behind a backup) can't open two
// sessions for one user or give two sessions the same number
router.post('/open', requirePermission('pos.access'), async (req, res, next) => {
  try {
    const { opening_balance, opening_notes, branch_id } = req.body;

    if (opening_balance === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Opening balance is required'));
    }

    const targetBranch = branch_id || req.branchId;

    const session = await db.transaction(async (trx) => {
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
        opening_balance,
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
        description: `Cash session ${session.session_number} opened with balance ${opening_balance}`,
        newValues: {
          session_number: session.session_number,
          opening_balance
        },
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent']
      });

      return session;
    });

    res.status(201).json(successResponse(session));
  } catch (error) {
    handleRouteError(error, res, next);
  }
});

// POST /api/v1/cash-sessions/:id/close - Close a cash session
router.post('/:id/close', requirePermission('pos.access'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { closing_balance, closing_notes } = req.body;

    if (closing_balance === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Closing balance is required'));
    }

    const session = await db('cash_sessions')
      .where('id', id)
      .first();

    if (!session) {
      return res.status(404).json(errorResponse('NOT_FOUND', 'Cash session not found'));
    }

    if (session.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json(errorResponse('FORBIDDEN', 'You can only close your own sessions'));
    }

    if (session.status !== 'open') {
      return res.status(400).json(errorResponse('INVALID_STATUS', 'Session is already closed'));
    }

    // Calculate expected balance from sales
    const salesResult = await db('sales')
      .where('branch_id', session.branch_id)
      .where('created_by', session.user_id)
      .where('payment_method', 'Cash')
      .where('sale_date', '>=', session.opened_at)
      .where('status', 'completed')
      .sum('total_amount as total')
      .first();

    const refundsResult = await db('returns as r')
      .join('sales as s', 'r.sale_id', 's.id')
      .where('r.branch_id', session.branch_id)
      .where('r.processed_by', session.user_id)
      .where('r.refund_method', 'cash')
      .where('r.return_date', '>=', session.opened_at)
      .sum('r.total_refund_amount as total')
      .first();

    const cashSales = parseFloat(salesResult?.total || 0);
    const cashRefunds = parseFloat(refundsResult?.total || 0);
    const expectedBalance = parseFloat(session.opening_balance) + cashSales - cashRefunds;
    const variance = closing_balance - expectedBalance;

    // Count transactions
    const transactionCount = await db('sales')
      .where('branch_id', session.branch_id)
      .where('created_by', session.user_id)
      .where('sale_date', '>=', session.opened_at)
      .count('* as count')
      .first();

    const refundCount = await db('returns')
      .where('branch_id', session.branch_id)
      .where('processed_by', session.user_id)
      .where('return_date', '>=', session.opened_at)
      .count('* as count')
      .first();

    await db('cash_sessions').where('id', id).update({
      closing_balance,
      expected_balance: expectedBalance,
      variance,
      cash_sales: cashSales,
      cash_refunds: cashRefunds,
      transaction_count: transactionCount?.count || 0,
      refund_count: refundCount?.count || 0,
      status: 'closed',
      closed_at: now(),
      closing_notes: closing_notes || null,
      updated_at: now()
    });

    const updated = await db('cash_sessions').where('id', id).first();

    // Create audit log for closing cash session
    await createAuditLog(db, {
      organizationId: req.organizationId,
      userId: req.user.id,
      branchId: session.branch_id,
      entityType: 'cash_session',
      entityId: id,
      action: 'close',
      description: `Cash session ${session.session_number} closed with balance ${closing_balance} (variance: ${variance.toFixed(2)})`,
      oldValues: {
        opening_balance: session.opening_balance,
        status: 'open'
      },
      newValues: {
        closing_balance,
        expected_balance: expectedBalance,
        variance,
        cash_sales: cashSales,
        transaction_count: transactionCount?.count || 0,
        status: 'closed'
      },
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.headers['user-agent']
    });

    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

export default router;
