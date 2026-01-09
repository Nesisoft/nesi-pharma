import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Supplier Service - Phase 2: API-First with IndexedDB Cache
 *
 * All supplier operations go through the backend API first.
 * IndexedDB is used as cache for offline support.
 */

// Get all suppliers for an organization
export const getSuppliers = async (organizationId, options = {}) => {
  try {
    if (!organizationId) {
      console.warn('getSuppliers: organizationId is required');
      return [];
    }

    const { searchTerm, includeInactive = false } = options;

    // Try API first
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.suppliers.list({
          search: searchTerm,
          is_active: includeInactive ? undefined : 1,
          limit: 1000,
        });

        const suppliers = response.data;

        // Cache in IndexedDB
        for (const supplier of suppliers) {
          await db.suppliers.put(supplier);
        }

        return suppliers;
      } catch (apiError) {
        console.warn('API getSuppliers failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB cache
    let suppliers = await db.suppliers
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    if (!includeInactive) {
      suppliers = suppliers.filter(s => s.is_active !== 0);
    }

    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      suppliers = suppliers.filter(s =>
        s.name?.toLowerCase().includes(search) ||
        s.contact_person?.toLowerCase().includes(search) ||
        s.phone?.toLowerCase().includes(search) ||
        s.email?.toLowerCase().includes(search)
      );
    }

    suppliers.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    return suppliers;
  } catch (error) {
    console.error('Error getting suppliers:', error);
    throw error;
  }
};

// Get a single supplier by ID
export const getSupplier = async (supplierId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.suppliers.get(supplierId);
        const supplier = response.data;

        await db.suppliers.put(supplier);

        return supplier;
      } catch (apiError) {
        if (apiError.status === 404) {
          return null;
        }
        console.warn('API getSupplier failed, using cache:', apiError.message);
      }
    }

    return await db.suppliers.get(supplierId);
  } catch (error) {
    console.error('Error getting supplier:', error);
    throw error;
  }
};

// Check if supplier name is available
export const isSupplierNameAvailable = async (organizationId, name, excludeSupplierId = null) => {
  try {
    const existingSupplier = await db.suppliers
      .where('organization_id')
      .equals(organizationId)
      .filter(s => s.name?.toLowerCase() === name.toLowerCase() && s.is_active !== 0)
      .first();

    if (!existingSupplier) return true;
    if (excludeSupplierId && existingSupplier.id === excludeSupplierId) return true;
    return false;
  } catch (error) {
    console.error('Error checking supplier name:', error);
    throw error;
  }
};

// Create a new supplier
export const createSupplier = async (organizationId, supplierData, userId = null, branchId = null) => {
  try {
    if (!supplierData.name?.trim()) {
      throw new Error('Supplier name is required');
    }

    const nameAvailable = await isSupplierNameAvailable(organizationId, supplierData.name);
    if (!nameAvailable) {
      throw new Error('A supplier with this name already exists');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      const response = await api.suppliers.create({
        name: supplierData.name.trim(),
        contact_person: supplierData.contact_person?.trim() || null,
        phone: supplierData.phone?.trim() || null,
        email: supplierData.email?.trim().toLowerCase() || null,
        address: supplierData.address?.trim() || null,
        notes: supplierData.notes?.trim() || null,
        payment_terms: supplierData.payment_terms?.trim() || null,
      });

      const supplier = response.data;
      await db.suppliers.put(supplier);

      return supplier;
    }

    // Offline: create locally
    const supplier = {
      id: generateId(),
      organization_id: organizationId,
      name: supplierData.name.trim(),
      contact_person: supplierData.contact_person?.trim() || null,
      phone: supplierData.phone?.trim() || null,
      email: supplierData.email?.trim().toLowerCase() || null,
      address: supplierData.address?.trim() || null,
      notes: supplierData.notes?.trim() || null,
      payment_terms: supplierData.payment_terms?.trim() || null,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    };

    await db.suppliers.add(supplier);

    if (userId) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER,
        entityId: supplier.id,
        action: ACTION_TYPES.CREATE,
        description: `Created supplier: ${supplier.name}`,
        newValues: {
          name: supplier.name,
          contact_person: supplier.contact_person,
          phone: supplier.phone,
          email: supplier.email,
        },
      });
    }

    return supplier;
  } catch (error) {
    console.error('Error creating supplier:', error);
    throw error;
  }
};

