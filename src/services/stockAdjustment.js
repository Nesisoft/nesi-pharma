import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Stock Adjustment Service
 * Handles inventory adjustments for damage, loss, count variances, etc.
 */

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

// Get whether reason typically increases or decreases stock
export const REASON_DIRECTION = {
  [ADJUSTMENT_REASONS.DAMAGED]: 'decrease',
  [ADJUSTMENT_REASONS.EXPIRED]: 'decrease',
  [ADJUSTMENT_REASONS.LOST]: 'decrease',
  [ADJUSTMENT_REASONS.STOLEN]: 'decrease',
  [ADJUSTMENT_REASONS.COUNT_VARIANCE]: 'both', // Can be + or -
  [ADJUSTMENT_REASONS.OVERSTOCK_CORRECTION]: 'both',
  [ADJUSTMENT_REASONS.TRANSFER_OUT]: 'decrease',
  [ADJUSTMENT_REASONS.TRANSFER_IN]: 'increase',
  [ADJUSTMENT_REASONS.SAMPLE]: 'decrease',
  [ADJUSTMENT_REASONS.OTHER]: 'both',
};

// Get inventory batch details
export const getInventoryBatch = async (inventoryId) => {
  try {
    const inventory = await db.inventory.get(inventoryId);
    if (!inventory) {
      throw new Error('Inventory batch not found');
    }

    const product = await db.products.get(inventory.product_id);

    return {
      ...inventory,
      product_name: product?.name || 'Unknown Product',
      product_generic: product?.generic_name || '',
    };
  } catch (error) {
    console.error('Error getting inventory batch:', error);
    throw error;
  }
};

// Process stock adjustment
export const processAdjustment = async (adjustmentData) => {
  try {
    const {
      inventoryId,
      branchId,
      userId,
      adjustmentType, // 'increase' or 'decrease'
      quantity,
      reason,
      notes,
      referenceNumber, // Optional reference (e.g., count sheet number)
    } = adjustmentData;

    // Validation
    if (!inventoryId) throw new Error('Inventory batch ID is required');
    if (!adjustmentType) throw new Error('Adjustment type is required');
    if (!quantity || quantity <= 0) throw new Error('Quantity must be greater than 0');
    if (!reason) throw new Error('Adjustment reason is required');

    // Get current inventory
    const inventory = await db.inventory.get(inventoryId);
    if (!inventory) {
      throw new Error('Inventory batch not found');
    }

    const previousQuantity = inventory.quantity_in_stock;
    let newQuantity;

    if (adjustmentType === 'increase') {
      newQuantity = previousQuantity + quantity;
    } else if (adjustmentType === 'decrease') {
      newQuantity = previousQuantity - quantity;
      if (newQuantity < 0) {
        throw new Error(`Cannot reduce stock below 0. Current stock: ${previousQuantity}`);
      }
    } else {
      throw new Error('Invalid adjustment type. Must be "increase" or "decrease"');
    }

    // Update inventory
    await db.inventory.update(inventoryId, {
      quantity_in_stock: newQuantity,
      updated_at: now(),
    });

    // Create stock movement record
    const movementId = generateId();
    await db.stock_movements.add({
      id: movementId,
      branch_id: branchId,
      product_id: inventory.product_id,
      batch_number: inventory.batch_number,
      movement_type: adjustmentType === 'increase' ? 'in' : 'out',
      quantity: quantity,
      previous_quantity: previousQuantity,
      new_quantity: newQuantity,
      reference_type: 'adjustment',
      reference_number: referenceNumber || null,
      reason: ADJUSTMENT_REASON_LABELS[reason] || reason,
      reason_code: reason,
      notes: notes?.trim() || null,
      created_at: now(),
      created_by: userId,
    });

    // Get product name for return
    const product = await db.products.get(inventory.product_id);

    // Log stock adjustment
    await logAuditEvent({
      organizationId: inventory.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.STOCK_ADJUSTMENT,
      entityId: movementId,
      action: ACTION_TYPES.ADJUST,
      description: `Stock ${adjustmentType}: ${product?.name || 'Unknown'} - ${quantity} units (${ADJUSTMENT_REASON_LABELS[reason] || reason})`,
      oldValues: {
        quantity: previousQuantity,
      },
      newValues: {
        quantity: newQuantity,
      },
      metadata: {
        productId: inventory.product_id,
        productName: product?.name,
        batchNumber: inventory.batch_number,
        adjustmentType,
        quantity,
        reason: ADJUSTMENT_REASON_LABELS[reason] || reason,
        reasonCode: reason,
        referenceNumber,
        notes,
      },
    });

    return {
      success: true,
      movementId,
      productName: product?.name || 'Unknown',
      batchNumber: inventory.batch_number,
      previousQuantity,
      newQuantity,
      adjustedBy: quantity,
      adjustmentType,
    };
  } catch (error) {
    console.error('Error processing adjustment:', error);
    throw error;
  }
};

