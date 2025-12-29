import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Cash Reconciliation Service
 * Handles cash drawer tracking and end-of-day reconciliation
 */

// Session status
export const SESSION_STATUS = {
  OPEN: 'open',
  CLOSED: 'closed',
};

// Variance thresholds
export const VARIANCE_THRESHOLDS = {
  ACCEPTABLE: 5, // GHS - no action needed
  WARNING: 20, // GHS - requires note
  CRITICAL: 50, // GHS - requires manager approval
};

// Open a new cash session (start of shift)
export const openCashSession = async (sessionData) => {
  try {
    const { branchId, userId, openingBalance, notes } = sessionData;

    if (!branchId) throw new Error('Branch ID is required');
    if (!userId) throw new Error('User ID is required');
    if (openingBalance === undefined || openingBalance < 0) {
      throw new Error('Valid opening balance is required');
    }

    // Check for existing open session for this user/branch
    if (!branchId || !userId) {
      throw new Error('Branch ID and User ID are required');
    }

    const existingOpen = await db.cash_sessions
      ?.where('branch_id')
      .equals(branchId)
      .filter(s => s.status === SESSION_STATUS.OPEN && s.user_id === userId)
      .first();

    if (existingOpen) {
      throw new Error('You already have an open cash session. Please close it first.');
    }

    const session = {
      id: generateId(),
      session_number: `CASH-${Date.now()}`,
      branch_id: branchId,
      user_id: userId,
      opening_balance: parseFloat(openingBalance),
      closing_balance: null,
      expected_balance: null,
      variance: null,
      status: SESSION_STATUS.OPEN,
      opened_at: now(),
      closed_at: null,
      opening_notes: notes?.trim() || null,
      closing_notes: null,
      created_at: now(),
      updated_at: now(),
    };

    await db.cash_sessions.add(session);

    // Log cash session opening
    const user = await db.users.get(userId);
    await logAuditEvent({
      organizationId: user?.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.CASH_SESSION,
      entityId: session.id,
      action: ACTION_TYPES.CREATE,
      description: `Opened cash session ${session.session_number} with opening balance: GHS ${openingBalance.toFixed(2)}`,
      newValues: {
        sessionNumber: session.session_number,
        openingBalance: session.opening_balance,
        status: session.status,
      },
      metadata: {
        notes: notes,
      },
    });

    return session;
  } catch (error) {
    console.error('Error opening cash session:', error);
    throw error;
  }
};

// Get current open session for user
export const getCurrentSession = async (branchId, userId) => {
  try {
    // Guard against invalid parameters
    if (!branchId || !userId) {
      console.warn('getCurrentSession: branchId and userId are required');
      return null;
    }

    const session = await db.cash_sessions
      ?.where('branch_id')
      .equals(branchId)
      .filter(s => s.status === SESSION_STATUS.OPEN && s.user_id === userId)
      .first();

    if (session) {
      // Enrich with user info
      const user = await db.users.get(session.user_id);
      return {
        ...session,
        user_name: user?.full_name || user?.username || 'Unknown',
      };
    }

    return null;
  } catch (error) {
    console.error('Error getting current session:', error);
    throw error;
  }
};

