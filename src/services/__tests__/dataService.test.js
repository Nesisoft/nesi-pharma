import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createDataService, dataServices, getDataService } from '../dataService';

// Mock the api client
vi.mock('@/api/client', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

import { api } from '@/api/client';

describe('Data Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('createDataService', () => {
    const service = createDataService({ endpoint: '/test' });

    describe('list', () => {
      it('fetches all records', async () => {
        const records = [{ id: 1 }, { id: 2 }];
        api.get.mockResolvedValue({ data: records });

        const result = await service.list();

        expect(api.get).toHaveBeenCalledWith('/test', {});
        expect(result).toEqual(records);
      });

      it('passes sanitized params', async () => {
        api.get.mockResolvedValue({ data: [] });

        await service.list({ search: 'test', organization_id: 'ORG-1' });

        // organization_id should be removed
        expect(api.get).toHaveBeenCalledWith('/test', { search: 'test' });
      });

      it('returns empty array on null data', async () => {
        api.get.mockResolvedValue({ data: null });

        const result = await service.list();
        expect(result).toEqual([]);
      });
    });

    describe('get', () => {
      it('fetches a single record', async () => {
        const record = { id: 1, name: 'Test' };
        api.get.mockResolvedValue({ data: record });

        const result = await service.get(1);

        expect(api.get).toHaveBeenCalledWith('/test/1');
        expect(result).toEqual(record);
      });
    });

    describe('create', () => {
      it('creates a new record', async () => {
        const newRecord = { name: 'New Item' };
        const created = { id: 1, name: 'New Item' };
        api.post.mockResolvedValue({ data: created });

        const result = await service.create(newRecord);

        expect(api.post).toHaveBeenCalledWith('/test', { name: 'New Item' });
        expect(result).toEqual(created);
      });

      it('removes protected fields from data', async () => {
        api.post.mockResolvedValue({ data: { id: 1 } });

        await service.create({
          name: 'Item',
          organization_id: 'ORG-1',
          branch_id: 'BRANCH-1',
        });

        expect(api.post).toHaveBeenCalledWith('/test', { name: 'Item' });
      });
    });

    describe('update', () => {
      it('updates an existing record', async () => {
        const updates = { name: 'Updated' };
        const updated = { id: 1, name: 'Updated' };
        api.put.mockResolvedValue({ data: updated });

        const result = await service.update(1, updates);

        expect(api.put).toHaveBeenCalledWith('/test/1', { name: 'Updated' });
        expect(result).toEqual(updated);
      });

      it('removes protected fields from updates', async () => {
        api.put.mockResolvedValue({ data: { id: 1 } });

        await service.update(1, {
          name: 'Updated',
          organization_id: 'ORG-1',
        });

        expect(api.put).toHaveBeenCalledWith('/test/1', { name: 'Updated' });
      });
    });

    describe('remove', () => {
      it('deletes a record', async () => {
        api.delete.mockResolvedValue({});

        const result = await service.remove(1);

        expect(api.delete).toHaveBeenCalledWith('/test/1');
        expect(result).toBe(true);
      });
    });

    describe('bulkCreate', () => {
      it('creates multiple records', async () => {
        const records = [{ name: 'A' }, { name: 'B' }];
        api.post.mockResolvedValue({ data: [{ id: 1 }, { id: 2 }] });

        const result = await service.bulkCreate(records);

        expect(api.post).toHaveBeenCalledWith('/test/bulk', {
          records: [{ name: 'A' }, { name: 'B' }],
        });
        expect(result).toHaveLength(2);
      });

      it('sanitizes all records', async () => {
        api.post.mockResolvedValue({ data: [] });

        await service.bulkCreate([
          { name: 'A', organization_id: 'ORG-1' },
          { name: 'B', branch_id: 'BRANCH-1' },
        ]);

        expect(api.post).toHaveBeenCalledWith('/test/bulk', {
          records: [{ name: 'A' }, { name: 'B' }],
        });
      });
    });

    describe('search', () => {
      it('delegates to list method', async () => {
        api.get.mockResolvedValue({ data: [] });

        await service.search({ search: 'query' });

        expect(api.get).toHaveBeenCalledWith('/test', { search: 'query' });
      });
    });

    describe('count', () => {
      it('returns count of records', async () => {
        api.get.mockResolvedValue({ data: { count: 42 } });

        const result = await service.count();

        expect(api.get).toHaveBeenCalledWith('/test/count', {});
        expect(result).toBe(42);
      });

      it('returns 0 when no count data', async () => {
        api.get.mockResolvedValue({ data: null });

        const result = await service.count();
        expect(result).toBe(0);
      });
    });
  });

  describe('dataServices', () => {
    it('has pre-configured services for all entities', () => {
      expect(dataServices.products).toBeDefined();
      expect(dataServices.customers).toBeDefined();
      expect(dataServices.suppliers).toBeDefined();
      expect(dataServices.users).toBeDefined();
      expect(dataServices.sales).toBeDefined();
      expect(dataServices.inventory).toBeDefined();
      expect(dataServices.purchaseOrders).toBeDefined();
      expect(dataServices.goodsReceipts).toBeDefined();
    });
  });

  describe('getDataService', () => {
    it('returns service by name', () => {
      const service = getDataService('products');
      expect(service).toBeDefined();
      expect(typeof service.list).toBe('function');
    });

    it('returns null for unknown service', () => {
      const service = getDataService('unknownService');
      expect(service).toBeNull();
    });
  });
});
