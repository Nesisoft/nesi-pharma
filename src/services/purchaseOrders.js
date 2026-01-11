/**
 * Purchase Order Service - API-Only Mode
 *
 * Handles purchase order management (Intent/Planning stage).
 * All operations go through the backend API.
 */

import { api } from '../api/client';

// PO Status constants
export const PO_STATUS = {
  DRAFT: 'draft',
  APPROVED: 'approved',
  SENT: 'sent',
  PARTIAL: 'partial',
  RECEIVED: 'received',
  CLOSED: 'closed',
  CANCELLED: 'cancelled',
};

export const PO_STATUS_LABELS = {
  [PO_STATUS.DRAFT]: 'Draft',
  [PO_STATUS.APPROVED]: 'Approved',
  [PO_STATUS.SENT]: 'Sent to Supplier',
  [PO_STATUS.PARTIAL]: 'Partially Received',
  [PO_STATUS.RECEIVED]: 'Fully Received',
  [PO_STATUS.CLOSED]: 'Closed',
  [PO_STATUS.CANCELLED]: 'Cancelled',
};

export const PO_STATUS_COLORS = {
  [PO_STATUS.DRAFT]: 'secondary',
  [PO_STATUS.APPROVED]: 'info',
  [PO_STATUS.SENT]: 'primary',
  [PO_STATUS.PARTIAL]: 'warning',
  [PO_STATUS.RECEIVED]: 'success',
  [PO_STATUS.CLOSED]: 'secondary',
  [PO_STATUS.CANCELLED]: 'danger',
};

export const PO_ITEM_STATUS = {
  PENDING: 'pending',
  PARTIAL: 'partial',
  RECEIVED: 'received',
};

/**
 * Generate PO number
 */
export const generatePONumber = async (organizationId) => {
  try {
    const response = await api.get('/purchase-orders/next-number');
    return response.data?.po_number || `PO-${Date.now()}`;
  } catch (error) {
    console.error('Error generating PO number:', error);
    return `PO-${Date.now()}`;
  }
};

/**
 * Create a new Purchase Order
 */
export const createPurchaseOrder = async (poData, items, userId, branchId) => {
  try {
    const { supplierId, expectedDate, notes } = poData;

    if (!supplierId) throw new Error('Supplier is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');

    const response = await api.purchaseOrders.create({
      supplier_id: supplierId,
      expected_date: expectedDate || null,
      notes: notes?.trim() || null,
      items: items.map(item => ({
        product_id: item.product_id,
        expected_quantity: item.quantity,
        unit_cost: item.unit_cost || 0,
      })),
    });

    const po = response.data;
    return { id: po.id, po_number: po.po_number };
  } catch (error) {
    console.error('Error creating purchase order:', error);
    throw error;
  }
};

/**
 * Get all purchase orders for an organization
 */
