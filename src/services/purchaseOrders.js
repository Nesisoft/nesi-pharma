import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Purchase Order Service - Phase 2: API-First with IndexedDB Cache
 *
 * Handles purchase order management (Intent/Planning stage)
 * All operations go through the backend API first with IndexedDB fallback.
 *
 * IMPORTANT: Purchase Orders do NOT affect inventory.
 * Only Goods Receipts (GRN) can update inventory.
 */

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

// PO Item Status constants
export const PO_ITEM_STATUS = {
  PENDING: 'pending',
  PARTIAL: 'partial',
  RECEIVED: 'received',
};

// Generate PO number
export const generatePONumber = async (organizationId) => {
  try {
    const year = new Date().getFullYear();

    // Count existing POs for this year
    const existingPOs = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .filter(po => po.po_number?.startsWith(`PO-${year}`))
      .count();

    const sequence = String(existingPOs + 1).padStart(4, '0');
    return `PO-${year}-${sequence}`;
  } catch (error) {
    console.error('Error generating PO number:', error);
    // Fallback to timestamp-based number
    return `PO-${Date.now()}`;
  }
};

// Create a new Purchase Order
export const createPurchaseOrder = async (poData, items, userId, branchId) => {
  try {
    const { organizationId, supplierId, expectedDate, notes } = poData;

    // Validation
    if (!supplierId) throw new Error('Supplier is required');
    if (!items || items.length === 0) throw new Error('At least one item is required');

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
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

        // Cache in IndexedDB
        await db.purchase_orders.put({
          ...po,
          organization_id: organizationId,
          branch_id: branchId,
        });

        return { id: po.id, po_number: po.po_number };
      } catch (apiError) {
        console.warn('API createPurchaseOrder failed, creating locally:', apiError.message);
      }
    }

    // Offline: Create locally
    // Generate PO number
    const poNumber = await generatePONumber(organizationId);

    // Calculate totals
    const totalEstimatedCost = items.reduce((sum, item) => {
      return sum + (item.quantity * (item.unit_cost || 0));
    }, 0);

    // Use Dexie transaction for atomic operation
    return await db.transaction('rw', db.purchase_orders, db.purchase_order_items, db.audit_logs, async () => {
      // Create PO header
      const poId = generateId();
      await db.purchase_orders.add({
        id: poId,
        organization_id: organizationId,
        branch_id: branchId,
        po_number: poNumber,
        supplier_id: supplierId,
        status: PO_STATUS.DRAFT,
        expected_date: expectedDate || null,
        total_estimated_cost: totalEstimatedCost,
        notes: notes?.trim() || null,
        created_by: userId,
        approved_by: null,
        approved_at: null,
        created_at: now(),
        updated_at: now(),
      });

      // Create PO items
      for (const item of items) {
        await db.purchase_order_items.add({
          id: generateId(),
          po_id: poId,
          product_id: item.product_id,
          expected_quantity: item.quantity,
          received_quantity: 0,
          unit_cost: item.unit_cost || 0,
          status: PO_ITEM_STATUS.PENDING,
          created_at: now(),
        });
      }

      // Log audit event
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PURCHASE_ORDER,
        entityId: poId,
        action: ACTION_TYPES.CREATE,
        description: `Created Purchase Order: ${poNumber}`,
        newValues: {
          po_number: poNumber,
          supplier_id: supplierId,
          items_count: items.length,
          total_estimated_cost: totalEstimatedCost,
        },
      });

      return { id: poId, po_number: poNumber };
    });
  } catch (error) {
    console.error('Error creating purchase order:', error);
    throw error;
  }
};