// Update a supplier
export const updateSupplier = async (supplierId, supplierData, userId = null, branchId = null) => {
  try {
    if (!supplierId) {
      throw new Error('Supplier ID is required');
    }

    const existingSupplier = await getSupplier(supplierId);
    if (!existingSupplier) {
      throw new Error('Supplier not found');
    }

    if (supplierData.name && supplierData.name !== existingSupplier.name) {
      const nameAvailable = await isSupplierNameAvailable(
        existingSupplier.organization_id,
        supplierData.name,
        supplierId
      );
      if (!nameAvailable) {
        throw new Error('A supplier with this name already exists');
      }
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      const response = await api.suppliers.update(supplierId, {
        name: supplierData.name?.trim(),
        contact_person: supplierData.contact_person?.trim() || null,
        phone: supplierData.phone?.trim() || null,
        email: supplierData.email?.trim().toLowerCase() || null,
        address: supplierData.address?.trim() || null,
        notes: supplierData.notes?.trim() || null,
        payment_terms: supplierData.payment_terms?.trim() || null,
      });

      const updatedSupplier = response.data;
      await db.suppliers.put(updatedSupplier);

      return updatedSupplier;
    }

    // Offline: update locally
    const updates = { updated_at: now() };

    if (supplierData.name !== undefined) updates.name = supplierData.name.trim();
    if (supplierData.contact_person !== undefined) updates.contact_person = supplierData.contact_person?.trim() || null;
    if (supplierData.phone !== undefined) updates.phone = supplierData.phone?.trim() || null;
    if (supplierData.email !== undefined) updates.email = supplierData.email?.trim().toLowerCase() || null;
    if (supplierData.address !== undefined) updates.address = supplierData.address?.trim() || null;
    if (supplierData.notes !== undefined) updates.notes = supplierData.notes?.trim() || null;
    if (supplierData.payment_terms !== undefined) updates.payment_terms = supplierData.payment_terms?.trim() || null;

    await db.suppliers.update(supplierId, updates);
    const updatedSupplier = await getSupplier(supplierId);

    if (userId) {
      await logAuditEvent({
        organizationId: existingSupplier.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER,
        entityId: supplierId,
        action: ACTION_TYPES.UPDATE,
        description: `Updated supplier: ${updatedSupplier.name}`,
        oldValues: {
          name: existingSupplier.name,
          contact_person: existingSupplier.contact_person,
        },
        newValues: {
          name: updatedSupplier.name,
          contact_person: updatedSupplier.contact_person,
        },
      });
    }

    return updatedSupplier;
  } catch (error) {
    console.error('Error updating supplier:', error);
    throw error;
  }
};

// Toggle supplier active status
export const toggleSupplierStatus = async (supplierId, userId = null, branchId = null) => {
  try {
    const supplier = await getSupplier(supplierId);
    if (!supplier) {
      throw new Error('Supplier not found');
    }

    const newStatus = supplier.is_active === 0 ? 1 : 0;

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      await api.suppliers.update(supplierId, { is_active: newStatus });
    }

    await db.suppliers.update(supplierId, {
      is_active: newStatus,
      updated_at: now(),
    });

    if (userId) {
      await logAuditEvent({
        organizationId: supplier.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER,
        entityId: supplierId,
        action: ACTION_TYPES.UPDATE,
        description: `${newStatus === 1 ? 'Activated' : 'Deactivated'} supplier: ${supplier.name}`,
        oldValues: { is_active: supplier.is_active },
        newValues: { is_active: newStatus },
      });
    }

    return newStatus;
  } catch (error) {
    console.error('Error toggling supplier status:', error);
    throw error;
  }
};

// Delete supplier (soft delete)
export const deleteSupplier = async (supplierId, userId = null, branchId = null) => {
  try {
    if (!supplierId) {
      throw new Error('Supplier ID is required');
    }

    const supplier = await getSupplier(supplierId);
    if (!supplier) {
      throw new Error('Supplier not found');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      await api.suppliers.delete(supplierId);
    }

    await db.suppliers.update(supplierId, {
      is_active: 0,
      updated_at: now(),
    });

    if (userId) {
      await logAuditEvent({
        organizationId: supplier.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.SUPPLIER,
        entityId: supplierId,
        action: ACTION_TYPES.DELETE,
        description: `Deleted supplier: ${supplier.name}`,
        oldValues: {
          name: supplier.name,
          is_active: supplier.is_active,
        },
      });
    }

    return true;
  } catch (error) {
    console.error('Error deleting supplier:', error);
    throw error;
  }
};

