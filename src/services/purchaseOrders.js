import db, { generateId, now } from './database/db';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Purchase Orders Service
 * Handles all purchase order operations (Intent stage - NO stock impact)
 *
 * PO Lifecycle: draft → sent → partial → received → closed
 *
 * IMPORTANT: Purchase Orders do NOT affect inventory
 * Stock changes happen ONLY in Goods Receiving (GRN)
 */

// PO Status Constants
export const PO_STATUS = {
  DRAFT: 'draft',           // Being created/edited
  SENT: 'sent',             // Approved and sent to supplier
  PARTIAL: 'partial',       // Some items received
  RECEIVED: 'received',     // All items received
  CLOSED: 'closed',         // Manually closed
  CANCELLED: 'cancelled'    // Cancelled before receiving
};

// PO Item Status Constants
export const PO_ITEM_STATUS = {
  PENDING: 'pending',       // Not yet received
  PARTIAL: 'partial',       // Partially received
  RECEIVED: 'received'      // Fully received
};

/**
 * Generate next PO number for organization
 * Format: PO-YYYY-NNNN (e.g., PO-2025-0001)
 */
export const generatePONumber = async (organizationId) => {
  try {
    const year = new Date().getFullYear();
    const prefix = `PO-${year}-`;

    // Get all POs for this year
    const existingPOs = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .filter(po => po.po_number?.startsWith(prefix))
      .toArray();

    // Find highest number
    let maxNumber = 0;
    existingPOs.forEach(po => {
      const match = po.po_number.match(/PO-\d{4}-(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNumber) maxNumber = num;
      }
    });

    // Increment and format
    const nextNumber = (maxNumber + 1).toString().padStart(4, '0');
    return `${prefix}${nextNumber}`;
  } catch (error) {
    console.error('Error generating PO number:', error);
    throw error;
  }
};

/**
 * Create a new Purchase Order
 * This is an atomic transaction that creates PO header + items
 * NO inventory impact at this stage
 */
export const createPurchaseOrder = async (poData, items, userId) => {
  try {
    // Validation
    if (!poData.organization_id) throw new Error('Organization ID is required');
    if (!poData.branch_id) throw new Error('Branch ID is required');
    if (!poData.supplier_id) throw new Error('Supplier ID is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');

    // Generate PO number
    const poNumber = await generatePONumber(poData.organization_id);

    // Calculate total estimated cost
    const totalEstimatedCost = items.reduce((sum, item) => {
      return sum + (item.expected_quantity * item.unit_cost);
    }, 0);

    const poId = generateId();
    const timestamp = now();

    // Create PO header
    const po = {
      id: poId,
      organization_id: poData.organization_id,
      branch_id: poData.branch_id,
      po_number: poNumber,
      supplier_id: poData.supplier_id,
      status: PO_STATUS.DRAFT,
      expected_date: poData.expected_date || null,
      total_estimated_cost: totalEstimatedCost,
      notes: poData.notes?.trim() || null,
      created_by: userId,
      approved_by: null,
      approved_at: null,
      created_at: timestamp,
      updated_at: timestamp
    };

    await db.purchase_orders.add(po);

    // Create PO items
    const poItems = [];
    for (const item of items) {
      const poItem = {
        id: generateId(),
        po_id: poId,
        product_id: item.product_id,
        expected_quantity: item.expected_quantity,
        received_quantity: 0,
        unit_cost: item.unit_cost,
        status: PO_ITEM_STATUS.PENDING,
        notes: item.notes?.trim() || null
      };

      await db.purchase_order_items.add(poItem);
      poItems.push(poItem);
    }

    // Audit log
    await logAuditEvent({
      organizationId: poData.organization_id,
      branchId: poData.branch_id,
      userId: userId,
      entityType: 'PURCHASE_ORDER',
      entityId: poId,
      action: ACTION_TYPES.CREATE,
      description: `Created purchase order ${poNumber} for supplier`,
      newValues: JSON.stringify({ po, items: poItems })
    });

    return { id: poId, po_number: poNumber, items: poItems };
  } catch (error) {
    console.error('Error creating purchase order:', error);
    throw error;
  }
};

/**
 * Get all purchase orders for organization/branch
 */