// Get all purchase orders for an organization
export const getPurchaseOrders = async (organizationId, options = {}) => {
  try {
    if (!organizationId) {
      console.warn('getPurchaseOrders: organizationId is required');
      return [];
    }

    const { branchId, supplierId, status, startDate, endDate, searchTerm, limit = 100, offset = 0 } = options;

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.purchaseOrders.list({
          supplier_id: supplierId,
          status,
          start_date: startDate,
          end_date: endDate,
          search: searchTerm,
          limit,
          offset,
        });

        const orders = response.data;

        // Cache in IndexedDB
        for (const order of orders) {
          await db.purchase_orders.put({
            ...order,
            organization_id: organizationId,
          });
        }

        return orders;
      } catch (apiError) {
        console.warn('API getPurchaseOrders failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB
    let orders = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Apply filters
    if (branchId) {
      orders = orders.filter(po => po.branch_id === branchId);
    }
    if (supplierId) {
      orders = orders.filter(po => po.supplier_id === supplierId);
    }
    if (status) {
      orders = orders.filter(po => po.status === status);
    }
    if (startDate) {
      orders = orders.filter(po => new Date(po.created_at) >= new Date(startDate));
    }
    if (endDate) {
      orders = orders.filter(po => new Date(po.created_at) <= new Date(endDate));
    }
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      orders = orders.filter(po =>
        po.po_number?.toLowerCase().includes(search) ||
        po.notes?.toLowerCase().includes(search)
      );
    }

    // Sort by created date, newest first
    orders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Enrich with supplier and item details
    const enrichedOrders = await Promise.all(
      orders.slice(offset, offset + limit).map(async (order) => {
        const supplier = await db.suppliers.get(order.supplier_id);
        const items = await db.purchase_order_items
          .where('po_id')
          .equals(order.id)
          .toArray();

        return {
          ...order,
          supplier_name: supplier?.name || 'Unknown Supplier',
          items_count: items.length,
          total_items_quantity: items.reduce((sum, i) => sum + i.expected_quantity, 0),
          total_received_quantity: items.reduce((sum, i) => sum + i.received_quantity, 0),
        };
      })
    );

    return enrichedOrders;
  } catch (error) {
    console.error('Error getting purchase orders:', error);
    throw error;
  }
};

// Get a single purchase order with full details
export const getPurchaseOrder = async (poId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.purchaseOrders.get(poId);
        const order = response.data;

        await db.purchase_orders.put(order);

        // Cache items
        if (order.items) {
          for (const item of order.items) {
            await db.purchase_order_items.put(item);
          }
        }

        return order;
      } catch (apiError) {
        if (apiError.status === 404) {
          throw new Error('Purchase order not found');
        }
        console.warn('API getPurchaseOrder failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB
    const order = await db.purchase_orders.get(poId);
    if (!order) {
      throw new Error('Purchase order not found');
    }

    // Get supplier
    const supplier = await db.suppliers.get(order.supplier_id);

    // Get items with product details
    const items = await db.purchase_order_items
      .where('po_id')
      .equals(poId)
      .toArray();

    const enrichedItems = await Promise.all(
      items.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
          product_barcode: product?.barcode || '',
        };
      })
    );

    // Get created by user
    const createdBy = await db.users.get(order.created_by);
    const approvedBy = order.approved_by ? await db.users.get(order.approved_by) : null;

    return {
      ...order,
      supplier_name: supplier?.name || 'Unknown Supplier',
      supplier_contact: supplier?.contact_person || '',
      supplier_phone: supplier?.phone || '',
      items: enrichedItems,
      created_by_name: createdBy?.full_name || createdBy?.username || 'Unknown',
      approved_by_name: approvedBy?.full_name || approvedBy?.username || null,
    };
  } catch (error) {
    console.error('Error getting purchase order:', error);
    throw error;
  }
};