// Get supplier purchase history (stock entries from this supplier)
export const getSupplierPurchaseHistory = async (supplierId, branchId, limit = 50) => {
  try {
    const inventoryRecords = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.supplier_id === supplierId)
      .toArray();

    inventoryRecords.sort((a, b) =>
      new Date(b.date_received || b.created_at) - new Date(a.date_received || a.created_at)
    );

    const limitedRecords = inventoryRecords.slice(0, limit);

    const enrichedRecords = await Promise.all(
      limitedRecords.map(async (record) => {
        const product = await db.products.get(record.product_id);
        return {
          ...record,
          product_name: product?.name || 'Unknown Product',
          product_generic: product?.generic_name || '',
        };
      })
    );

    return enrichedRecords;
  } catch (error) {
    console.error('Error getting supplier purchase history:', error);
    throw error;
  }
};

// Get supplier statistics
export const getSupplierStats = async (supplierId, branchId) => {
  try {
    const inventoryRecords = await db.inventory
      .where('branch_id')
      .equals(branchId)
      .filter(inv => inv.supplier_id === supplierId)
      .toArray();

    const totalPurchases = inventoryRecords.length;
    const totalValue = inventoryRecords.reduce((sum, inv) => {
      return sum + ((inv.cost_price || 0) * (inv.quantity_received || inv.quantity_in_stock || 0));
    }, 0);
    const totalQuantity = inventoryRecords.reduce((sum, inv) => {
      return sum + (inv.quantity_received || inv.quantity_in_stock || 0);
    }, 0);

    const uniqueProducts = new Set(inventoryRecords.map(inv => inv.product_id)).size;

    const sortedRecords = inventoryRecords.sort((a, b) =>
      new Date(b.date_received || b.created_at) - new Date(a.date_received || a.created_at)
    );
    const lastPurchase = sortedRecords[0]?.date_received || sortedRecords[0]?.created_at || null;

    return {
      totalPurchases,
      totalValue,
      totalQuantity,
      uniqueProducts,
      lastPurchase,
    };
  } catch (error) {
    console.error('Error getting supplier stats:', error);
    throw error;
  }
};

// Search suppliers by name
export const searchSuppliers = async (organizationId, searchTerm) => {
  try {
    if (!searchTerm || searchTerm.length < 2) return [];

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.suppliers.list({
          search: searchTerm,
          is_active: 1,
          limit: 10,
        });
        return response.data;
      } catch (apiError) {
        console.warn('API searchSuppliers failed, using cache:', apiError.message);
      }
    }

    const search = searchTerm.toLowerCase();
    const suppliers = await db.suppliers
      .where('organization_id')
      .equals(organizationId)
      .filter(s =>
        s.is_active !== 0 && (
          s.name?.toLowerCase().includes(search) ||
          s.contact_person?.toLowerCase().includes(search)
        )
      )
      .limit(10)
      .toArray();

    return suppliers;
  } catch (error) {
    console.error('Error searching suppliers:', error);
    throw error;
  }
};

// Count active suppliers for an organization
export const countActiveSuppliers = async (organizationId) => {
  try {
    const count = await db.suppliers
      .where('organization_id')
      .equals(organizationId)
      .filter(s => s.is_active !== 0)
      .count();
    return count;
  } catch (error) {
    console.error('Error counting suppliers:', error);
    throw error;
  }
};

