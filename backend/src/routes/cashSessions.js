import express from 'express';
import db from '../config/database.js';
import { authenticate } from '../middleware/auth.js';
import { tenantIsolation } from '../middleware/tenant.js';
import { generateId, now, successResponse, errorResponse, parsePagination, paginatedResponse, generateReferenceNumber } from '../utils/helpers.js';

const router = express.Router();

router.use(authenticate);
router.use(tenantIsolation);

// GET /api/v1/cash-sessions
router.get('/', async (req, res, next) => {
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

    if (user_id) query = query.where('cs.user_id', user_id);
    if (status) query = query.where('cs.status', status);

    const total = await query.clone().count('* as count').first();
    const sessions = await query.orderBy('cs.opened_at', 'desc').limit(limit).offset(offset);

    res.json(paginatedResponse(sessions, total.count, page, limit));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/current - Get current open session for user
router.get('/current', async (req, res, next) => {
  try {
    const session = await db('cash_sessions')
      .where('user_id', req.user.id)
      .where('status', 'open')
      .first();

    if (!session) {
      return res.json(successResponse(null));
    }

    res.json(successResponse(session));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cash-sessions/stats - Get reconciliation statistics
router.get('/stats', async (req, res, next) => {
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
router.get('/:id', async (req, res, next) => {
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
router.post('/open', async (req, res, next) => {
  try {
    const { opening_balance, opening_notes, branch_id } = req.body;

    if (opening_balance === undefined) {
      return res.status(400).json(errorResponse('VALIDATION_ERROR', 'Opening balance is required'));
    }

    // Check if user already has an open session
    const existingSession = await db('cash_sessions')
      .where('user_id', req.user.id)
      .where('status', 'open')
      .first();

    if (existingSession) {
      return res.status(400).json(errorResponse('SESSION_EXISTS', 'You already have an open cash session'));
    }

    const targetBranch = branch_id || req.branchId;
    const sessionNumber = await generateReferenceNumber(db, 'cash_sessions', 'session_number', 'CS', targetBranch, 'branch_id');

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

    await db('cash_sessions').insert(session);

    res.status(201).json(successResponse(session));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/cash-sessions/:id/close - Close a cash session
router.post('/:id/close', async (req, res, next) => {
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
    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

export default router;