// Update purchase order (only allowed for draft status)
export const updatePurchaseOrder = async (poId, updates, items, userId, branchId) => {
  try {
    const existingPO = await db.purchase_orders.get(poId);
    if (!existingPO) {
      throw new Error('Purchase order not found');
    }

    if (existingPO.status !== PO_STATUS.DRAFT) {
      throw new Error('Only draft purchase orders can be edited');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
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

        const po = response.data;
        await db.purchase_orders.put(po);

        return po;
      } catch (apiError) {
        console.warn('API updatePurchaseOrder failed, updating locally:', apiError.message);
      }
    }

    // Offline: Update locally
    return await db.transaction('rw', db.purchase_orders, db.purchase_order_items, db.audit_logs, async () => {
      // Calculate new totals if items provided
      let totalEstimatedCost = existingPO.total_estimated_cost;
      if (items) {
        totalEstimatedCost = items.reduce((sum, item) => {
          return sum + (item.quantity * (item.unit_cost || 0));
        }, 0);

        // Delete existing items
        await db.purchase_order_items.where('po_id').equals(poId).delete();

        // Add new items
        for (const item of items) {
          await db.purchase_order_items.add({
            id: generateId(),
            po_id: poId,
            product_id: item.product_id,
            expected_quantity: item.quantity,
            received_quantity: 0,
            unit_cost: item.unit_cost || 0,
            status: PO_ITEM_STATUS.PENDING,
            created_at: now(),
          });
        }
      }

      // Update PO header
      const poUpdates = {
        updated_at: now(),
        total_estimated_cost: totalEstimatedCost,
      };

      if (updates.supplierId !== undefined) poUpdates.supplier_id = updates.supplierId;
      if (updates.expectedDate !== undefined) poUpdates.expected_date = updates.expectedDate;
      if (updates.notes !== undefined) poUpdates.notes = updates.notes?.trim() || null;

      await db.purchase_orders.update(poId, poUpdates);

      // Log audit event
      await logAuditEvent({
        organizationId: existingPO.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PURCHASE_ORDER,
        entityId: poId,
        action: ACTION_TYPES.UPDATE,
        description: `Updated Purchase Order: ${existingPO.po_number}`,
        oldValues: { items_count: items?.length },
        newValues: { total_estimated_cost: totalEstimatedCost },
      });

      return await getPurchaseOrder(poId);
    });
  } catch (error) {
    console.error('Error updating purchase order:', error);
    throw error;
  }
};

// Approve purchase order
export const approvePurchaseOrder = async (poId, userId, branchId) => {
  try {
    const existingPO = await db.purchase_orders.get(poId);
    if (!existingPO) {
      throw new Error('Purchase order not found');
    }

    if (existingPO.status !== PO_STATUS.DRAFT) {
      throw new Error('Only draft purchase orders can be approved');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.put(`/purchase-orders/${poId}/approve`);
        const po = response.data;
        await db.purchase_orders.put(po);
        return po;
      } catch (apiError) {
        console.warn('API approvePurchaseOrder failed, approving locally:', apiError.message);
      }
    }

    // Offline: Approve locally
    await db.purchase_orders.update(poId, {
      status: PO_STATUS.APPROVED,
      approved_by: userId,
      approved_at: now(),
      updated_at: now(),
    });

    // Log audit event
    await logAuditEvent({
      organizationId: existingPO.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.PURCHASE_ORDER,
      entityId: poId,
      action: ACTION_TYPES.APPROVE,
      description: `Approved Purchase Order: ${existingPO.po_number}`,
      oldValues: { status: PO_STATUS.DRAFT },
      newValues: { status: PO_STATUS.APPROVED },
    });

    return await getPurchaseOrder(poId);
  } catch (error) {
    console.error('Error approving purchase order:', error);
    throw error;
  }
};

// Mark PO as sent to supplier
export const markPOAsSent = async (poId, userId, branchId) => {
  try {
    const existingPO = await db.purchase_orders.get(poId);
    if (!existingPO) {
      throw new Error('Purchase order not found');
    }

    if (existingPO.status !== PO_STATUS.APPROVED) {
      throw new Error('Only approved purchase orders can be marked as sent');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.put(`/purchase-orders/${poId}/send`);
        const po = response.data;
        await db.purchase_orders.put(po);
        return po;
      } catch (apiError) {
        console.warn('API markPOAsSent failed, updating locally:', apiError.message);
      }
    }

    // Offline: Update locally
    await db.purchase_orders.update(poId, {
      status: PO_STATUS.SENT,
      sent_at: now(),
      updated_at: now(),
    });

    // Log audit event
    await logAuditEvent({
      organizationId: existingPO.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.PURCHASE_ORDER,
      entityId: poId,
      action: ACTION_TYPES.UPDATE,
      description: `Marked Purchase Order as sent: ${existingPO.po_number}`,
      oldValues: { status: PO_STATUS.APPROVED },
      newValues: { status: PO_STATUS.SENT },
    });

    return await getPurchaseOrder(poId);
  } catch (error) {
    console.error('Error marking PO as sent:', error);
    throw error;
  }
};

