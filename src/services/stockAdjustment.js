/**
 * Stock Adjustment Service - API-Only Mode
 *
 * All stock adjustment operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

// Adjustment reason codes
export const ADJUSTMENT_REASONS = {
  DAMAGED: 'damaged',
  EXPIRED: 'expired',
  LOST: 'lost',
  STOLEN: 'stolen',
  COUNT_VARIANCE: 'count_variance',
  OVERSTOCK_CORRECTION: 'overstock_correction',
  TRANSFER_OUT: 'transfer_out',
  TRANSFER_IN: 'transfer_in',
  SAMPLE: 'sample',
  OTHER: 'other',
};

export const ADJUSTMENT_REASON_LABELS = {
  [ADJUSTMENT_REASONS.DAMAGED]: 'Damaged/Broken',
  [ADJUSTMENT_REASONS.EXPIRED]: 'Expired',
  [ADJUSTMENT_REASONS.LOST]: 'Lost/Missing',
  [ADJUSTMENT_REASONS.STOLEN]: 'Stolen',
  [ADJUSTMENT_REASONS.COUNT_VARIANCE]: 'Stock Count Variance',
  [ADJUSTMENT_REASONS.OVERSTOCK_CORRECTION]: 'Overstock Correction',
  [ADJUSTMENT_REASONS.TRANSFER_OUT]: 'Transfer Out (to another branch)',
  [ADJUSTMENT_REASONS.TRANSFER_IN]: 'Transfer In (from another branch)',
  [ADJUSTMENT_REASONS.SAMPLE]: 'Sample/Promotional',
  [ADJUSTMENT_REASONS.OTHER]: 'Other',
};

export const REASON_DIRECTION = {
  [ADJUSTMENT_REASONS.DAMAGED]: 'decrease',
  [ADJUSTMENT_REASONS.EXPIRED]: 'decrease',
  [ADJUSTMENT_REASONS.LOST]: 'decrease',
  [ADJUSTMENT_REASONS.STOLEN]: 'decrease',
  [ADJUSTMENT_REASONS.COUNT_VARIANCE]: 'both',
  [ADJUSTMENT_REASONS.OVERSTOCK_CORRECTION]: 'both',
  [ADJUSTMENT_REASONS.TRANSFER_OUT]: 'decrease',
  [ADJUSTMENT_REASONS.TRANSFER_IN]: 'increase',
  [ADJUSTMENT_REASONS.SAMPLE]: 'decrease',
  [ADJUSTMENT_REASONS.OTHER]: 'both',
};

/**
 * Get inventory batch details
 */
export const getInventoryBatch = async (inventoryId) => {
  try {
    const response = await api.get(`/inventory/${inventoryId}`);
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      throw new Error('Inventory batch not found');
    }
    console.error('Error getting inventory batch:', error);
    throw error;
  }
};

/**
 * Process stock adjustment
 */
export const processAdjustment = async (adjustmentData) => {
  try {
    const {
      inventoryId,
      branchId,
      userId,
      adjustmentType,
      quantity,
      reason,
      notes,
      referenceNumber,
    } = adjustmentData;

    if (!inventoryId) throw new Error('Inventory batch ID is required');
    if (!adjustmentType) throw new Error('Adjustment type is required');
    if (!quantity || quantity <= 0) throw new Error('Quantity must be greater than 0');
    if (!reason) throw new Error('Adjustment reason is required');

    const response = await api.post('/stock-adjustments', {
      inventory_id: inventoryId,
      adjustment_type: adjustmentType,
      quantity,
      reason,
      notes: notes?.trim() || null,
      reference_number: referenceNumber || null,
    });

    return response.data;
  } catch (error) {
    console.error('Error processing adjustment:', error);
    throw error;
  }
};

/**
 * Get adjustment history for a branch
 */
export const getAdjustmentHistory = async (branchId, options = {}) => {
  try {
    const { startDate, endDate, productId, limit = 100 } = options;

    const response = await api.get('/stock-adjustments', {
      branch_id: branchId,
      start_date: startDate,
      end_date: endDate,
      product_id: productId,
      limit,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting adjustment history:', error);
    throw error;
  }
};

/**
 * Get adjustment summary stats
 */
export const getAdjustmentStats = async (branchId, period = 'month') => {
  try {
    const response = await api.get('/stock-adjustments/stats', {
      branch_id: branchId,
      period,
    });

    return response.data || {
      totalAdjustments: 0,
      totalIncreased: 0,
      totalDecreased: 0,
      netChange: 0,
      reasonBreakdown: {},
    };
  } catch (error) {
    console.error('Error getting adjustment stats:', error);
    throw error;
  }
};

export default {
  ADJUSTMENT_REASONS,
  ADJUSTMENT_REASON_LABELS,
  REASON_DIRECTION,
  getInventoryBatch,
  processAdjustment,
  getAdjustmentHistory,
  getAdjustmentStats,
};
