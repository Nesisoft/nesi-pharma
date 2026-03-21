import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  holdCart,
  getHeldCarts,
  getHeldCart,
  restoreHeldCart,
  deleteHeldCart,
  clearAllHeldCarts,
  updateHeldCartLabel,
  getHeldCartsCount,
  cleanupExpiredCarts,
  searchHeldCarts,
} from '../heldCarts';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    heldCarts: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    post: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Held Carts Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('holdCart', () => {
    it('holds cart successfully', async () => {
      const items = [
        { id: 1, quantity: 2, price: 10 },
        { id: 2, quantity: 1, price: 20 },
      ];
      api.heldCarts.create.mockResolvedValue({
        data: { id: 1, items, item_count: 3, subtotal: 40 },
      });

      const result = await holdCart('branch-1', 'user-1', items, 'Customer A', '0244123456');

      expect(api.heldCarts.create).toHaveBeenCalledWith({
        label: 'Customer A',
        phone: '0244123456',
        items,
        item_count: 3,
        subtotal: 40,
      });
      expect(result.subtotal).toBe(40);
    });

    it('throws error for empty cart', async () => {
      await expect(holdCart('branch-1', 'user-1', [])).rejects.toThrow(
        'Cannot hold an empty cart'
      );
    });

    it('throws error for null items', async () => {
      await expect(holdCart('branch-1', 'user-1', null)).rejects.toThrow(
        'Cannot hold an empty cart'
      );
    });

    it('handles empty label and phone', async () => {
      api.heldCarts.create.mockResolvedValue({ data: { id: 1 } });

      await holdCart('branch-1', 'user-1', [{ id: 1, quantity: 1, price: 10 }], '', '');

      expect(api.heldCarts.create).toHaveBeenCalledWith(expect.objectContaining({
        label: undefined,
        phone: undefined,
      }));
    });
  });

  describe('getHeldCarts', () => {
    it('fetches and enriches held carts', async () => {
      const now = new Date();
      const fiveMinutesAgo = new Date(now - 5 * 60 * 1000);

      api.heldCarts.list.mockResolvedValue({
        data: [{ id: 1, created_at: fiveMinutesAgo.toISOString() }],
      });

      const result = await getHeldCarts('branch-1');

      expect(result[0].timeHeld).toMatch(/m ago|Just now/);
      expect(result[0].ageStatus).toBe('fresh');
    });

    it('returns empty array on null data', async () => {
      api.heldCarts.list.mockResolvedValue({ data: null });

      const result = await getHeldCarts('branch-1');
      expect(result).toEqual([]);
    });

    it('marks old carts correctly', async () => {
      const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
      api.heldCarts.list.mockResolvedValue({
        data: [{ id: 1, created_at: threeHoursAgo.toISOString() }],
      });

      const result = await getHeldCarts('branch-1');

      expect(result[0].ageStatus).toBe('old');
    });
  });

  describe('getHeldCart', () => {
    it('fetches and enriches single cart', async () => {
      const now = new Date();
      api.heldCarts.get.mockResolvedValue({
        data: { id: 1, created_at: now.toISOString() },
      });

      const result = await getHeldCart(1);

      expect(result.id).toBe(1);
      expect(result.timeHeld).toBeDefined();
      expect(result.ageStatus).toBeDefined();
    });
  });

  describe('restoreHeldCart', () => {
    it('retrieves items and deletes cart', async () => {
      const items = [{ id: 1, quantity: 2 }];
      api.heldCarts.get.mockResolvedValue({ data: { id: 1, items } });
      api.heldCarts.delete.mockResolvedValue({});

      const result = await restoreHeldCart(1);

      expect(api.heldCarts.get).toHaveBeenCalledWith(1);
      expect(api.heldCarts.delete).toHaveBeenCalledWith(1);
      expect(result).toEqual(items);
    });
  });

  describe('deleteHeldCart', () => {
    it('deletes cart successfully', async () => {
      api.heldCarts.delete.mockResolvedValue({});

      const result = await deleteHeldCart(1);

      expect(api.heldCarts.delete).toHaveBeenCalledWith(1);
      expect(result).toBe(true);
    });
  });

  describe('clearAllHeldCarts', () => {
    it('deletes all carts for branch', async () => {
      const now = new Date();
      api.heldCarts.list.mockResolvedValue({
        data: [
          { id: 1, created_at: now.toISOString() },
          { id: 2, created_at: now.toISOString() },
        ],
      });
      api.heldCarts.delete.mockResolvedValue({});

      const result = await clearAllHeldCarts('branch-1');

      expect(api.heldCarts.delete).toHaveBeenCalledTimes(2);
      expect(result).toBe(true);
    });
  });

  describe('updateHeldCartLabel', () => {
    it('updates label and phone', async () => {
      const now = new Date();
      api.heldCarts.update.mockResolvedValue({
        data: { id: 1, label: 'New Label', created_at: now.toISOString() },
      });

      const result = await updateHeldCartLabel(1, 'New Label', '0244111222');

      expect(api.heldCarts.update).toHaveBeenCalledWith(1, {
        label: 'New Label',
        phone: '0244111222',
      });
      expect(result.label).toBe('New Label');
    });

    it('updates only label when phone is null', async () => {
      const now = new Date();
      api.heldCarts.update.mockResolvedValue({
        data: { id: 1, label: 'Label', created_at: now.toISOString() },
      });

      await updateHeldCartLabel(1, 'Label', null);

      expect(api.heldCarts.update).toHaveBeenCalledWith(1, { label: 'Label' });
    });
  });

  describe('getHeldCartsCount', () => {
    it('returns count of held carts', async () => {
      api.heldCarts.list.mockResolvedValue({
        data: [{ id: 1 }, { id: 2 }, { id: 3 }],
      });

      const result = await getHeldCartsCount('branch-1');

      expect(result).toBe(3);
    });

    it('returns 0 on null data', async () => {
      api.heldCarts.list.mockResolvedValue({ data: null });

      const result = await getHeldCartsCount('branch-1');
      expect(result).toBe(0);
    });
  });

  describe('cleanupExpiredCarts', () => {
    it('calls cleanup endpoint', async () => {
      api.post.mockResolvedValue({ data: { deleted: 5 } });

      const result = await cleanupExpiredCarts('branch-1');

      expect(api.post).toHaveBeenCalledWith('/held-carts/cleanup');
      expect(result).toBe(5);
    });

    it('returns 0 on error', async () => {
      api.post.mockRejectedValue(new Error('Network error'));

      const result = await cleanupExpiredCarts('branch-1');
      expect(result).toBe(0);
    });
  });

  describe('searchHeldCarts', () => {
    it('returns all carts for empty search', async () => {
      const now = new Date();
      api.heldCarts.list.mockResolvedValue({
        data: [{ id: 1, created_at: now.toISOString() }],
      });

      const result = await searchHeldCarts('branch-1', '   ');

      expect(result).toHaveLength(1);
    });

    it('filters by label', async () => {
      const now = new Date();
      api.heldCarts.list.mockResolvedValue({
        data: [
          { id: 1, label: 'John Customer', created_at: now.toISOString() },
          { id: 2, label: 'Jane Customer', created_at: now.toISOString() },
        ],
      });

      const result = await searchHeldCarts('branch-1', 'john');

      expect(result).toHaveLength(1);
      expect(result[0].label).toBe('John Customer');
    });

    it('filters by phone', async () => {
      const now = new Date();
      api.heldCarts.list.mockResolvedValue({
        data: [
          { id: 1, phone: '0244123456', created_at: now.toISOString() },
          { id: 2, phone: '0244999888', created_at: now.toISOString() },
        ],
      });

      const result = await searchHeldCarts('branch-1', '123456');

      expect(result).toHaveLength(1);
      expect(result[0].phone).toBe('0244123456');
    });
  });
});