export const getPurchaseOrders = async (organizationId, branchId = null, options = {}) => {
  try {
    const { status, supplierId, searchTerm } = options;

    let query = db.purchase_orders
      .where('organization_id')
      .equals(organizationId);

    let pos = await query.toArray();

    // Filter by branch
    if (branchId) {
      pos = pos.filter(po => po.branch_id === branchId);
    }

    // Filter by status
    if (status) {
      pos = pos.filter(po => po.status === status);
    }

    // Filter by supplier
    if (supplierId) {
      pos = pos.filter(po => po.supplier_id === supplierId);
    }

    // Search
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      pos = pos.filter(po =>
        po.po_number?.toLowerCase().includes(search) ||
        po.notes?.toLowerCase().includes(search)
      );
    }

    // Sort by created date (newest first)
    pos.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    return pos;
  } catch (error) {
    console.error('Error getting purchase orders:', error);
    throw error;
  }
};

/**
 * Get single purchase order with items
 */
export const getPurchaseOrder = async (poId) => {
  try {
    const po = await db.purchase_orders.get(poId);
    if (!po) throw new Error('Purchase order not found');

    const items = await db.purchase_order_items
      .where('po_id')
      .equals(poId)
      .toArray();

    return { ...po, items };
  } catch (error) {
    console.error('Error getting purchase order:', error);
    throw error;
  }
};

/**
 * Update purchase order (only in draft status)
 */
export const updatePurchaseOrder = async (poId, poData, items, userId) => {
  try {
    const existingPO = await db.purchase_orders.get(poId);
    if (!existingPO) throw new Error('Purchase order not found');

    // Only allow updates in draft status
    if (existingPO.status !== PO_STATUS.DRAFT) {
      throw new Error('Only draft purchase orders can be updated');
    }

    // Calculate new total
    const totalEstimatedCost = items.reduce((sum, item) => {
      return sum + (item.expected_quantity * item.unit_cost);
    }, 0);

    // Update PO header
    const updates = {
      supplier_id: poData.supplier_id || existingPO.supplier_id,
      expected_date: poData.expected_date || existingPO.expected_date,
      total_estimated_cost: totalEstimatedCost,
      notes: poData.notes?.trim() || existingPO.notes,
      updated_at: now()
    };

    await db.purchase_orders.update(poId, updates);

    // Delete old items and create new ones
    await db.purchase_order_items.where('po_id').equals(poId).delete();

    for (const item of items) {
      await db.purchase_order_items.add({
        id: generateId(),
        po_id: poId,
        product_id: item.product_id,
        expected_quantity: item.expected_quantity,
        received_quantity: 0,
        unit_cost: item.unit_cost,
        status: PO_ITEM_STATUS.PENDING,
        notes: item.notes?.trim() || null
      });
    }

    // Audit log
    await logAuditEvent({
      organizationId: existingPO.organization_id,
      branchId: existingPO.branch_id,
      userId: userId,
      entityType: 'PURCHASE_ORDER',
      entityId: poId,
      action: ACTION_TYPES.UPDATE,
      description: `Updated purchase order ${existingPO.po_number}`,
      oldValues: JSON.stringify(existingPO),
      newValues: JSON.stringify(updates)
    });

    return { success: true };
  } catch (error) {
    console.error('Error updating purchase order:', error);
    throw error;
  }
};

/**
 * Approve purchase order (change status to 'sent')
 */
export const approvePurchaseOrder = async (poId, userId) => {
  try {
    const po = await db.purchase_orders.get(poId);
    if (!po) throw new Error('Purchase order not found');

    if (po.status !== PO_STATUS.DRAFT) {
      throw new Error('Only draft purchase orders can be approved');
    }

    const updates = {
      status: PO_STATUS.SENT,
      approved_by: userId,
      approved_at: now(),
      updated_at: now()
    };

    await db.purchase_orders.update(poId, updates);

    // Audit log
    await logAuditEvent({
      organizationId: po.organization_id,
      branchId: po.branch_id,
      userId: userId,
      entityType: 'PURCHASE_ORDER',
      entityId: poId,
      action: ACTION_TYPES.UPDATE,
      description: `Approved purchase order ${po.po_number}`,
      newValues: JSON.stringify(updates)
    });

    return { success: true };
  } catch (error) {
    console.error('Error approving purchase order:', error);
    throw error;
  }
};

/**
 * Cancel purchase order
 */
