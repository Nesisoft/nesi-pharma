import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';

/**
 * Customer Service - Phase 2: API-First with IndexedDB Cache
 *
 * All customer operations go through the backend API first.
 * IndexedDB is used as cache for offline support.
 */

// Get all customers for an organization
export const getCustomers = async (organizationId, options = {}) => {
  try {
    if (!organizationId) {
      console.warn('getCustomers: organizationId is required');
      return [];
    }

    const { searchTerm, sortBy = 'created_at', sortOrder = 'desc' } = options;

    // Try API first
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.customers.list({
          search: searchTerm,
          limit: 1000,
        });

        const customers = response.data;

        // Cache in IndexedDB
        for (const customer of customers) {
          await db.customers.put(customer);
        }

        return customers;
      } catch (apiError) {
        console.warn('API getCustomers failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB cache
    let customers = await db.customers
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Filter by search term
    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      customers = customers.filter(c =>
        c.full_name?.toLowerCase().includes(search) ||
        c.phone?.toLowerCase().includes(search) ||
        c.email?.toLowerCase().includes(search)
      );
    }

    // Sort
    customers.sort((a, b) => {
      const aVal = a[sortBy] || '';
      const bVal = b[sortBy] || '';
      if (sortOrder === 'asc') {
        return aVal > bVal ? 1 : -1;
      }
      return aVal < bVal ? 1 : -1;
    });

    return customers;
  } catch (error) {
    console.error('Error getting customers:', error);
    throw error;
  }
};

// Get a single customer by ID
export const getCustomer = async (customerId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.customers.get(customerId);
        const customer = response.data;

        // Cache in IndexedDB
        await db.customers.put(customer);

        return customer;
      } catch (apiError) {
        if (apiError.status === 404) {
          return null;
        }
        console.warn('API getCustomer failed, using cache:', apiError.message);
      }
    }

    return await db.customers.get(customerId);
  } catch (error) {
    console.error('Error getting customer:', error);
    throw error;
  }
};

// Create a new customer
export const createCustomer = async (organizationId, customerData, userId = null, branchId = null) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      const response = await api.customers.create({
        ...customerData,
        organization_id: organizationId,
      });

      const customer = response.data;

      // Cache in IndexedDB
      await db.customers.put(customer);

      return customer;
    }

    // Offline: create locally
    const customer = {
      id: generateId(),
      organization_id: organizationId,
      full_name: customerData.full_name,
      phone: customerData.phone || null,
      email: customerData.email || null,
      address: customerData.address || null,
      date_of_birth: customerData.date_of_birth || null,
      gender: customerData.gender || null,
      notes: customerData.notes || null,
      loyalty_points: 0,
      total_purchases: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    };

    await db.customers.add(customer);

    // Log customer creation
    if (userId) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.CUSTOMER,
        entityId: customer.id,
        action: ACTION_TYPES.CREATE,
        description: `Created customer: ${customer.full_name}`,
        newValues: {
          full_name: customer.full_name,
          phone: customer.phone,
          email: customer.email,
        },
      });
    }

    return customer;
  } catch (error) {
    console.error('Error creating customer:', error);
    throw error;
  }
};

// Update a customer
export const updateCustomer = async (customerId, customerData, userId = null, branchId = null) => {
  try {
    if (!customerId) {
      throw new Error('Customer ID is required');
    }

    const oldCustomer = await getCustomer(customerId);
    if (!oldCustomer) {
      throw new Error('Customer not found');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      const response = await api.customers.update(customerId, customerData);
      const updatedCustomer = response.data;

      // Update cache
      await db.customers.put(updatedCustomer);

      return updatedCustomer;
    }

    // Offline: update locally
    const updates = {
      ...customerData,
      updated_at: now(),
    };
    delete updates.id;
    delete updates.organization_id;
    delete updates.created_at;

    await db.customers.update(customerId, updates);
    const updatedCustomer = await getCustomer(customerId);

    // Log customer update
    if (userId) {
      await logAuditEvent({
        organizationId: oldCustomer.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.CUSTOMER,
        entityId: customerId,
        action: ACTION_TYPES.UPDATE,
        description: `Updated customer: ${updatedCustomer.full_name}`,
        oldValues: {
          full_name: oldCustomer.full_name,
          phone: oldCustomer.phone,
          email: oldCustomer.email,
        },
        newValues: {
          full_name: updatedCustomer.full_name,
          phone: updatedCustomer.phone,
          email: updatedCustomer.email,
        },
      });
    }

    return updatedCustomer;
  } catch (error) {
    console.error('Error updating customer:', error);
    throw error;
  }
};