// Calculate expected cash based on sales during session
export const calculateExpectedCash = async (branchId, sessionOpenedAt) => {
  try {
    // Guard against invalid branchId
    if (!branchId) {
      console.warn('calculateExpectedCash: branchId is required');
      return {
        totalCashSales: 0,
        totalCashRefunds: 0,
        netCash: 0,
        transactionCount: 0,
        refundCount: 0,
      };
    }

    // Get all completed cash sales since session opened
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => {
        const saleDate = new Date(sale.created_at);
        const openedDate = new Date(sessionOpenedAt);
        return (
          sale.status === 'completed' &&
          sale.payment_method === 'Cash' &&
          saleDate >= openedDate
        );
      })
      .toArray();

    // Get all returns/refunds (cash) during session
    const returns = await db.returns
      ?.where('branch_id')
      .equals(branchId)
      .filter(ret => {
        const retDate = new Date(ret.return_date);
        const openedDate = new Date(sessionOpenedAt);
        return ret.refund_method === 'cash' && retDate >= openedDate;
      })
      .toArray() || [];

    const totalCashSales = sales.reduce((sum, s) => sum + (s.total_amount || 0), 0);
    const totalCashRefunds = returns.reduce((sum, r) => sum + (r.total_refund_amount || 0), 0);
    const netCash = totalCashSales - totalCashRefunds;

    return {
      totalCashSales,
      totalCashRefunds,
      netCash,
      transactionCount: sales.length,
      refundCount: returns.length,
    };
  } catch (error) {
    console.error('Error calculating expected cash:', error);
    throw error;
  }
};

// Close cash session (end of shift)
export const closeCashSession = async (sessionId, closingData) => {
  try {
    const { closingBalance, notes } = closingData;

    if (closingBalance === undefined || closingBalance < 0) {
      throw new Error('Valid closing balance is required');
    }

    const session = await db.cash_sessions.get(sessionId);
    if (!session) {
      throw new Error('Session not found');
    }

    if (session.status === SESSION_STATUS.CLOSED) {
      throw new Error('Session is already closed');
    }

    // Calculate expected balance
    const cashFlow = await calculateExpectedCash(session.branch_id, session.opened_at);
    const expectedBalance = session.opening_balance + cashFlow.netCash;
    const variance = parseFloat(closingBalance) - expectedBalance;

    // Update session
    await db.cash_sessions.update(sessionId, {
      closing_balance: parseFloat(closingBalance),
      expected_balance: expectedBalance,
      variance: variance,
      status: SESSION_STATUS.CLOSED,
      closed_at: now(),
      closing_notes: notes?.trim() || null,
      cash_sales: cashFlow.totalCashSales,
      cash_refunds: cashFlow.totalCashRefunds,
      transaction_count: cashFlow.transactionCount,
      refund_count: cashFlow.refundCount,
      updated_at: now(),
    });

    // Log cash session closure
    const user = await db.users.get(session.user_id);
    await logAuditEvent({
      organizationId: user?.organization_id,
      branchId: session.branch_id,
      userId: session.user_id,
      entityType: ENTITY_TYPES.CASH_SESSION,
      entityId: sessionId,
      action: ACTION_TYPES.UPDATE,
      description: `Closed cash session ${session.session_number} - Variance: GHS ${variance.toFixed(2)} (${getVarianceStatus(Math.abs(variance))})`,
      oldValues: {
        status: session.status,
        closingBalance: null,
      },
      newValues: {
        status: SESSION_STATUS.CLOSED,
        closingBalance: parseFloat(closingBalance),
        expectedBalance,
        variance,
      },
      metadata: {
        sessionNumber: session.session_number,
        openingBalance: session.opening_balance,
        cashSales: cashFlow.totalCashSales,
        cashRefunds: cashFlow.totalCashRefunds,
        transactionCount: cashFlow.transactionCount,
        varianceStatus: getVarianceStatus(Math.abs(variance)),
        notes,
      },
    });

    return {
      sessionId,
      openingBalance: session.opening_balance,
      closingBalance: parseFloat(closingBalance),
      expectedBalance,
      variance,
      cashSales: cashFlow.totalCashSales,
      cashRefunds: cashFlow.totalCashRefunds,
      varianceStatus: getVarianceStatus(Math.abs(variance)),
    };
  } catch (error) {
    console.error('Error closing cash session:', error);
    throw error;
  }
};

// Get variance status based on amount
export const getVarianceStatus = (absVariance) => {
  if (absVariance <= VARIANCE_THRESHOLDS.ACCEPTABLE) {
    return { level: 'acceptable', label: 'Acceptable', variant: 'success' };
  }
  if (absVariance <= VARIANCE_THRESHOLDS.WARNING) {
    return { level: 'warning', label: 'Warning', variant: 'warning' };
  }
  return { level: 'critical', label: 'Critical', variant: 'danger' };
};