// Get adjustment history for a branch
export const getAdjustmentHistory = async (branchId, options = {}) => {
  try {
    const { startDate, endDate, productId, limit = 100 } = options;

    let movements = await db.stock_movements
      .where('branch_id')
      .equals(branchId)
      .filter(m => m.reference_type === 'adjustment')
      .toArray();

    // Filter by date range
    if (startDate) {
      movements = movements.filter(m => new Date(m.created_at) >= new Date(startDate));
    }
    if (endDate) {
      movements = movements.filter(m => new Date(m.created_at) <= new Date(endDate));
    }

    // Filter by product
    if (productId) {
      movements = movements.filter(m => m.product_id === productId);
    }

    // Sort by date descending
    movements.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Apply limit
    movements = movements.slice(0, limit);

    // Enrich with product info and user info
    const enrichedMovements = await Promise.all(
      movements.map(async (movement) => {
        const product = await db.products.get(movement.product_id);
        const user = await db.users.get(movement.created_by);

        return {
          ...movement,
          product_name: product?.name || 'Unknown Product',
          created_by_name: user?.full_name || user?.username || 'Unknown',
        };
      })
    );

    return enrichedMovements;
  } catch (error) {
    console.error('Error getting adjustment history:', error);
    throw error;
  }
};

// Get adjustment summary stats
export const getAdjustmentStats = async (branchId, period = 'month') => {
  try {
    let movements = await db.stock_movements
      .where('branch_id')
      .equals(branchId)
      .filter(m => m.reference_type === 'adjustment')
      .toArray();

    // Filter by period
    const now_date = new Date();
    let startDate;

    switch (period) {
      case 'today':
        startDate = new Date(now_date.setHours(0, 0, 0, 0));
        break;
      case 'week':
        startDate = new Date(now_date.setDate(now_date.getDate() - 7));
        break;
      case 'month':
        startDate = new Date(now_date.setMonth(now_date.getMonth() - 1));
        break;
      default:
        startDate = null;
    }

    if (startDate) {
      movements = movements.filter(m => new Date(m.created_at) >= startDate);
    }

    const totalAdjustments = movements.length;
    const increases = movements.filter(m => m.movement_type === 'in');
    const decreases = movements.filter(m => m.movement_type === 'out');

    const totalIncreased = increases.reduce((sum, m) => sum + m.quantity, 0);
    const totalDecreased = decreases.reduce((sum, m) => sum + m.quantity, 0);

    // Group by reason
    const reasonBreakdown = {};
    for (const movement of movements) {
      const reason = movement.reason_code || 'other';
      if (!reasonBreakdown[reason]) {
        reasonBreakdown[reason] = { count: 0, quantity: 0 };
      }
      reasonBreakdown[reason].count++;
      reasonBreakdown[reason].quantity += movement.quantity;
    }

    return {
      totalAdjustments,
      totalIncreased,
      totalDecreased,
      netChange: totalIncreased - totalDecreased,
      reasonBreakdown,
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