export const getPurchaseOrders = async (organizationId, options = {}) => {
  try {
    const { supplierId, status, startDate, endDate, searchTerm, limit = 100, offset = 0 } = options;

    const response = await api.purchaseOrders.list({
      supplier_id: supplierId,
      status,
      start_date: startDate,
      end_date: endDate,
      search: searchTerm,
      limit,
      offset,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting purchase orders:', error);
    throw error;
  }
};

/**
 * Get a single purchase order with full details
 */
export const getPurchaseOrder = async (poId) => {
  try {
    const response = await api.purchaseOrders.get(poId);
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      throw new Error('Purchase order not found');
    }
    console.error('Error getting purchase order:', error);
    throw error;
  }
};

/**
 * Update purchase order (only allowed for draft status)
 */
export const updatePurchaseOrder = async (poId, updates, items, userId, branchId) => {
  try {
    const response = await api.purchaseOrders.update(poId, {
      supplier_id: updates.supplierId,
      expected_date: updates.expectedDate,
      notes: updates.notes?.trim() || null,
      items: items ? items.map(item => ({
        product_id: item.product_id,
        expected_quantity: item.quantity,
        unit_cost: item.unit_cost || 0,
      })) : undefined,
    });

    return response.data;
  } catch (error) {
    console.error('Error updating purchase order:', error);
    throw error;
  }
};

/**
 * Approve purchase order
 */
export const approvePurchaseOrder = async (poId, userId, branchId) => {
  try {
    const response = await api.put(`/purchase-orders/${poId}/approve`);
    return response.data;
  } catch (error) {
    console.error('Error approving purchase order:', error);
    throw error;
  }
};

/**
 * Mark PO as sent to supplier
 */
export const markPOAsSent = async (poId, userId, branchId) => {
  try {
    const response = await api.put(`/purchase-orders/${poId}/send`);
    return response.data;
  } catch (error) {
    console.error('Error marking PO as sent:', error);
    throw error;
  }
};

/**
 * Cancel purchase order
 */
export const cancelPurchaseOrder = async (poId, reason, userId, branchId) => {
  try {
    const response = await api.put(`/purchase-orders/${poId}/cancel`, { reason: reason?.trim() });
    return response.data;
  } catch (error) {
    console.error('Error cancelling purchase order:', error);
    throw error;
  }
};

/**
 * Get pending POs for receiving (sent or partially received)
 */
export const getPendingPOsForReceiving = async (organizationId, branchId) => {
  try {
    const response = await api.get('/purchase-orders/pending-receiving');
    return response.data || [];
  } catch (error) {
    console.error('Error getting pending POs for receiving:', error);
    throw error;
  }
};

/**
 * Get PO items pending receiving
 */
export const getPOItemsForReceiving = async (poId) => {
  try {
    const response = await api.get(`/purchase-orders/${poId}/items-for-receiving`);
    return response.data || [];
  } catch (error) {
    console.error('Error getting PO items for receiving:', error);
    throw error;
  }
};

/**
 * Update PO item received quantities (called by Goods Receiving service)
 */
export const updatePOItemReceivedQuantity = async (poItemId, receivedQuantity) => {
  try {
    const response = await api.put(`/purchase-order-items/${poItemId}/receive`, {
      quantity: receivedQuantity,
    });
    return response.data;
  } catch (error) {
    console.error('Error updating PO item received quantity:', error);
    throw error;
  }
};

/**
 * Check and update PO status based on item statuses
 */
export const updatePOStatusFromItems = async (poId) => {
  try {
    const response = await api.put(`/purchase-orders/${poId}/update-status`);
    return response.data?.status;
  } catch (error) {
    console.error('Error updating PO status from items:', error);
    throw error;
  }
};

/**
 * Close a fully received PO
 */
export const closePurchaseOrder = async (poId, userId, branchId) => {
  try {
    const response = await api.put(`/purchase-orders/${poId}/close`);
    return response.data;
  } catch (error) {
    console.error('Error closing purchase order:', error);
    throw error;
  }
};

/**
 * Get PO statistics
 */
export const getPOStatistics = async (organizationId, branchId, period = 'month') => {
  try {
    const response = await api.get('/purchase-orders/statistics', { period });
    return response.data || {
      totalOrders: 0,
      draftOrders: 0,
      pendingOrders: 0,
      receivedOrders: 0,
      cancelledOrders: 0,
      totalValue: 0,
    };
  } catch (error) {
    console.error('Error getting PO statistics:', error);
    throw error;
  }
};

export default {
  PO_STATUS,
  PO_STATUS_LABELS,
  PO_STATUS_COLORS,
  PO_ITEM_STATUS,
  generatePONumber,
  createPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrder,
  updatePurchaseOrder,
  approvePurchaseOrder,
  markPOAsSent,
  cancelPurchaseOrder,
  getPendingPOsForReceiving,
  getPOItemsForReceiving,
  updatePOItemReceivedQuantity,
  updatePOStatusFromItems,
  closePurchaseOrder,
  getPOStatistics,
};
