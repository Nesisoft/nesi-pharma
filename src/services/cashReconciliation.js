/**
 * Cash Reconciliation Service - API-Only Mode
 *
 * All cash reconciliation operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

// Session status
export const SESSION_STATUS = {
  OPEN: 'open',
  CLOSED: 'closed',
};

// Variance thresholds
export const VARIANCE_THRESHOLDS = {
  ACCEPTABLE: 5,
  WARNING: 20,
  CRITICAL: 50,
};

/**
 * Open a new cash session (start of shift)
 */
export const openCashSession = async (sessionData) => {
  try {
    const { branchId, userId, openingBalance, notes } = sessionData;

    if (!branchId) throw new Error('Branch ID is required');
    if (!userId) throw new Error('User ID is required');
    if (openingBalance === undefined || openingBalance < 0) {
      throw new Error('Valid opening balance is required');
    }

    const response = await api.cashSessions.create({
      opening_balance: parseFloat(openingBalance),
      notes: notes?.trim() || null,
    });

    return response.data;
  } catch (error) {
    console.error('Error opening cash session:', error);
    throw error;
  }
};

/**
 * Get current open session for user
 */
export const getCurrentSession = async (branchId, userId) => {
  try {
    if (!branchId || !userId) {
      console.warn('getCurrentSession: branchId and userId are required');
      return null;
    }

    const response = await api.get('/cash-sessions/current');
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      return null;
    }
    console.error('Error getting current session:', error);
    throw error;
  }
};

/**
 * Calculate expected cash based on sales during session
 */
export const calculateExpectedCash = async (branchId, sessionOpenedAt) => {
  try {
    if (!branchId) {
      return {
        totalCashSales: 0,
        totalCashRefunds: 0,
        netCash: 0,
        transactionCount: 0,
        refundCount: 0,
      };
    }

    const response = await api.get('/cash-sessions/calculate-expected', {
      opened_at: sessionOpenedAt,
    });

    return response.data || {
      totalCashSales: 0,
      totalCashRefunds: 0,
      netCash: 0,
      transactionCount: 0,
      refundCount: 0,
    };
  } catch (error) {
    console.error('Error calculating expected cash:', error);
    throw error;
  }
};

/**
 * Close cash session (end of shift)
 */
export const closeCashSession = async (sessionId, closingData) => {
  try {
    const { closingBalance, notes } = closingData;

    if (closingBalance === undefined || closingBalance < 0) {
      throw new Error('Valid closing balance is required');
    }

    const response = await api.put(`/cash-sessions/${sessionId}/close`, {
      closing_balance: parseFloat(closingBalance),
      notes: notes?.trim() || null,
    });

    const result = response.data;

    return {
      sessionId,
      openingBalance: result.opening_balance,
      closingBalance: parseFloat(closingBalance),
      expectedBalance: result.expected_balance,
      variance: result.variance,
      cashSales: result.cash_sales,
      cashRefunds: result.cash_refunds,
      varianceStatus: getVarianceStatus(Math.abs(result.variance)),
    };
  } catch (error) {
    console.error('Error closing cash session:', error);
    throw error;
  }
};

/**
 * Get variance status based on amount
 */
export const getVarianceStatus = (absVariance) => {
  if (absVariance <= VARIANCE_THRESHOLDS.ACCEPTABLE) {
    return { level: 'acceptable', label: 'Acceptable', variant: 'success' };
  }
  if (absVariance <= VARIANCE_THRESHOLDS.WARNING) {
    return { level: 'warning', label: 'Warning', variant: 'warning' };
  }
  return { level: 'critical', label: 'Critical', variant: 'danger' };
};

/**
 * Get session history
 */
export const getSessionHistory = async (branchId, options = {}) => {
  try {
    if (!branchId) {
      return [];
    }

    const { userId, startDate, endDate, limit = 50 } = options;

    const response = await api.cashSessions.list({
      branch_id: branchId,
      user_id: userId,
      start_date: startDate,
      end_date: endDate,
      limit,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting session history:', error);
    throw error;
  }
};

/**
 * Get reconciliation summary stats
 */
export const getReconciliationStats = async (branchId, period = 'month') => {
  try {
    if (!branchId) {
      return {
        totalSessions: 0,
        totalCashHandled: 0,
        totalVariance: 0,
        averageVariance: 0,
        sessionsWithVariance: 0,
        accuracyRate: 100,
      };
    }

    const response = await api.get('/cash-sessions/stats', {
      branch_id: branchId,
      period,
    });

    return response.data || {
      totalSessions: 0,
      totalCashHandled: 0,
      totalVariance: 0,
      averageVariance: 0,
      sessionsWithVariance: 0,
      accuracyRate: 100,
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