// Delete a customer (soft delete by deactivating)
export const deleteCustomer = async (customerId, userId = null, branchId = null) => {
  try {
    if (!customerId) {
      throw new Error('Customer ID is required');
    }

    const customer = await getCustomer(customerId);
    if (!customer) {
      throw new Error('Customer not found');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      await api.customers.delete(customerId);
    }

    // Update local cache
    await db.customers.update(customerId, {
      is_active: 0,
      updated_at: now(),
    });

    // Log customer deletion
    if (userId) {
      await logAuditEvent({
        organizationId: customer.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.CUSTOMER,
        entityId: customerId,
        action: ACTION_TYPES.DELETE,
        description: `Deleted customer: ${customer.full_name}`,
        oldValues: {
          full_name: customer.full_name,
          phone: customer.phone,
          email: customer.email,
        },
      });
    }

    return true;
  } catch (error) {
    console.error('Error deleting customer:', error);
    throw error;
  }
};

// Get customer purchase history
export const getCustomerPurchaseHistory = async (customerId, branchId) => {
  try {
    // Get all sales for this customer
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.customer_id === customerId)
      .reverse()
      .sortBy('created_at');

    // Get sale items for each sale
    const salesWithItems = await Promise.all(
      sales.map(async (sale) => {
        const items = await db.sale_items
          .where('sale_id')
          .equals(sale.id)
          .toArray();

        // Get product names
        const itemsWithProducts = await Promise.all(
          items.map(async (item) => {
            const product = await db.products.get(item.product_id);
            return {
              ...item,
              product_name: product?.name || 'Unknown Product',
            };
          })
        );

        return {
          ...sale,
          items: itemsWithProducts,
        };
      })
    );

    return salesWithItems;
  } catch (error) {
    console.error('Error getting customer purchase history:', error);
    throw error;
  }
};

// Get customer statistics
export const getCustomerStats = async (customerId, branchId) => {
  try {
    const sales = await db.sales
      .where('branch_id')
      .equals(branchId)
      .filter(sale => sale.customer_id === customerId && sale.status === 'completed')
      .toArray();

    const totalSpent = sales.reduce((sum, sale) => sum + (sale.total_amount || 0), 0);
    const totalTransactions = sales.length;
    const averageTransaction = totalTransactions > 0 ? totalSpent / totalTransactions : 0;

    // Find last purchase
    const sortedSales = sales.sort((a, b) =>
      new Date(b.sale_date) - new Date(a.sale_date)
    );
    const lastPurchase = sortedSales[0]?.sale_date || null;

    return {
      totalSpent,
      totalTransactions,
      averageTransaction,
      lastPurchase,
    };
  } catch (error) {
    console.error('Error getting customer stats:', error);
    throw error;
  }
};

// Search customers by phone or name
export const searchCustomers = async (organizationId, searchTerm) => {
  try {
    if (!searchTerm || searchTerm.length < 2) return [];

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.customers.list({
          search: searchTerm,
          is_active: 1,
          limit: 10,
        });
        return response.data;
      } catch (apiError) {
        console.warn('API searchCustomers failed, using cache:', apiError.message);
      }
    }

    const search = searchTerm.toLowerCase();
    const customers = await db.customers
      .where('organization_id')
      .equals(organizationId)
      .filter(c =>
        c.is_active === 1 && (
          c.full_name?.toLowerCase().includes(search) ||
          c.phone?.includes(search)
        )
      )
      .limit(10)
      .toArray();

    return customers;
  } catch (error) {
    console.error('Error searching customers:', error);
    throw error;
  }
};

export default {
  getCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  getCustomerPurchaseHistory,
  getCustomerStats,
  searchCustomers,
};
