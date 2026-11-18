import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SESSION_STATUS,
  VARIANCE_THRESHOLDS,
  openCashSession,
  getCurrentSession,
  getSessionExpected,
  getSalesWithoutSession,
  getRefundTill,
  closeCashSession,
  getVarianceStatus,
  getSessionHistory,
  getReconciliationStats,
} from '../cashReconciliation';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    cashSessions: {
      open: vi.fn(),
      list: vi.fn(),
    },
    get: vi.fn(),
    post: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Cash Reconciliation Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Constants', () => {
    it('defines session status constants', () => {
      expect(SESSION_STATUS.OPEN).toBe('open');
      expect(SESSION_STATUS.CLOSED).toBe('closed');
    });

    it('defines variance thresholds', () => {
      expect(VARIANCE_THRESHOLDS.ACCEPTABLE).toBe(5);
      expect(VARIANCE_THRESHOLDS.WARNING).toBe(20);
      expect(VARIANCE_THRESHOLDS.CRITICAL).toBe(50);
    });
  });

  describe('openCashSession', () => {
    it('opens a session successfully', async () => {
      const sessionData = {
        branchId: 'branch-1',
        userId: 'user-1',
        openingBalance: 100.0,
        notes: 'Morning shift',
      };

      api.cashSessions.open.mockResolvedValue({
        data: { id: 1, opening_balance: 100.0 },
      });

      const result = await openCashSession(sessionData);

      expect(api.cashSessions.open).toHaveBeenCalledWith({
        opening_balance: 100.0,
        opening_notes: 'Morning shift',
      });
      expect(result.id).toBe(1);
    });

    it('throws error when branchId is missing', async () => {
      await expect(
        openCashSession({ userId: 'user-1', openingBalance: 100 })
      ).rejects.toThrow('Branch ID is required');
    });

    it('throws error when userId is missing', async () => {
      await expect(
        openCashSession({ branchId: 'branch-1', openingBalance: 100 })
      ).rejects.toThrow('User ID is required');
    });

    it('throws error for invalid opening balance', async () => {
      await expect(
        openCashSession({ branchId: 'branch-1', userId: 'user-1', openingBalance: -10 })
      ).rejects.toThrow('Valid opening balance is required');
    });
  });

  describe('getCurrentSession', () => {
    it('returns null when branchId or userId missing', async () => {
      const result = await getCurrentSession(null, 'user-1');
      expect(result).toBeNull();
    });

    it('returns current session data', async () => {
      api.get.mockResolvedValue({ data: { id: 1, status: 'open' } });

      const result = await getCurrentSession('branch-1', 'user-1');

      expect(api.get).toHaveBeenCalledWith('/cash-sessions/current');
      expect(result.id).toBe(1);
    });

    it('returns null for 404 error', async () => {
      const error = new Error('Not found');
      error.status = 404;
      api.get.mockRejectedValue(error);

      const result = await getCurrentSession('branch-1', 'user-1');
      expect(result).toBeNull();
    });
  });

  describe('getSessionExpected', () => {
    it('returns the server\'s figures for the session', async () => {
      api.get.mockResolvedValue({
        data: { openingBalance: 100, cashSales: 20, cashRefunds: 10, expectedBalance: 110 },
      });

      const result = await getSessionExpected('s1');

      expect(api.get).toHaveBeenCalledWith('/cash-sessions/s1/expected');
      expect(result.expectedBalance).toBe(110);
    });
  });

  describe('getSalesWithoutSession', () => {
    it('returns nothing to report without a branch', async () => {
      expect(await getSalesWithoutSession(null)).toEqual({
        count: 0,
        cashTotal: 0,
        scope: 'own',
        refunds: { count: 0, cashTotal: 0 },
      });
      expect(api.get).not.toHaveBeenCalled();
    });

    it('asks for today\'s cash sales and cash refunds made with no session open', async () => {
      api.get.mockResolvedValue({
        data: { count: 2, cashTotal: 15, scope: 'branch', refunds: { count: 1, cashTotal: 30 } },
      });

      const result = await getSalesWithoutSession('branch-1');

      expect(api.get).toHaveBeenCalledWith('/cash-sessions/sales-without-session', { branch_id: 'branch-1' });
      expect(result).toEqual({ count: 2, cashTotal: 15, scope: 'branch', refunds: { count: 1, cashTotal: 30 } });
    });

    it('reports no refunds when the answer has none', async () => {
      api.get.mockResolvedValue({ data: { count: 2, cashTotal: 15, scope: 'own' } });

      expect((await getSalesWithoutSession('branch-1')).refunds).toEqual({ count: 0, cashTotal: 0 });
    });
  });

  describe('getRefundTill', () => {
    it("asks which till a refund of the sale is paid from (the sale's branch)", async () => {
      const answer = {
        branchId: 'branch-1',
        till: { id: 's1', sessionNumber: 'CS-2026-0001', userName: 'Ama', own: false },
        cashRefundNeedsTill: false,
        sale: { id: 'sale-1', totalAmount: 30, cashPaid: 30, refundedSoFar: 0 },
      };
      api.get.mockResolvedValue({ success: true, data: answer });

      expect(await getRefundTill('sale-1')).toEqual(answer);
      expect(api.get).toHaveBeenCalledWith('/cash-sessions/till', { sale_id: 'sale-1' });
    });

    it('passes a failure on, so the dialog can leave the till out', async () => {
      api.get.mockRejectedValue(new Error('Network error'));
      await expect(getRefundTill('sale-1')).rejects.toThrow('Network error');
    });
  });

  describe('closeCashSession', () => {
    it('closes session successfully', async () => {
      api.post.mockResolvedValue({
        data: {
          opening_balance: 100,
          expected_balance: 550,
          variance: -10,
          cash_sales: 500,
          cash_refunds: 50,
        },
      });

      const result = await closeCashSession(1, {
        closingBalance: 540,
        notes: 'End of shift',
      });

      expect(api.post).toHaveBeenCalledWith('/cash-sessions/1/close', {
        closing_balance: 540,
        closing_notes: 'End of shift',
      });
      expect(result.variance).toBe(-10);
      expect(result.varianceStatus.level).toBe('warning');
    });

    it('throws error for invalid closing balance', async () => {
      await expect(
        closeCashSession(1, { closingBalance: -100 })
      ).rejects.toThrow('Valid closing balance is required');
    });
  });

  describe('getVarianceStatus', () => {
    it('returns acceptable for small variance', () => {
      const status = getVarianceStatus(3);
      expect(status.level).toBe('acceptable');
      expect(status.variant).toBe('success');
    });

    it('returns warning for medium variance', () => {
      const status = getVarianceStatus(15);
      expect(status.level).toBe('warning');
      expect(status.variant).toBe('warning');
    });

    it('returns critical for large variance', () => {
      const status = getVarianceStatus(60);
      expect(status.level).toBe('critical');
      expect(status.variant).toBe('danger');
    });
  });

  describe('getSessionHistory', () => {
    it('returns empty array when branchId missing', async () => {
      const result = await getSessionHistory(null);
      expect(result).toEqual([]);
    });

    it('returns session history', async () => {
      const sessions = [
        { id: 1, status: 'closed' },
        { id: 2, status: 'closed' },
      ];
      api.cashSessions.list.mockResolvedValue({ data: sessions });

      const result = await getSessionHistory('branch-1');

      expect(result).toEqual(sessions);
    });
  });

  describe('getReconciliationStats', () => {
    it('returns default stats when branchId missing', async () => {
      const result = await getReconciliationStats(null);

      expect(result.totalSessions).toBe(0);
      expect(result.netVariance).toBe(0);
      // No session to rate: no accuracy figure rather than 100%
      expect(result.accuracyRate).toBeNull();
    });

    it('returns reconciliation stats', async () => {
      api.get.mockResolvedValue({
        data: {
          totalSessions: 50,
          totalCashHandled: 25000,
          netVariance: -20,
          totalShort: 60,
          totalOver: 40,
          averageVariance: 2,
          sessionsWithVariance: 10,
          accuracyRate: 98,
        },
      });

      const result = await getReconciliationStats('branch-1', 'month');

      expect(result.totalSessions).toBe(50);
      expect(result.accuracyRate).toBe(98);
    });
  });
});