// Get session history
export const getSessionHistory = async (branchId, options = {}) => {
  try {
    // Guard against invalid branchId
    if (!branchId) {
      console.warn('getSessionHistory: branchId is required');
      return [];
    }

    const { userId, startDate, endDate, limit = 50 } = options;

    let sessions = await db.cash_sessions
      ?.where('branch_id')
      .equals(branchId)
      .toArray() || [];

    // Filter by user
    if (userId) {
      sessions = sessions.filter(s => s.user_id === userId);
    }

    // Filter by date range
    if (startDate) {
      sessions = sessions.filter(s => new Date(s.opened_at) >= new Date(startDate));
    }
    if (endDate) {
      sessions = sessions.filter(s => new Date(s.opened_at) <= new Date(endDate));
    }

    // Sort by opened_at descending
    sessions.sort((a, b) => new Date(b.opened_at) - new Date(a.opened_at));

    // Apply limit
    sessions = sessions.slice(0, limit);

    // Enrich with user info
    const enrichedSessions = await Promise.all(
      sessions.map(async (session) => {
        const user = await db.users.get(session.user_id);
        return {
          ...session,
          user_name: user?.full_name || user?.username || 'Unknown',
        };
      })
    );

    return enrichedSessions;
  } catch (error) {
    console.error('Error getting session history:', error);
    throw error;
  }
};

// Get reconciliation summary stats
export const getReconciliationStats = async (branchId, period = 'month') => {
  try {
    // Guard against invalid branchId
    if (!branchId) {
      console.warn('getReconciliationStats: branchId is required');
      return {
        totalSessions: 0,
        totalCashHandled: 0,
        totalVariance: 0,
        averageVariance: 0,
        sessionsWithVariance: 0,
        accuracyRate: 100,
      };
    }

    let sessions = await db.cash_sessions
      ?.where('branch_id')
      .equals(branchId)
      .filter(s => s.status === SESSION_STATUS.CLOSED)
      .toArray() || [];

    // Filter by period
    const now_date = new Date();
    let startDate;

    switch (period) {
      case 'today':
        startDate = new Date(now_date.setHours(0, 0, 0, 0));
        break;
      case 'week':
        startDate = new Date(now_date.setDate(now_date.getDate() - 7));
        break;
      case 'month':
        startDate = new Date(now_date.setMonth(now_date.getMonth() - 1));
        break;
      default:
        startDate = null;
    }

    if (startDate) {
      sessions = sessions.filter(s => new Date(s.opened_at) >= startDate);
    }

    const totalSessions = sessions.length;
    const totalCashHandled = sessions.reduce((sum, s) => sum + (s.cash_sales || 0), 0);
    const totalVariance = sessions.reduce((sum, s) => sum + (s.variance || 0), 0);
    const sessionsWithVariance = sessions.filter(s => Math.abs(s.variance || 0) > VARIANCE_THRESHOLDS.ACCEPTABLE);

    return {
      totalSessions,
      totalCashHandled,
      totalVariance,
      averageVariance: totalSessions > 0 ? totalVariance / totalSessions : 0,
      sessionsWithVariance: sessionsWithVariance.length,
      accuracyRate: totalSessions > 0
        ? ((totalSessions - sessionsWithVariance.length) / totalSessions * 100).toFixed(1)
        : 100,
    };
  } catch (error) {
    console.error('Error getting reconciliation stats:', error);
    throw error;
  }
};

export default {
  SESSION_STATUS,
  VARIANCE_THRESHOLDS,
  openCashSession,
  getCurrentSession,
  calculateExpectedCash,
  closeCashSession,
  getVarianceStatus,
  getSessionHistory,
  getReconciliationStats,
};
