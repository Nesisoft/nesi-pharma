import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  REFUND_REASONS,
  REFUND_REASON_LABELS,
  refundCashPaidOut,
  getSaleForRefund,
  processRefund,
  previewRefund,
  getReturns,
  getReturn,
  getReturnDetails,
  getReturnsSummary,
  getSaleReturns,
} from '../returns';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    sales: {
      get: vi.fn(),
    },
    returns: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      preview: vi.fn(),
    },
    get: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Returns Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Constants', () => {
    it('defines refund reason constants', () => {
      expect(REFUND_REASONS.DAMAGED_PRODUCT).toBe('damaged_product');
      expect(REFUND_REASONS.WRONG_PRODUCT).toBe('wrong_product');
      expect(REFUND_REASONS.EXPIRED_PRODUCT).toBe('expired_product');
      expect(REFUND_REASONS.CUSTOMER_REQUEST).toBe('customer_request');
      expect(REFUND_REASONS.OTHER).toBe('other');
    });

    it('has labels for all reasons', () => {
      expect(REFUND_REASON_LABELS[REFUND_REASONS.DAMAGED_PRODUCT]).toBe('Damaged Product');
      expect(REFUND_REASON_LABELS[REFUND_REASONS.WRONG_PRODUCT]).toBe('Wrong Product Dispensed');
      expect(REFUND_REASON_LABELS[REFUND_REASONS.CUSTOMER_REQUEST]).toBe('Customer Request');
    });
  });

  describe('refundCashPaidOut (the rule cash-up uses)', () => {
    const cashSale = { totalAmount: 30, cashPaid: 30, refundedSoFar: 0 };
    const cardSale = { totalAmount: 30, cashPaid: 0, refundedSoFar: 0 };
    // 1.00 in cash, 2.00 by card
    const splitSale = { totalAmount: 3, cashPaid: 1, refundedSoFar: 0 };

    it('pays all of a cash refund in cash, whatever the sale was paid with', () => {
      expect(refundCashPaidOut({ method: 'cash', amount: 30, sale: cardSale })).toBe(30);
      expect(refundCashPaidOut({ method: 'cash', amount: 12.5 })).toBe(12.5);
    });

    it('pays nothing in cash for store credit', () => {
      expect(refundCashPaidOut({ method: 'store_credit', amount: 30, sale: cashSale })).toBe(0);
    });

    it("pays the sale's cash share for the original method", () => {
      expect(refundCashPaidOut({ method: 'original_method', amount: 30, sale: cashSale })).toBe(30);
      expect(refundCashPaidOut({ method: 'original_method', amount: 30, sale: cardSale })).toBe(0);
    });

    it('adds up to the cash of a split sale refunded in three goes, not 0.99', () => {
      const shares = [0, 1, 2].map((refunds) =>
        refundCashPaidOut({ method: 'original_method', amount: 1, sale: { ...splitSale, refundedSoFar: refunds } })
      );
      expect(shares).toEqual([0.33, 0.34, 0.33]);
    });

    it("counts nothing for the original method while the sale's cash is unknown", () => {
      expect(refundCashPaidOut({ method: 'original_method', amount: 30 })).toBe(0);
    });
  });

  describe('getSaleForRefund', () => {
    it('fetches and processes sale for refund', async () => {
      const sale = {
        id: 1,
        status: 'completed',
        total_amount: 100,
        items: [
          { id: 1, quantity: 10, quantity_refunded: 2, unit_price: 5 },
          { id: 2, quantity: 5, quantity_refunded: 0, unit_price: 10 },
        ],
      };
      api.sales.get.mockResolvedValue({ data: sale });

      const result = await getSaleForRefund(1);

      expect(result.items).toHaveLength(2);
      expect(result.items[0].max_returnable).toBe(8);
      expect(result.items[1].max_returnable).toBe(5);
    });

    it('throws error for already refunded sales', async () => {
      api.sales.get.mockResolvedValue({
        data: { id: 1, status: 'refunded', items: [] },
      });

      await expect(getSaleForRefund(1)).rejects.toThrow(
        'This sale has already been fully refunded'
      );
    });

    it('filters out fully refunded items', async () => {
      const sale = {
        id: 1,
        status: 'completed',
        items: [
          { id: 1, quantity: 10, quantity_refunded: 10, unit_price: 5 },
          { id: 2, quantity: 5, quantity_refunded: 2, unit_price: 10 },
        ],
      };
      api.sales.get.mockResolvedValue({ data: sale });

      const result = await getSaleForRefund(1);

      expect(result.items).toHaveLength(1);
      expect(result.items[0].id).toBe(2);
    });
  });

  describe('processRefund', () => {
    it('processes refund successfully', async () => {
      api.returns.create.mockResolvedValue({
        data: {
          id: 1,
          total_refund_amount: 50,
          is_full_refund: false,
          items: [{ sale_item_id: 1, quantity_returned: 5 }],
        },
      });

      const result = await processRefund({
        saleId: 1,
        items: [{ saleItemId: 1, quantityToReturn: 5, restoreInventory: true }],
        reason: 'damaged_product',
        notes: 'Package damaged',
        refundMethod: 'cash',
      });

      expect(api.returns.create).toHaveBeenCalledWith({
        sale_id: 1,
        return_reason: 'damaged_product',
        refund_method: 'cash',
        notes: 'Package damaged',
        items: [{ sale_item_id: 1, quantity_returned: 5, restore_inventory: true }],
      });
      expect(result.totalRefundAmount).toBe(50);
      expect(result.isFullRefund).toBe(false);
      // No till was open: the refund is in no cash-up
      expect(result.cashSessionId).toBeNull();
    });

    it('passes on the till the refund was paid from', async () => {
      api.returns.create.mockResolvedValue({ data: { id: 2, total_refund_amount: 5, cash_session_id: 'till-1', items: [] } });

      const result = await processRefund({
        saleId: 1,
        items: [{ saleItemId: 1, quantityToReturn: 1 }],
        reason: 'customer_request',
      });

      expect(result.cashSessionId).toBe('till-1');
    });

    it('throws error when sale ID missing', async () => {
      await expect(
        processRefund({ items: [], reason: 'test' })
      ).rejects.toThrow('Sale ID is required');
    });

    it('throws error when items empty', async () => {
      await expect(
        processRefund({ saleId: 1, items: [], reason: 'test' })
      ).rejects.toThrow('No items selected for refund');
    });

    it('throws error when reason missing', async () => {
      await expect(
        processRefund({ saleId: 1, items: [{ id: 1 }], reason: '' })
      ).rejects.toThrow('Refund reason is required');
    });
  });

  describe('previewRefund', () => {
    it('asks the server for the amounts and adds up a line sent twice', async () => {
      api.returns.preview.mockResolvedValue({
        success: true,
        data: {
          total_refund_amount: 18.3,
          is_full_refund: false,
          items: [
            { sale_item_id: 'a', quantity_returned: 1, refund_amount: 9.1 },
            { sale_item_id: 'a', quantity_returned: 1, refund_amount: 9.2 },
          ],
        },
      });

      const preview = await previewRefund({ saleId: 's1', items: [{ saleItemId: 'a', quantityToReturn: 2 }] });

      expect(api.returns.preview).toHaveBeenCalledWith({ sale_id: 's1', items: [{ sale_item_id: 'a', quantity_returned: 2 }] });
      expect(preview).toEqual({ totalRefundAmount: 18.3, isFullRefund: false, lineAmounts: { a: 18.3 }, needsApproval: false });
    });

    it('passes the server error on', async () => {
      api.returns.preview.mockRejectedValue(new Error('Sale not found'));
      await expect(previewRefund({ saleId: 'x', items: [{ saleItemId: 'a', quantityToReturn: 1 }] })).rejects.toThrow('Sale not found');
    });
  });

  describe('getReturns', () => {
    it('fetches returns with filters', async () => {
      const returns = [{ id: 1 }, { id: 2 }];
      api.returns.list.mockResolvedValue({ data: returns });

      const result = await getReturns('branch-1', {
        startDate: '2024-01-01',
        endDate: '2024-01-31',
      });

      expect(api.returns.list).toHaveBeenCalledWith(expect.objectContaining({
        start_date: '2024-01-01',
        end_date: '2024-01-31',
      }));
      expect(result).toEqual(returns);
    });

    it('returns empty array on null data', async () => {
      api.returns.list.mockResolvedValue({ data: null });

      const result = await getReturns('branch-1');
      expect(result).toEqual([]);
    });
  });

  describe('getReturn', () => {
    it('fetches single return', async () => {
      api.returns.get.mockResolvedValue({ data: { id: 1, return_reason: 'damaged' } });

      const result = await getReturn(1);

      expect(result.return_reason).toBe('damaged');
    });

    it('returns null for 404 errors', async () => {
      const error = new Error('Not found');
      error.status = 404;
      api.returns.get.mockRejectedValue(error);

      const result = await getReturn(999);
      expect(result).toBeNull();
    });
  });

  describe('getReturnDetails', () => {
    it('fetches return with full details', async () => {
      api.returns.get.mockResolvedValue({
        data: { id: 1, items: [{ id: 1, quantity_returned: 5 }] },
      });

      const result = await getReturnDetails(1);

      expect(result.items).toHaveLength(1);
    });
  });

  describe('getReturnsSummary', () => {
    it('fetches returns summary', async () => {
      api.get.mockResolvedValue({
        data: {
          totalReturns: 50,
          totalRefundAmount: 5000,
          reasonBreakdown: { damaged_product: 20, customer_request: 30 },
        },
      });

      const result = await getReturnsSummary('branch-1', 'today');

      expect(api.get).toHaveBeenCalledWith('/returns/summary', { period: 'today' });
      expect(result.totalReturns).toBe(50);
    });

    it('returns default summary on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getReturnsSummary('branch-1');

      expect(result.totalReturns).toBe(0);
      expect(result.totalRefundAmount).toBe(0);
    });
  });

  describe('getSaleReturns', () => {
    it('fetches returns for a sale', async () => {
      const returns = [{ id: 1, total_refund_amount: 25 }];
      api.get.mockResolvedValue({ data: returns });

      const result = await getSaleReturns(1);

      expect(api.get).toHaveBeenCalledWith('/sales/1/returns');
      expect(result).toEqual(returns);
    });

    it('returns empty array on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getSaleReturns(1);
      expect(result).toEqual([]);
    });
  });
});