export const cancelPurchaseOrder = async (poId, userId, reason = null) => {
  try {
    const po = await db.purchase_orders.get(poId);
    if (!po) throw new Error('Purchase order not found');

    // Can only cancel if not fully received
    if (po.status === PO_STATUS.RECEIVED) {
      throw new Error('Cannot cancel a fully received purchase order');
    }

    await db.purchase_orders.update(poId, {
      status: PO_STATUS.CANCELLED,
      updated_at: now()
    });

    // Audit log
    await logAuditEvent({
      organizationId: po.organization_id,
      branchId: po.branch_id,
      userId: userId,
      entityType: 'PURCHASE_ORDER',
      entityId: poId,
      action: ACTION_TYPES.UPDATE,
      description: `Cancelled purchase order ${po.po_number}${reason ? `: ${reason}` : ''}`,
      metadata: JSON.stringify({ reason })
    });

    return { success: true };
  } catch (error) {
    console.error('Error cancelling purchase order:', error);
    throw error;
  }
};

/**
 * Get purchase order statistics
 */
export const getPOStats = async (organizationId, branchId = null) => {
  try {
    let pos = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (branchId) {
      pos = pos.filter(po => po.branch_id === branchId);
    }

    const stats = {
      total: pos.length,
      draft: pos.filter(po => po.status === PO_STATUS.DRAFT).length,
      sent: pos.filter(po => po.status === PO_STATUS.SENT).length,
      partial: pos.filter(po => po.status === PO_STATUS.PARTIAL).length,
      received: pos.filter(po => po.status === PO_STATUS.RECEIVED).length,
      cancelled: pos.filter(po => po.status === PO_STATUS.CANCELLED).length,
      totalValue: pos
        .filter(po => po.status !== PO_STATUS.CANCELLED)
        .reduce((sum, po) => sum + (po.total_estimated_cost || 0), 0)
    };

    return stats;
  } catch (error) {
    console.error('Error getting PO stats:', error);
    throw error;
  }
};

/**
 * Get pending deliveries (POs waiting to be received)
 */
export const getPendingDeliveries = async (organizationId, branchId = null) => {
  try {
    let pos = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (branchId) {
      pos = pos.filter(po => po.branch_id === branchId);
    }

    // Filter POs that are sent or partially received
    pos = pos.filter(po =>
      po.status === PO_STATUS.SENT ||
      po.status === PO_STATUS.PARTIAL
    );

    // Sort by expected date
    pos.sort((a, b) => {
      const dateA = a.expected_date ? new Date(a.expected_date) : new Date('9999-12-31');
      const dateB = b.expected_date ? new Date(b.expected_date) : new Date('9999-12-31');
      return dateA - dateB;
    });

    return pos;
  } catch (error) {
    console.error('Error getting pending deliveries:', error);
    throw error;
  }
};

/**
 * Update PO item received quantity
 * Called internally by Goods Receiving service
 */
export const updatePOItemReceived = async (poId, productId, receivedQty) => {
  try {
    // Get the PO item
    const poItem = await db.purchase_order_items
      .where({ po_id: poId, product_id: productId })
      .first();

    if (!poItem) {
      console.warn(`PO item not found for PO ${poId}, Product ${productId}`);
      return;
    }

    // Update received quantity
    const newReceivedQty = poItem.received_quantity + receivedQty;
    const newStatus = newReceivedQty >= poItem.expected_quantity
      ? PO_ITEM_STATUS.RECEIVED
      : PO_ITEM_STATUS.PARTIAL;

    await db.purchase_order_items.update(poItem.id, {
      received_quantity: newReceivedQty,
      status: newStatus
    });

    // Check if all items are fully received
    const allItems = await db.purchase_order_items
      .where('po_id')
      .equals(poId)
      .toArray();

    const allReceived = allItems.every(item =>
      item.received_quantity >= item.expected_quantity
    );

    const anyReceived = allItems.some(item => item.received_quantity > 0);

    // Update PO status
    let newPOStatus;
    if (allReceived) {
      newPOStatus = PO_STATUS.RECEIVED;
    } else if (anyReceived) {
      newPOStatus = PO_STATUS.PARTIAL;
    } else {
      newPOStatus = PO_STATUS.SENT;
    }

    await db.purchase_orders.update(poId, {
      status: newPOStatus,
      updated_at: now()
    });

  } catch (error) {
    console.error('Error updating PO item received quantity:', error);
    throw error;
  }
};

export default {
  PO_STATUS,
  PO_ITEM_STATUS,
  generatePONumber,
  createPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrder,
  updatePurchaseOrder,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  getPOStats,
  getPendingDeliveries,
  updatePOItemReceived
};
