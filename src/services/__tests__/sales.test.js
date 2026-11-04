import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockSale } from '../../test/utils';
import {
  getSales,
  getSale,
  createSale,
  getSalesSummary,
  getTodaysSales,
  voidSale,
  generateSaleNumber,
} from '../sales';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    sales: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
    },
    get: vi.fn(),
    put: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Sales Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getSales', () => {
    it('should fetch sales with default options', async () => {
      const mockSales = [
        createMockSale({ id: 1, sale_number: 'SL-001' }),
        createMockSale({ id: 2, sale_number: 'SL-002' }),
      ];
      api.sales.list.mockResolvedValue({ data: mockSales });

      const result = await getSales('branch-1');

      expect(api.sales.list).toHaveBeenCalledWith({
        start_date: undefined,
        end_date: undefined,
        status: undefined,
        limit: 100,
        offset: 0,
      });
      expect(result).toEqual(mockSales);
    });

    it('should apply date and status filters', async () => {
      api.sales.list.mockResolvedValue({ data: [] });

      await getSales('branch-1', {
        startDate: '2024-01-01',
        endDate: '2024-01-31',
        status: 'completed',
        limit: 50,
        offset: 10,
      });

      expect(api.sales.list).toHaveBeenCalledWith({
        start_date: '2024-01-01',
        end_date: '2024-01-31',
        status: 'completed',
        limit: 50,
        offset: 10,
      });
    });

    it('should return empty array on no data', async () => {
      api.sales.list.mockResolvedValue({ data: null });

      const result = await getSales('branch-1');

      expect(result).toEqual([]);
    });
  });

  describe('getSale', () => {
    it('should fetch a single sale', async () => {
      const mockSale = createMockSale();
      api.sales.get.mockResolvedValue({ data: mockSale });

      const result = await getSale(1);

      expect(api.sales.get).toHaveBeenCalledWith(1);
      expect(result).toEqual(mockSale);
    });

    it('should return null for 404 errors', async () => {
      const error = new Error('Not found');
      error.status = 404;
      api.sales.get.mockRejectedValue(error);

      const result = await getSale(999);

      expect(result).toBeNull();
    });
  });

  describe('createSale', () => {
    it('should create a sale successfully', async () => {
      const saleData = {
        saleNumber: 'SL-100',
        customerId: 1,
        subtotal: 150.0,
        discountAmount: 10.0,
        totalAmount: 140.0,
        paymentMethod: 'cash',
        isMixedPayment: false,
        amountTendered: 150.0,
        changeAmount: 10.0,
        items: [
          {
            id: 1,
            batch_number: 'B001',
            expiry_date: '2025-12-31',
            quantity: 2,
            price: 75.0,
            discount_amount: 5.0,
          },
        ],
      };

      api.sales.create.mockResolvedValue({
        data: { id: 50, sale_number: 'SL-100' },
      });

      const result = await createSale(saleData);

      expect(api.sales.create).toHaveBeenCalledWith({
        sale_number: 'SL-100',
        customer_id: 1,
        subtotal: 150.0,
        discount_amount: 10.0,
        total_amount: 140.0,
        payment_method: 'cash',
        is_mixed_payment: false,
        amount_tendered: 150.0,
        items: [
          {
            product_id: 1,
            batch_number: 'B001',
            expiry_date: '2025-12-31',
            quantity: 2,
            unit_price: 75.0,
            discount_amount: 5.0,
          },
        ],
        payments: [{ method: 'cash', amount: 140.0 }],
        idempotency_key: expect.any(String),
      });
      expect(result.id).toBe(50);
      expect(result.saleNumber).toBe('SL-100');
    });

    it('should send the caller\'s idempotency key', async () => {
      api.sales.create.mockResolvedValue({ data: { id: 53, sale_number: 'SL-103' } });

      await createSale({
        totalAmount: 20,
        paymentMethod: 'Cash',
        isMixedPayment: false,
        items: [{ id: 1, batch_number: 'B1', quantity: 1, price: 20 }],
        idempotencyKey: 'checkout-1',
      });

      expect(api.sales.create).toHaveBeenCalledWith(
        expect.objectContaining({ idempotency_key: 'checkout-1' })
      );
    });

    it('should send a double-clicked checkout only once', async () => {
      let resolveCreate;
      api.sales.create.mockReturnValue(
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
      );
      const saleData = {
        totalAmount: 20,
        paymentMethod: 'Cash',
        isMixedPayment: false,
        items: [{ id: 1, batch_number: 'B1', quantity: 1, price: 20 }],
      };

      const first = createSale(saleData);
      const second = createSale(saleData);
      resolveCreate({ data: { id: 54, sale_number: 'SL-104' } });

      expect(await first).toEqual({ id: 54, saleNumber: 'SL-104' });
      expect(await second).toEqual({ id: 54, saleNumber: 'SL-104' });
      expect(api.sales.create).toHaveBeenCalledTimes(1);
    });

    it('should handle mixed payment with splits', async () => {
      const saleData = {
        saleNumber: 'SL-101',
        subtotal: 100.0,
        discountAmount: 0,
        totalAmount: 100.0,
        paymentMethod: 'mixed',
        isMixedPayment: true,
        amountTendered: 100.0,
        changeAmount: 0,
        items: [{ id: 1, quantity: 1, price: 100.0 }],
        paymentSplits: [
          { id: 'a', method: 'cash', amount: '50' },
          { id: 'b', method: 'card', amount: 50, reference: 'AUTH-1' },
        ],
      };

      api.sales.create.mockResolvedValue({
        data: { id: 51, sale_number: 'SL-101' },
      });

      await createSale(saleData);

      expect(api.sales.create).toHaveBeenCalledWith(
        expect.objectContaining({
          is_mixed_payment: true,
          payments: [
            { method: 'cash', amount: 50, reference: null },
            { method: 'card', amount: 50, reference: 'AUTH-1' },
          ],
        })
      );
    });

    it('should handle null customer_id', async () => {
      const saleData = {
        saleNumber: 'SL-102',
        customerId: null,
        subtotal: 50.0,
        discountAmount: 0,
        totalAmount: 50.0,
        paymentMethod: 'cash',
        isMixedPayment: false,
        items: [{ id: 1, quantity: 1, price: 50.0 }],
      };

      api.sales.create.mockResolvedValue({
        data: { id: 52, sale_number: 'SL-102' },
      });

      await createSale(saleData);

      expect(api.sales.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customer_id: null,
        })
      );
    });
  });

  describe('getSalesSummary', () => {
    it('should fetch sales summary', async () => {
      const mockSummary = {
        totalSales: 100,
        totalRevenue: 5000.0,
        totalDiscount: 200.0,
        averageSale: 50.0,
        paymentBreakdown: { cash: 3000, card: 2000 },
      };
      api.get.mockResolvedValue({ data: mockSummary });

      const result = await getSalesSummary('branch-1', '2024-01-01', '2024-01-31');

      expect(api.get).toHaveBeenCalledWith('/sales/summary', {
        start_date: '2024-01-01',
        end_date: '2024-01-31',
      });
      expect(result).toEqual(mockSummary);
    });

    it('should return default summary on no data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getSalesSummary('branch-1', '2024-01-01', '2024-01-31');

      expect(result).toEqual({
        totalSales: 0,
        totalRevenue: 0,
        totalDiscount: 0,
        averageSale: 0,
        paymentBreakdown: {},
      });
    });
  });

  describe('getTodaysSales', () => {
    it('should fetch today\'s sales', async () => {
      const mockSales = [createMockSale()];
      api.sales.list.mockResolvedValue({ data: mockSales });

      const result = await getTodaysSales('branch-1');

      expect(api.sales.list).toHaveBeenCalled();
      expect(result).toEqual(mockSales);
    });
  });

  describe('voidSale', () => {
    it('should void a sale successfully', async () => {
      api.put.mockResolvedValue({});

      const result = await voidSale(1, 'user-1', 'branch-1', 'org-1', 'Customer request');

      expect(api.put).toHaveBeenCalledWith('/sales/1/void', {
        reason: 'Customer request',
      });
      expect(result).toBe(true);
    });

    it('should propagate void errors', async () => {
      api.put.mockRejectedValue(new Error('Cannot void'));

      await expect(
        voidSale(1, 'user-1', 'branch-1', 'org-1', 'reason')
      ).rejects.toThrow('Cannot void');
    });
  });

  describe('generateSaleNumber', () => {
    it('should generate sale number from API', async () => {
      api.get.mockResolvedValue({ data: { sale_number: 'SL-0001' } });

      const result = await generateSaleNumber('branch-1');

      expect(api.get).toHaveBeenCalledWith('/sales/next-number');
      expect(result).toBe('SL-0001');
    });

    it('should generate fallback number on API error', async () => {
      api.get.mockRejectedValue(new Error('Network error'));

      const result = await generateSaleNumber('branch-1');

      expect(result).toMatch(/^SL-\d+$/);
    });

    it('should generate fallback number if API returns no data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await generateSaleNumber('branch-1');

      expect(result).toMatch(/^SL-\d+$/);
    });
  });
});
