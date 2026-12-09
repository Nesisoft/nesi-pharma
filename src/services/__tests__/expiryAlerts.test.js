import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  EXPIRY_RANGES,
  EXPIRY_RANGE_LABELS,
  EXPIRY_RANGE_DAYS,
  getExpiryAlerts,
  getExpirySummary,
  getExpiringBetween,
  markForDisposal,
} from '../expiryAlerts';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Expiry Alerts Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Constants', () => {
    it('defines expiry range constants', () => {
      expect(EXPIRY_RANGES.EXPIRED).toBe('expired');
      expect(EXPIRY_RANGES.CRITICAL).toBe('critical');
      expect(EXPIRY_RANGES.WARNING).toBe('warning');
      expect(EXPIRY_RANGES.UPCOMING).toBe('upcoming');
    });

    it('has labels for all ranges', () => {
      expect(EXPIRY_RANGE_LABELS[EXPIRY_RANGES.EXPIRED]).toBe('Expired');
      expect(EXPIRY_RANGE_LABELS[EXPIRY_RANGES.CRITICAL]).toBe('Expires in 7 days');
      expect(EXPIRY_RANGE_LABELS[EXPIRY_RANGES.WARNING]).toBe('Expires in 30 days');
      // Upcoming ends at Settings > System "Expiring Soon (days)", not at a fixed 90
      expect(EXPIRY_RANGE_LABELS[EXPIRY_RANGES.UPCOMING]).toBe('Expires later, within the Expiring Soon days');
    });

    it('has day values for all ranges', () => {
      expect(EXPIRY_RANGE_DAYS[EXPIRY_RANGES.EXPIRED]).toBe(0);
      expect(EXPIRY_RANGE_DAYS[EXPIRY_RANGES.CRITICAL]).toBe(7);
      expect(EXPIRY_RANGE_DAYS[EXPIRY_RANGES.WARNING]).toBe(30);
      expect(EXPIRY_RANGE_DAYS[EXPIRY_RANGES.UPCOMING]).toBe(90);
    });
  });

  describe('getExpiryAlerts', () => {
    it('fetches expiry alerts with default options', async () => {
      const alerts = [
        { id: 1, product_name: 'Aspirin', expiry_date: '2024-02-01' },
        { id: 2, product_name: 'Paracetamol', expiry_date: '2024-01-15' },
      ];
      api.get.mockResolvedValue({ data: alerts });

      // null: the user's own branch, which the server picks
      const result = await getExpiryAlerts(null);

      expect(api.get).toHaveBeenCalledWith('/alerts/expiry', {
        range: 'all',
        search: undefined,
        include_zero_stock: false,
      });
      expect(result).toEqual(alerts);
    });

    it('applies range and search filters', async () => {
      api.get.mockResolvedValue({ data: [] });

      // Another branch to look at (on the cloud)
      await getExpiryAlerts('branch-2', {
        range: 'critical',
        searchTerm: 'aspirin',
        includeZeroStock: true,
      });

      expect(api.get).toHaveBeenCalledWith('/alerts/expiry', {
        range: 'critical',
        search: 'aspirin',
        include_zero_stock: true,
        branch_id: 'branch-2',
      });
    });

    it('returns empty array on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getExpiryAlerts('branch-1');
      expect(result).toEqual([]);
    });
  });

  describe('getExpirySummary', () => {
    it('fetches expiry summary', async () => {
      const summary = {
        expired: { count: 5, value: 100, units: 50 },
        critical: { count: 10, value: 200, units: 100 },
        warning: { count: 20, value: 500, units: 200 },
        upcoming: { count: 30, value: 1000, units: 500 },
        total: { count: 65, value: 1800, units: 850 },
      };
      api.get.mockResolvedValue({ data: summary });

      const result = await getExpirySummary();

      expect(api.get).toHaveBeenCalledWith('/alerts/expiry/summary', {});
      expect(result.expired.count).toBe(5);
      expect(result.total.count).toBe(65);
    });

    it('returns default summary on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getExpirySummary('branch-1');

      expect(result.expired.count).toBe(0);
      expect(result.critical.count).toBe(0);
      expect(result.total.count).toBe(0);
    });
  });

  describe('getExpiringBetween', () => {
    it('fetches products expiring in date range', async () => {
      const products = [
        { id: 1, product_name: 'Med A', expiry_date: '2024-02-15' },
      ];
      api.get.mockResolvedValue({ data: products });

      const startDate = new Date('2024-02-01');
      const endDate = new Date('2024-02-28');
      const result = await getExpiringBetween('branch-1', startDate, endDate);

      expect(api.get).toHaveBeenCalledWith('/alerts/expiry/between', {
        start_date: startDate.toISOString(),
        end_date: endDate.toISOString(),
      });
      expect(result).toEqual(products);
    });

    it('returns empty array on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getExpiringBetween('branch-1', new Date(), new Date());
      expect(result).toEqual([]);
    });
  });

  describe('markForDisposal', () => {
    it('marks item for disposal successfully', async () => {
      api.post.mockResolvedValue({
        data: { success: true, disposedQuantity: 50 },
      });

      const result = await markForDisposal(1, 'branch-1', 'user-1', 'expired');

      expect(api.post).toHaveBeenCalledWith('/inventory/1/dispose', {
        reason: 'expired',
      });
      expect(result.success).toBe(true);
      expect(result.disposedQuantity).toBe(50);
    });

    it('uses default reason', async () => {
      api.post.mockResolvedValue({ data: { success: true } });

      await markForDisposal(1, 'branch-1', 'user-1');

      expect(api.post).toHaveBeenCalledWith('/inventory/1/dispose', {
        reason: 'expired',
      });
    });

    it('returns default values on null data', async () => {
      api.post.mockResolvedValue({ data: null });

      const result = await markForDisposal(1, 'branch-1', 'user-1');

      expect(result.success).toBe(true);
      expect(result.disposedQuantity).toBe(0);
    });
  });
});
