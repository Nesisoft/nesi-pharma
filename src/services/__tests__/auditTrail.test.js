import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ENTITY_TYPES,
  ACTION_TYPES,
  ACTION_LABELS,
  ENTITY_LABELS,
  logAuditEvent,
  getAuditLogs,
  getAuditSummary,
  getEntityAuditHistory,
} from '../auditTrail';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Audit Trail Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Constants', () => {
    it('defines entity types', () => {
      expect(ENTITY_TYPES.USER).toBe('user');
      expect(ENTITY_TYPES.PRODUCT).toBe('product');
      expect(ENTITY_TYPES.SALE).toBe('sale');
      expect(ENTITY_TYPES.INVENTORY).toBe('inventory');
    });

    it('defines action types', () => {
      expect(ACTION_TYPES.CREATE).toBe('create');
      expect(ACTION_TYPES.UPDATE).toBe('update');
      expect(ACTION_TYPES.DELETE).toBe('delete');
      expect(ACTION_TYPES.LOGIN).toBe('login');
    });

    it('has labels for all action types', () => {
      expect(ACTION_LABELS[ACTION_TYPES.CREATE]).toBe('Created');
      expect(ACTION_LABELS[ACTION_TYPES.UPDATE]).toBe('Updated');
      expect(ACTION_LABELS[ACTION_TYPES.DELETE]).toBe('Deleted');
    });

    it('has labels for all entity types', () => {
      expect(ENTITY_LABELS[ENTITY_TYPES.USER]).toBe('User');
      expect(ENTITY_LABELS[ENTITY_TYPES.PRODUCT]).toBe('Product');
      expect(ENTITY_LABELS[ENTITY_TYPES.SALE]).toBe('Sale');
    });
  });

  describe('logAuditEvent', () => {
    it('logs an audit event successfully', async () => {
      api.post.mockResolvedValue({});

      const result = await logAuditEvent({
        organizationId: 'org-1',
        branchId: 'branch-1',
        userId: 'user-1',
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: '123',
        action: ACTION_TYPES.CREATE,
        description: 'Created product',
      });

      expect(api.post).toHaveBeenCalledWith('/audit-logs', expect.objectContaining({
        entity_type: 'product',
        entity_id: '123',
        action: 'create',
        description: 'Created product',
      }));
      expect(result).toBe(true);
    });

    it('includes old and new values when provided', async () => {
      api.post.mockResolvedValue({});

      await logAuditEvent({
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: '123',
        action: ACTION_TYPES.UPDATE,
        oldValues: { price: 10 },
        newValues: { price: 15 },
      });

      expect(api.post).toHaveBeenCalledWith('/audit-logs', expect.objectContaining({
        old_values: JSON.stringify({ price: 10 }),
        new_values: JSON.stringify({ price: 15 }),
      }));
    });

    it('generates default description when not provided', async () => {
      api.post.mockResolvedValue({});

      await logAuditEvent({
        entityType: ENTITY_TYPES.USER,
        entityId: '1',
        action: ACTION_TYPES.DELETE,
      });

      expect(api.post).toHaveBeenCalledWith('/audit-logs', expect.objectContaining({
        description: 'Deleted User',
      }));
    });

    it('returns null on error without throwing', async () => {
      api.post.mockRejectedValue(new Error('Network error'));

      const result = await logAuditEvent({
        entityType: ENTITY_TYPES.SALE,
        entityId: '1',
        action: ACTION_TYPES.CREATE,
      });

      expect(result).toBeNull();
    });
  });

  describe('getAuditLogs', () => {
    it('fetches audit logs with default options', async () => {
      const logs = [
        { id: 1, action: 'create' },
        { id: 2, action: 'update' },
      ];
      api.get.mockResolvedValue({ data: { logs, totalCount: 2 } });

      const result = await getAuditLogs('org-1');

      expect(api.get).toHaveBeenCalledWith('/audit-logs', expect.objectContaining({
        limit: 100,
        offset: 0,
      }));
      expect(result.logs).toHaveLength(2);
      expect(result.totalCount).toBe(2);
    });

    it('applies filters correctly', async () => {
      api.get.mockResolvedValue({ data: [] });

      await getAuditLogs('org-1', {
        userId: 'user-1',
        entityType: 'product',
        action: 'create',
        startDate: '2024-01-01',
        endDate: '2024-01-31',
        searchTerm: 'test',
      });

      expect(api.get).toHaveBeenCalledWith('/audit-logs', expect.objectContaining({
        user_id: 'user-1',
        entity_type: 'product',
        action: 'create',
        start_date: '2024-01-01',
        end_date: '2024-01-31',
        search: 'test',
      }));
    });

    it('calculates hasMore correctly', async () => {
      api.get.mockResolvedValue({ data: { logs: new Array(100), totalCount: 150 } });

      const result = await getAuditLogs('org-1', { offset: 0, limit: 100 });

      expect(result.hasMore).toBe(true);
    });
  });

  describe('getAuditSummary', () => {
    it('fetches audit summary for period', async () => {
      api.get.mockResolvedValue({
        data: {
          totalEvents: 500,
          entityCounts: { product: 200, sale: 300 },
          actionCounts: { create: 250, update: 250 },
        },
      });

      const result = await getAuditSummary('org-1', 'today');

      expect(api.get).toHaveBeenCalledWith('/audit-logs/summary', { period: 'today' });
      expect(result.totalEvents).toBe(500);
    });

    it('returns default values on null response', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getAuditSummary('org-1');

      expect(result.totalEvents).toBe(0);
      expect(result.entityCounts).toEqual({});
    });
  });

  describe('getEntityAuditHistory', () => {
    it('fetches audit history for specific entity', async () => {
      const history = [
        { id: 1, action: 'create' },
        { id: 2, action: 'update' },
      ];
      api.get.mockResolvedValue({ data: history });

      const result = await getEntityAuditHistory('product', '123');

      expect(api.get).toHaveBeenCalledWith('/audit-logs/entity/product/123');
      expect(result).toEqual(history);
    });

    it('returns empty array on null response', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getEntityAuditHistory('product', '123');

      expect(result).toEqual([]);
    });
  });
});