// Cancel purchase order
export const cancelPurchaseOrder = async (poId, reason, userId, branchId) => {
  try {
    const existingPO = await db.purchase_orders.get(poId);
    if (!existingPO) {
      throw new Error('Purchase order not found');
    }

    // Can only cancel if not already received or closed
    if ([PO_STATUS.RECEIVED, PO_STATUS.CLOSED].includes(existingPO.status)) {
      throw new Error('Cannot cancel a received or closed purchase order');
    }

    // Check if any items have been received
    const items = await db.purchase_order_items
      .where('po_id')
      .equals(poId)
      .toArray();

    const hasReceivedItems = items.some(item => item.received_quantity > 0);
    if (hasReceivedItems) {
      throw new Error('Cannot cancel a purchase order with received items');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.put(`/purchase-orders/${poId}/cancel`, { reason: reason?.trim() });
        const po = response.data;
        await db.purchase_orders.put(po);
        return po;
      } catch (apiError) {
        console.warn('API cancelPurchaseOrder failed, cancelling locally:', apiError.message);
      }
    }

    // Offline: Cancel locally
    await db.purchase_orders.update(poId, {
      status: PO_STATUS.CANCELLED,
      cancellation_reason: reason?.trim() || null,
      cancelled_at: now(),
      cancelled_by: userId,
      updated_at: now(),
    });

    // Log audit event
    await logAuditEvent({
      organizationId: existingPO.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.PURCHASE_ORDER,
      entityId: poId,
      action: ACTION_TYPES.DELETE,
      description: `Cancelled Purchase Order: ${existingPO.po_number}`,
      oldValues: { status: existingPO.status },
      newValues: { status: PO_STATUS.CANCELLED, reason },
    });

    return await getPurchaseOrder(poId);
  } catch (error) {
    console.error('Error cancelling purchase order:', error);
    throw error;
  }
};

// Get pending POs for receiving (sent or partially received)
export const getPendingPOsForReceiving = async (organizationId, branchId) => {
  try {
    const orders = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .filter(po =>
        po.branch_id === branchId &&
        [PO_STATUS.APPROVED, PO_STATUS.SENT, PO_STATUS.PARTIAL].includes(po.status)
      )
      .toArray();

    // Enrich with supplier names
    const enrichedOrders = await Promise.all(
      orders.map(async (order) => {
        const supplier = await db.suppliers.get(order.supplier_id);
        const items = await db.purchase_order_items
          .where('po_id')
          .equals(order.id)
          .toArray();

        return {
          ...order,
          supplier_name: supplier?.name || 'Unknown Supplier',
          items_count: items.length,
          pending_items: items.filter(i => i.received_quantity < i.expected_quantity).length,
        };
      })
    );

    return enrichedOrders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  } catch (error) {
    console.error('Error getting pending POs for receiving:', error);
    throw error;
  }
};

// Get PO items pending receiving
export const getPOItemsForReceiving = async (poId) => {
  try {
    const items = await db.purchase_order_items
      .where('po_id')
      .equals(poId)
      .filter(item => item.received_quantity < item.expected_quantity)
      .toArray();

    const enrichedItems = await Promise.all(
      items.map(async (item) => {
        const product = await db.products.get(item.product_id);
        return {
          ...item,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
          product_barcode: product?.barcode || '',
          remaining_quantity: item.expected_quantity - item.received_quantity,
        };
      })
    );

    return enrichedItems;
  } catch (error) {
    console.error('Error getting PO items for receiving:', error);
    throw error;
  }
};

