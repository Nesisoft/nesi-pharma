import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  GRN_STATUS,
  GRN_STATUS_LABELS,
  GRN_STATUS_COLORS,
  generateGRNNumber,
  createGoodsReceiptDraft,
  postGoodsReceipt,
  quickReceive,
  getGoodsReceipts,
  getGoodsReceipt,
  updateGoodsReceiptDraft,
  cancelGoodsReceiptDraft,
  getGRNStatistics,
  getVarianceReport,
} from '../goodsReceiving';

// Mock the api client
vi.mock('../../api/client', () => ({
  api: {
    goodsReceipts: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    get: vi.fn(),
    put: vi.fn(),
  },
}));

import { api } from '../../api/client';

describe('Goods Receiving Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Constants', () => {
    it('defines GRN status constants', () => {
      expect(GRN_STATUS.DRAFT).toBe('draft');
      expect(GRN_STATUS.POSTED).toBe('posted');
      expect(GRN_STATUS.CANCELLED).toBe('cancelled');
    });

    it('has labels for all statuses', () => {
      expect(GRN_STATUS_LABELS[GRN_STATUS.DRAFT]).toBe('Draft');
      expect(GRN_STATUS_LABELS[GRN_STATUS.POSTED]).toBe('Posted');
      expect(GRN_STATUS_LABELS[GRN_STATUS.CANCELLED]).toBe('Cancelled');
    });

    it('has colors for all statuses', () => {
      expect(GRN_STATUS_COLORS[GRN_STATUS.DRAFT]).toBe('warning');
      expect(GRN_STATUS_COLORS[GRN_STATUS.POSTED]).toBe('success');
      expect(GRN_STATUS_COLORS[GRN_STATUS.CANCELLED]).toBe('danger');
    });
  });

  describe('generateGRNNumber', () => {
    it('returns GRN number from API', async () => {
      api.get.mockResolvedValue({ data: { grn_number: 'GRN-0001' } });

      const result = await generateGRNNumber('org-1');

      expect(result).toBe('GRN-0001');
    });

    it('returns fallback number on API error', async () => {
      api.get.mockRejectedValue(new Error('Network error'));

      const result = await generateGRNNumber('org-1');

      expect(result).toMatch(/^GRN-\d+$/);
    });
  });

  describe('createGoodsReceiptDraft', () => {
    const validGrnData = {
      organizationId: 'org-1',
      supplierId: 'supplier-1',
      poId: 'po-1',
      receivedDate: '2024-01-15',
      invoiceNumber: 'INV-001',
      notes: 'Test receipt',
    };

    const validItems = [
      {
        product_id: 1,
        batch_number: 'BATCH001',
        expiry_date: '2025-12-31',
        quantity: 100,
        unit_cost: 10.0,
        selling_price: 15.0,
      },
    ];

    it('creates draft successfully', async () => {
      api.goodsReceipts.create.mockResolvedValue({
        data: { id: 1, grn_number: 'GRN-0001' },
      });

      const result = await createGoodsReceiptDraft(validGrnData, validItems, 'user-1', 'branch-1');

      expect(api.goodsReceipts.create).toHaveBeenCalledWith(expect.objectContaining({
        supplier_id: 'supplier-1',
        po_id: 'po-1',
        received_date: '2024-01-15',
        invoice_number: 'INV-001',
      }));
      expect(result.id).toBe(1);
      expect(result.grn_number).toBe('GRN-0001');
    });

    it('throws error when supplier is missing', async () => {
      await expect(
        createGoodsReceiptDraft({ ...validGrnData, supplierId: null }, validItems, 'user-1', 'branch-1')
      ).rejects.toThrow('Supplier is required');
    });

    it('throws error when items are empty', async () => {
      await expect(
        createGoodsReceiptDraft(validGrnData, [], 'user-1', 'branch-1')
      ).rejects.toThrow('At least one item is required');
    });
  });

  describe('postGoodsReceipt', () => {
    it('posts receipt successfully', async () => {
      api.put.mockResolvedValue({ data: { id: 1, status: 'posted' } });

      const result = await postGoodsReceipt(1, 'user-1', 'branch-1');

      expect(api.put).toHaveBeenCalledWith('/goods-receipts/1/post');
      expect(result.status).toBe('posted');
    });
  });

  describe('quickReceive', () => {
    it('creates and posts in one operation', async () => {
      api.goodsReceipts.create.mockResolvedValue({
        data: { id: 1, grn_number: 'GRN-0001' },
      });
      api.put.mockResolvedValue({ data: { id: 1, status: 'posted' } });

      const result = await quickReceive(
        { supplierId: 'supplier-1' },
        [{ product_id: 1, batch_number: 'B001', quantity: 10, unit_cost: 5, selling_price: 10 }],
        'user-1',
        'branch-1'
      );

      expect(api.goodsReceipts.create).toHaveBeenCalled();
      expect(api.put).toHaveBeenCalled();
      expect(result.status).toBe('posted');
    });
  });

  describe('getGoodsReceipts', () => {
    it('fetches receipts with filters', async () => {
      const receipts = [{ id: 1 }, { id: 2 }];
      api.goodsReceipts.list.mockResolvedValue({ data: receipts });

      const result = await getGoodsReceipts('org-1', {
        supplierId: 'supplier-1',
        status: 'posted',
      });

      expect(api.goodsReceipts.list).toHaveBeenCalledWith(expect.objectContaining({
        supplier_id: 'supplier-1',
        status: 'posted',
      }));
      expect(result).toEqual(receipts);
    });

    it('returns empty array on null data', async () => {
      api.goodsReceipts.list.mockResolvedValue({ data: null });

      const result = await getGoodsReceipts('org-1');
      expect(result).toEqual([]);
    });
  });

  describe('getGoodsReceipt', () => {
    it('fetches single receipt', async () => {
      api.goodsReceipts.get.mockResolvedValue({
        data: { id: 1, grn_number: 'GRN-0001' },
      });

      const result = await getGoodsReceipt(1);

      expect(result.grn_number).toBe('GRN-0001');
    });

    it('throws error for 404', async () => {
      const error = new Error('Not found');
      error.status = 404;
      api.goodsReceipts.get.mockRejectedValue(error);

      await expect(getGoodsReceipt(999)).rejects.toThrow('Goods receipt not found');
    });
  });

  describe('updateGoodsReceiptDraft', () => {
    it('updates draft successfully', async () => {
      api.goodsReceipts.update.mockResolvedValue({
        data: { id: 1, supplier_id: 'new-supplier' },
      });

      const result = await updateGoodsReceiptDraft(
        1,
        { supplierId: 'new-supplier' },
        null,
        'user-1',
        'branch-1'
      );

      expect(api.goodsReceipts.update).toHaveBeenCalledWith(1, expect.objectContaining({
        supplier_id: 'new-supplier',
      }));
      expect(result.supplier_id).toBe('new-supplier');
    });
  });

  describe('cancelGoodsReceiptDraft', () => {
    it('cancels draft with reason', async () => {
      api.put.mockResolvedValue({ data: { id: 1, status: 'cancelled' } });

      const result = await cancelGoodsReceiptDraft(1, 'Wrong supplier', 'user-1', 'branch-1');

      expect(api.put).toHaveBeenCalledWith('/goods-receipts/1/cancel', {
        reason: 'Wrong supplier',
      });
      expect(result.status).toBe('cancelled');
    });
  });

  describe('getGRNStatistics', () => {
    it('returns statistics', async () => {
      api.get.mockResolvedValue({
        data: {
          totalReceipts: 100,
          draftReceipts: 5,
          postedReceipts: 90,
          totalValue: 50000,
        },
      });

      const result = await getGRNStatistics('org-1', 'branch-1', 'month');

      expect(result.totalReceipts).toBe(100);
      expect(result.postedReceipts).toBe(90);
    });

    it('returns defaults on null data', async () => {
      api.get.mockResolvedValue({ data: null });

      const result = await getGRNStatistics('org-1', 'branch-1');

      expect(result.totalReceipts).toBe(0);
      expect(result.totalValue).toBe(0);
    });
  });

  describe('getVarianceReport', () => {
    it('fetches variance report', async () => {
      const report = [{ product_id: 1, ordered: 100, received: 95, variance: -5 }];
      api.get.mockResolvedValue({ data: report });

      const result = await getVarianceReport('org-1', {
        startDate: '2024-01-01',
        endDate: '2024-01-31',
      });

      expect(api.get).toHaveBeenCalledWith('/goods-receipts/variance-report', expect.objectContaining({
        start_date: '2024-01-01',
        end_date: '2024-01-31',
      }));
      expect(result).toEqual(report);
    });
  });
});
