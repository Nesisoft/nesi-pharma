/**
 * Supplier Service - API-Only Mode
 *
 * All supplier operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

/**
 * Get all suppliers for an organization
 * Note: organization_id is derived from JWT on backend
 */
export const getSuppliers = async (organizationId, options = {}) => {
  try {
    const { searchTerm, includeInactive = false } = options;

    const response = await api.suppliers.list({
      search: searchTerm,
      is_active: includeInactive ? undefined : 1,
      limit: 1000,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting suppliers:', error);
    throw error;
  }
};

/**
 * Get a single supplier by ID
 */
export const getSupplier = async (supplierId) => {
  try {
    const response = await api.suppliers.get(supplierId);
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      return null;
    }
    console.error('Error getting supplier:', error);
    throw error;
  }
};

/**
 * Check if supplier name is available
 */
export const isSupplierNameAvailable = async (organizationId, name, excludeSupplierId = null) => {
  try {
    const response = await api.get('/suppliers/check-name', {
      name,
      exclude_id: excludeSupplierId,
    });
    return response.data?.available ?? true;
  } catch (error) {
    console.error('Error checking supplier name:', error);
    return true; // Allow creation on error
  }
};

/**
 * Create a new supplier
 * Note: organization_id is derived from JWT on backend
 */
export const createSupplier = async (organizationId, supplierData, userId = null, branchId = null) => {
  try {
    if (!supplierData.name?.trim()) {
      throw new Error('Supplier name is required');
    }

    const response = await api.suppliers.create({
      name: supplierData.name.trim(),
      contact_person: supplierData.contact_person?.trim() || null,
      phone: supplierData.phone?.trim() || null,
      email: supplierData.email?.trim().toLowerCase() || null,
      address: supplierData.address?.trim() || null,
      notes: supplierData.notes?.trim() || null,
      payment_terms: supplierData.payment_terms?.trim() || null,
    });

    return response.data;
  } catch (error) {
    console.error('Error creating supplier:', error);
    throw error;
  }
};

/**
 * Update a supplier
 */
export const updateSupplier = async (supplierId, supplierData, userId = null, branchId = null) => {
  try {
    if (!supplierId) {
      throw new Error('Supplier ID is required');
    }

    const response = await api.suppliers.update(supplierId, {
      name: supplierData.name?.trim(),
      contact_person: supplierData.contact_person?.trim() || null,
      phone: supplierData.phone?.trim() || null,
      email: supplierData.email?.trim().toLowerCase() || null,
      address: supplierData.address?.trim() || null,
      notes: supplierData.notes?.trim() || null,
      payment_terms: supplierData.payment_terms?.trim() || null,
    });

    return response.data;
  } catch (error) {
    console.error('Error updating supplier:', error);
    throw error;
  }
};

/**
 * Toggle supplier active status
 */
export const toggleSupplierStatus = async (supplierId, userId = null, branchId = null) => {
  try {
    const response = await api.put(`/suppliers/${supplierId}/toggle-status`);
    return response.data?.is_active;
  } catch (error) {
    console.error('Error toggling supplier status:', error);
    throw error;
  }
};

/**
 * Delete supplier (soft delete)
 */
export const deleteSupplier = async (supplierId, userId = null, branchId = null) => {
  try {
    if (!supplierId) {
      throw new Error('Supplier ID is required');
    }

    await api.suppliers.delete(supplierId);
    return true;
  } catch (error) {
    console.error('Error deleting supplier:', error);
    throw error;
  }
};

/**
 * Get supplier purchase history
 */
export const getSupplierPurchaseHistory = async (supplierId, branchId, limit = 50) => {
  try {
    const response = await api.get(`/suppliers/${supplierId}/purchases`, { limit });
    return response.data || [];
  } catch (error) {
    console.error('Error getting supplier purchase history:', error);
    throw error;
  }
};

/**
 * Get supplier statistics
 */
export const getSupplierStats = async (supplierId, branchId) => {
  try {
    const response = await api.get(`/suppliers/${supplierId}/stats`);
    return response.data || {
      totalPurchases: 0,
      totalValue: 0,
      totalQuantity: 0,
      uniqueProducts: 0,
      lastPurchase: null,
    };
  } catch (error) {
    console.error('Error getting supplier stats:', error);
    throw error;
  }
};

/**
 * Search suppliers by name
 */
export const searchSuppliers = async (organizationId, searchTerm) => {
  try {
    if (!searchTerm || searchTerm.length < 2) return [];

    const response = await api.suppliers.list({
      search: searchTerm,
      is_active: 1,
      limit: 10,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error searching suppliers:', error);
    throw error;
  }
};

/**
 * Count active suppliers for an organization
 */
export const countActiveSuppliers = async (organizationId) => {
  try {
    const response = await api.get('/suppliers/count', { is_active: 1 });
    return response.data?.count || 0;
  } catch (error) {
    console.error('Error counting suppliers:', error);
    throw error;
  }
};

/**
 * Get supplier performance metrics
 */
export const getSupplierPerformance = async (supplierId, branchId) => {
  try {
    const response = await api.get(`/suppliers/${supplierId}/performance`);
    return response.data || {
      totalOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      pendingOrders: 0,
      completionRate: 0,
      avgDeliveryDays: 'N/A',
      totalGoodsValue: 0,
      totalOrdersValue: 0,
      recentOrders: 0,
      recentReceipts: 0,
      totalReceipts: 0,
    };
  } catch (error) {
    console.error('Error getting supplier performance:', error);
    throw error;
  }
};

/**
 * Get purchase order history for a supplier
 */
export const getSupplierPurchaseOrders = async (supplierId, branchId, limit = 20) => {
  try {
    const response = await api.get(`/suppliers/${supplierId}/purchase-orders`, { limit });
    return response.data || [];
  } catch (error) {
    console.error('Error getting supplier purchase orders:', error);
    throw error;
  }
};

/**
 * Get goods receiving history for a supplier
 */
export const getSupplierGoodsReceipts = async (supplierId, branchId, limit = 20) => {
  try {
    const response = await api.get(`/suppliers/${supplierId}/goods-receipts`, { limit });
    return response.data || [];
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
