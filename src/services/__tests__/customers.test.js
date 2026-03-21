import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  getCustomerPurchaseHistory,
  getCustomerStats,
  searchCustomers,
} from '../customers';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    customers: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    get: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Customers Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getCustomers', () => {
    it('fetches all customers with default options', async () => {
      const customers = [
        { id: 1, full_name: 'John Doe' },
        { id: 2, full_name: 'Jane Smith' },
      ];
      api.customers.list.mockResolvedValue({ data: customers });

      const result = await getCustomers('org-1');

      expect(api.customers.list).toHaveBeenCalledWith({
        search: undefined,
        sort_by: 'created_at',
        sort_order: 'desc',
        limit: 1000,
      });
      expect(result).toEqual(customers);
    });

    it('applies search and sort options', async () => {
      api.customers.list.mockResolvedValue({ data: [] });

      await getCustomers('org-1', {
        searchTerm: 'john',
        sortBy: 'full_name',
        sortOrder: 'asc',
      });

      expect(api.customers.list).toHaveBeenCalledWith({
        search: 'john',
        sort_by: 'full_name',
        sort_order: 'asc',
        limit: 1000,
      });
    });

    it('returns empty array on null data', async () => {
      api.customers.list.mockResolvedValue({ data: null });

      const result = await getCustomers('org-1');
      expect(result).toEqual([]);
    });
  });

  describe('getCustomer', () => {
    it('fetches a single customer', async () => {
      const customer = { id: 1, full_name: 'John Doe', phone: '0244123456' };
      api.customers.get.mockResolvedValue({ data: customer });

      const result = await getCustomer(1);

      expect(api.customers.get).toHaveBeenCalledWith(1);
      expect(result).toEqual(customer);
    });

    it('returns null for 404 errors', async () => {
      const error = new Error('Not found');
      error.status = 404;
      api.customers.get.mockRejectedValue(error);

      const result = await getCustomer(999);
      expect(result).toBeNull();
    });

    it('throws for other errors', async () => {
      api.customers.get.mockRejectedValue(new Error('Server error'));

      await expect(getCustomer(1)).rejects.toThrow('Server error');
    });
  });

  describe('createCustomer', () => {
    it('creates a customer successfully', async () => {
      const customerData = { full_name: 'New Customer', phone: '0244123456' };
      const created = { id: 1, ...customerData };
      api.customers.create.mockResolvedValue({ data: created });

      const result = await createCustomer('org-1', customerData, 'user-1', 'branch-1');

      expect(api.customers.create).toHaveBeenCalledWith(customerData);
      expect(result.id).toBe(1);
    });
  });

  describe('updateCustomer', () => {
    it('updates a customer successfully', async () => {
      const updates = { phone: '0244999888' };
      api.customers.update.mockResolvedValue({
        data: { id: 1, phone: '0244999888' },
      });

      const result = await updateCustomer(1, updates, 'user-1', 'branch-1');

      expect(api.customers.update).toHaveBeenCalledWith(1, updates);
      expect(result.phone).toBe('0244999888');
    });
  });

  describe('deleteCustomer', () => {
    it('deletes a customer successfully', async () => {
      api.customers.delete.mockResolvedValue({});

      const result = await deleteCustomer(1, 'user-1', 'branch-1');

      expect(api.customers.delete).toHaveBeenCalledWith(1);
      expect(result).toBe(true);
    });
  });

  describe('getCustomerPurchaseHistory', () => {
    it('fetches purchase history', async () => {
      const purchases = [
        { id: 1, total_amount: 100 },
        { id: 2, total_amount: 50 },
      ];
      api.get.mockResolvedValue({ data: purchases });

      const result = await getCustomerPurchaseHistory(1, 'branch-1');

      expect(api.get).toHaveBeenCalledWith('/customers/1/purchases');
      expect(result).toEqual(purchases);
    });

    it('returns empty array on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getCustomerPurchaseHistory(1, 'branch-1');
      expect(result).toEqual([]);
    });
  });

  describe('getCustomerStats', () => {
    it('fetches customer statistics', async () => {
      const stats = {
        totalSpent: 500,
        totalTransactions: 10,
        averageTransaction: 50,
        lastPurchase: '2024-01-15',
      };
      api.get.mockResolvedValue({ data: stats });

      const result = await getCustomerStats(1, 'branch-1');

      expect(api.get).toHaveBeenCalledWith('/customers/1/stats');
      expect(result).toEqual(stats);
    });

    it('returns default stats on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getCustomerStats(1, 'branch-1');

      expect(result.totalSpent).toBe(0);
      expect(result.totalTransactions).toBe(0);
      expect(result.lastPurchase).toBeNull();
    });
  });

  describe('searchCustomers', () => {
    it('returns empty array for short search term', async () => {
      const result = await searchCustomers('org-1', 'a');
      expect(result).toEqual([]);
      expect(api.customers.list).not.toHaveBeenCalled();
    });

    it('searches customers by term', async () => {
      const customers = [{ id: 1, full_name: 'John Doe' }];
      api.customers.list.mockResolvedValue({ data: customers });

      const result = await searchCustomers('org-1', 'john');

      expect(api.customers.list).toHaveBeenCalledWith({
        search: 'john',
        is_active: 1,
        limit: 10,
      });
      expect(result).toEqual(customers);
    });

    it('returns empty array for empty search term', async () => {
      const result = await searchCustomers('org-1', '');
      expect(result).toEqual([]);
    });
  });
});
