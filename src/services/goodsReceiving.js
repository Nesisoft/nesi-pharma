/**
 * Goods Receiving Service - API-Only Mode
 *
 * All goods receipt operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

// GRN Status constants
export const GRN_STATUS = {
  DRAFT: 'draft',
  POSTED: 'posted',
  CANCELLED: 'cancelled',
};

export const GRN_STATUS_LABELS = {
  [GRN_STATUS.DRAFT]: 'Draft',
  [GRN_STATUS.POSTED]: 'Posted',
  [GRN_STATUS.CANCELLED]: 'Cancelled',
};

export const GRN_STATUS_COLORS = {
  [GRN_STATUS.DRAFT]: 'warning',
  [GRN_STATUS.POSTED]: 'success',
  [GRN_STATUS.CANCELLED]: 'danger',
};

/**
 * Generate GRN number
 */
export const generateGRNNumber = async (organizationId) => {
  try {
    const response = await api.get('/goods-receipts/next-number');
    return response.data?.grn_number || `GRN-${Date.now()}`;
  } catch (error) {
    console.error('Error generating GRN number:', error);
    return `GRN-${Date.now()}`;
  }
};

/**
 * Create a draft Goods Receipt
 */
export const createGoodsReceiptDraft = async (grnData, items, userId, branchId) => {
  try {
    const { organizationId, supplierId, poId, receivedDate, invoiceNumber, notes } = grnData;

    if (!supplierId) throw new Error('Supplier is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');

    const response = await api.goodsReceipts.create({
      supplier_id: supplierId,
      po_id: poId || null,
      received_date: receivedDate || new Date().toISOString().split('T')[0],
      invoice_number: invoiceNumber?.trim() || null,
      notes: notes?.trim() || null,
      items: items.map(item => ({
        product_id: item.product_id,
        po_item_id: item.po_item_id || null,
        batch_number: item.batch_number.trim(),
        expiry_date: item.expiry_date || null,
        received_quantity: item.quantity,
        unit_cost: item.unit_cost,
        selling_price: item.selling_price,
      })),
    });

    return { id: response.data.id, grn_number: response.data.grn_number };
  } catch (error) {
    console.error('Error creating goods receipt draft:', error);
    throw error;
  }
};

/**
 * Post Goods Receipt (updates inventory)
 */
export const postGoodsReceipt = async (grnId, userId, branchId) => {
  try {
    const response = await api.put(`/goods-receipts/${grnId}/post`);
    return response.data;
  } catch (error) {
    console.error('Error posting goods receipt:', error);
    throw error;
  }
};

/**
 * Quick receive (create and post in one step)
 */
export const quickReceive = async (receiveData, items, userId, branchId) => {
  try {
    const draft = await createGoodsReceiptDraft(receiveData, items, userId, branchId);
    return await postGoodsReceipt(draft.id, userId, branchId);
  } catch (error) {
    console.error('Error in quick receive:', error);
    throw error;
  }
};

/**
 * Get all goods receipts for an organization
 */
export const getGoodsReceipts = async (organizationId, options = {}) => {
  try {
    const { branchId, supplierId, poId, status, startDate, endDate, searchTerm } = options;

    const response = await api.goodsReceipts.list({
      branch_id: branchId,
      supplier_id: supplierId,
      po_id: poId,
      status,
      start_date: startDate,
      end_date: endDate,
      search: searchTerm,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting goods receipts:', error);
    throw error;
  }
};

/**
 * Get a single goods receipt with full details
 */
export const getGoodsReceipt = async (grnId) => {
  try {
    const response = await api.goodsReceipts.get(grnId);
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      throw new Error('Goods receipt not found');
    }
    console.error('Error getting goods receipt:', error);
    throw error;
  }
};

/**
 * Update draft goods receipt
 */
export const updateGoodsReceiptDraft = async (grnId, updates, items, userId, branchId) => {
  try {
    const response = await api.goodsReceipts.update(grnId, {
      supplier_id: updates.supplierId,
      po_id: updates.poId,
      received_date: updates.receivedDate,
      invoice_number: updates.invoiceNumber?.trim() || null,
      notes: updates.notes?.trim() || null,
      items: items ? items.map(item => ({
        product_id: item.product_id,
        po_item_id: item.po_item_id || null,
        batch_number: item.batch_number.trim(),
        expiry_date: item.expiry_date || null,
        received_quantity: item.quantity,
        unit_cost: item.unit_cost,
        selling_price: item.selling_price,
      })) : undefined,
    });

    return response.data;
  } catch (error) {
    console.error('Error updating goods receipt draft:', error);
    throw error;
  }
};

/**
 * Cancel draft goods receipt
 */
export const cancelGoodsReceiptDraft = async (grnId, reason, userId, branchId) => {
  try {
    const response = await api.put(`/goods-receipts/${grnId}/cancel`, {
      reason: reason?.trim() || null,
    });
    return response.data;
  } catch (error) {
    console.error('Error cancelling goods receipt draft:', error);
    throw error;
  }
};

/**
 * Get goods receipts for a specific PO
 */
export const getGoodsReceiptsForPO = async (poId) => {
  try {
    const response = await api.get(`/purchase-orders/${poId}/goods-receipts`);
    return response.data || [];
  } catch (error) {
    console.error('Error getting goods receipts for PO:', error);
    throw error;
  }
};

/**
 * Get GRN statistics
 */
export const getGRNStatistics = async (organizationId, branchId, period = 'month') => {
  try {
    const response = await api.get('/goods-receipts/statistics', {
      branch_id: branchId,
      period,
    });
    return response.data || {
      totalReceipts: 0,
      draftReceipts: 0,
      postedReceipts: 0,
      cancelledReceipts: 0,
      totalValue: 0,
      linkedToPO: 0,
      directReceived: 0,
    };
  } catch (error) {
    console.error('Error getting GRN statistics:', error);
    throw error;
  }
};

/**
 * Get variance report (ordered vs received)
 */
export const getVarianceReport = async (organizationId, options = {}) => {
  try {
    const { startDate, endDate, supplierId } = options;

    const response = await api.get('/goods-receipts/variance-report', {
      start_date: startDate,
      end_date: endDate,
      supplier_id: supplierId,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting variance report:', error);
    throw error;
  }
};

export default {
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
  getGoodsReceiptsForPO,
  getGRNStatistics,
  getVarianceReport,
};