// Update PO item received quantities (called by Goods Receiving service)
export const updatePOItemReceivedQuantity = async (poItemId, receivedQuantity) => {
  try {
    const item = await db.purchase_order_items.get(poItemId);
    if (!item) {
      throw new Error('PO item not found');
    }

    const newReceivedQuantity = item.received_quantity + receivedQuantity;
    let newStatus = PO_ITEM_STATUS.PENDING;

    if (newReceivedQuantity >= item.expected_quantity) {
      newStatus = PO_ITEM_STATUS.RECEIVED;
    } else if (newReceivedQuantity > 0) {
      newStatus = PO_ITEM_STATUS.PARTIAL;
    }

    await db.purchase_order_items.update(poItemId, {
      received_quantity: newReceivedQuantity,
      status: newStatus,
    });

    return { newReceivedQuantity, newStatus };
  } catch (error) {
    console.error('Error updating PO item received quantity:', error);
    throw error;
  }
};

// Check and update PO status based on item statuses
export const updatePOStatusFromItems = async (poId) => {
  try {
    const po = await db.purchase_orders.get(poId);
    if (!po) return;

    const items = await db.purchase_order_items
      .where('po_id')
      .equals(poId)
      .toArray();

    const allReceived = items.every(i => i.received_quantity >= i.expected_quantity);
    const someReceived = items.some(i => i.received_quantity > 0);

    let newStatus = po.status;
    if (allReceived) {
      newStatus = PO_STATUS.RECEIVED;
    } else if (someReceived) {
      newStatus = PO_STATUS.PARTIAL;
    }

    if (newStatus !== po.status) {
      await db.purchase_orders.update(poId, {
        status: newStatus,
        updated_at: now(),
      });
    }

    return newStatus;
  } catch (error) {
    console.error('Error updating PO status from items:', error);
    throw error;
  }
};

// Close a fully received PO
export const closePurchaseOrder = async (poId, userId, branchId) => {
  try {
    const existingPO = await db.purchase_orders.get(poId);
    if (!existingPO) {
      throw new Error('Purchase order not found');
    }

    if (existingPO.status !== PO_STATUS.RECEIVED) {
      throw new Error('Only fully received purchase orders can be closed');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.put(`/purchase-orders/${poId}/close`);
        const po = response.data;
        await db.purchase_orders.put(po);
        return po;
      } catch (apiError) {
        console.warn('API closePurchaseOrder failed, closing locally:', apiError.message);
      }
    }

    // Offline: Close locally
    await db.purchase_orders.update(poId, {
      status: PO_STATUS.CLOSED,
      closed_at: now(),
      closed_by: userId,
      updated_at: now(),
    });

    // Log audit event
    await logAuditEvent({
      organizationId: existingPO.organization_id,
      branchId,
      userId,
      entityType: ENTITY_TYPES.PURCHASE_ORDER,
      entityId: poId,
      action: ACTION_TYPES.CLOSE,
      description: `Closed Purchase Order: ${existingPO.po_number}`,
      oldValues: { status: PO_STATUS.RECEIVED },
      newValues: { status: PO_STATUS.CLOSED },
    });

    return await getPurchaseOrder(poId);
  } catch (error) {
    console.error('Error closing purchase order:', error);
    throw error;
  }
};

// Get PO statistics
export const getPOStatistics = async (organizationId, branchId, period = 'month') => {
  try {
    let orders = await db.purchase_orders
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (branchId) {
      orders = orders.filter(po => po.branch_id === branchId);
    }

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
      orders = orders.filter(po => new Date(po.created_at) >= startDate);
    }

    // Calculate statistics
    const totalOrders = orders.length;
    const draftOrders = orders.filter(po => po.status === PO_STATUS.DRAFT).length;
    const pendingOrders = orders.filter(po =>
      [PO_STATUS.APPROVED, PO_STATUS.SENT, PO_STATUS.PARTIAL].includes(po.status)
    ).length;
    const receivedOrders = orders.filter(po =>
      [PO_STATUS.RECEIVED, PO_STATUS.CLOSED].includes(po.status)
    ).length;
    const cancelledOrders = orders.filter(po => po.status === PO_STATUS.CANCELLED).length;

    const totalValue = orders
      .filter(po => po.status !== PO_STATUS.CANCELLED)
      .reduce((sum, po) => sum + (po.total_estimated_cost || 0), 0);

    return {
      totalOrders,
      draftOrders,
      pendingOrders,
      receivedOrders,
      cancelledOrders,
      totalValue,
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