// Get supplier performance metrics
export const getSupplierPerformance = async (supplierId, branchId) => {
  try {
    const receipts = await db.goods_receipts
      .filter(gr => gr.supplier_id === supplierId && (!branchId || gr.branch_id === branchId))
      .toArray();

    const orders = await db.purchase_orders
      .filter(po => po.supplier_id === supplierId && (!branchId || po.branch_id === branchId))
      .toArray();

    const totalOrders = orders.length;
    const completedOrders = orders.filter(po => po.status === 'received' || po.status === 'closed').length;
    const cancelledOrders = orders.filter(po => po.status === 'cancelled').length;
    const pendingOrders = orders.filter(po => ['draft', 'approved', 'sent', 'partial'].includes(po.status)).length;

    const completionRate = totalOrders > 0 ? (completedOrders / totalOrders * 100).toFixed(1) : 0;

    let totalDeliveryDays = 0;
    let deliveryCount = 0;
    for (const order of orders.filter(po => po.status === 'received' || po.status === 'closed')) {
      const relatedReceipts = receipts.filter(gr => gr.purchase_order_id === order.id && gr.status === 'posted');
      if (relatedReceipts.length > 0 && order.approved_at) {
        const firstReceipt = relatedReceipts.sort((a, b) => new Date(a.posted_at) - new Date(b.posted_at))[0];
        if (firstReceipt.posted_at) {
          const days = Math.ceil((new Date(firstReceipt.posted_at) - new Date(order.approved_at)) / (1000 * 60 * 60 * 24));
          totalDeliveryDays += Math.max(0, days);
          deliveryCount++;
        }
      }
    }
    const avgDeliveryDays = deliveryCount > 0 ? (totalDeliveryDays / deliveryCount).toFixed(1) : 'N/A';

    const receiptItems = await db.goods_receipt_items
      .filter(item => receipts.some(r => r.id === item.goods_receipt_id))
      .toArray();
    const totalGoodsValue = receiptItems.reduce((sum, item) => sum + ((item.unit_cost || 0) * (item.quantity_received || 0)), 0);

    const orderItems = await db.purchase_order_items
      .filter(item => orders.some(o => o.id === item.purchase_order_id))
      .toArray();
    const totalOrdersValue = orderItems.reduce((sum, item) => sum + ((item.unit_cost || 0) * (item.quantity || 0)), 0);

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const recentOrders = orders.filter(po => new Date(po.created_at) >= thirtyDaysAgo).length;
    const recentReceipts = receipts.filter(gr => new Date(gr.created_at) >= thirtyDaysAgo).length;

    return {
      totalOrders,
      completedOrders,
      cancelledOrders,
      pendingOrders,
      completionRate: parseFloat(completionRate),
      avgDeliveryDays,
      totalGoodsValue,
      totalOrdersValue,
      recentOrders,
      recentReceipts,
      totalReceipts: receipts.length,
    };
  } catch (error) {
    console.error('Error getting supplier performance:', error);
    throw error;
  }
};

// Get purchase order history for a supplier
export const getSupplierPurchaseOrders = async (supplierId, branchId, limit = 20) => {
  try {
    let orders = await db.purchase_orders
      .filter(po => po.supplier_id === supplierId && (!branchId || po.branch_id === branchId))
      .reverse()
      .sortBy('created_at');

    orders = orders.slice(0, limit);

    const enrichedOrders = await Promise.all(
      orders.map(async (order) => {
        const items = await db.purchase_order_items
          .where('purchase_order_id')
          .equals(order.id)
          .toArray();

        const totalValue = items.reduce((sum, item) => sum + ((item.unit_cost || 0) * (item.quantity || 0)), 0);

        return {
          ...order,
          itemCount: items.length,
          totalValue,
        };
      })
    );

    return enrichedOrders;
  } catch (error) {
    console.error('Error getting supplier purchase orders:', error);
    throw error;
  }
};

// Get goods receiving history for a supplier
export const getSupplierGoodsReceipts = async (supplierId, branchId, limit = 20) => {
  try {
    let receipts = await db.goods_receipts
      .filter(gr => gr.supplier_id === supplierId && (!branchId || gr.branch_id === branchId))
      .reverse()
      .sortBy('created_at');

    receipts = receipts.slice(0, limit);

    const enrichedReceipts = await Promise.all(
      receipts.map(async (receipt) => {
        const items = await db.goods_receipt_items
          .where('goods_receipt_id')
          .equals(receipt.id)
          .toArray();

        const totalValue = items.reduce((sum, item) => sum + ((item.unit_cost || 0) * (item.quantity_received || 0)), 0);

        return {
          ...receipt,
          itemCount: items.length,
          totalValue,
        };
      })
    );

    return enrichedReceipts;
  } catch (error) {
    console.error('Error getting supplier goods receipts:', error);
    throw error;
  }
};

export default {
  getSuppliers,
  getSupplier,
  isSupplierNameAvailable,
  createSupplier,
  updateSupplier,
  toggleSupplierStatus,
  deleteSupplier,
  getSupplierPurchaseHistory,
  getSupplierStats,
  searchSuppliers,
  countActiveSuppliers,
  getSupplierPerformance,
  getSupplierPurchaseOrders,
  getSupplierGoodsReceipts,
};
