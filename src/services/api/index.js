/**
 * API Services Index - Phase 4: Service Abstraction
 *
 * Export all entity services created with the base service factory.
 * Each service follows the API-first pattern with IndexedDB cache.
 */

import { createExtendedService } from './baseService';
import { api, isBackendAvailable } from '../../api/client';
import db, { generateId, now } from '../database/db';

// ============================================================================
// PRODUCTS SERVICE
// ============================================================================
export const productsService = createExtendedService(
  {
    endpoint: '/products',
    tableName: 'products',
    orgField: 'organization_id',
  },
  (base) => ({
    // Get products with category info
    listWithCategories: async (organizationId) => {
      const products = await base.list({ organization_id: organizationId, is_active: 1 });

      // Enrich with category names
      const enriched = await Promise.all(
        products.map(async (product) => {
          if (product.category_id) {
            const category = await db.product_categories?.get(product.category_id);
            return { ...product, category_name: category?.name || 'Uncategorized' };
          }
          return { ...product, category_name: 'Uncategorized' };
        })
      );

      return enriched;
    },

    // Search products by name, barcode, or generic name
    searchProducts: async (organizationId, searchTerm) => {
      const products = await base.list({ organization_id: organizationId, is_active: 1 });
      const term = searchTerm.toLowerCase();

      return products.filter(p =>
        p.name?.toLowerCase().includes(term) ||
        p.generic_name?.toLowerCase().includes(term) ||
        p.barcode?.includes(searchTerm)
      );
    },

    // Get product by barcode
    getByBarcode: async (organizationId, barcode) => {
      const products = await base.list({ organization_id: organizationId });
      return products.find(p => p.barcode === barcode) || null;
    },
  })
);

// ============================================================================
// CUSTOMERS SERVICE
// ============================================================================
export const customersService = createExtendedService(
  {
    endpoint: '/customers',
    tableName: 'customers',
    orgField: 'organization_id',
  },
  (base) => ({
    // Search by name or phone
    searchCustomers: async (organizationId, searchTerm) => {
      const customers = await base.list({ organization_id: organizationId, is_active: 1 });
      const term = searchTerm.toLowerCase();

      return customers.filter(c =>
        c.full_name?.toLowerCase().includes(term) ||
        c.phone?.includes(searchTerm)
      );
    },

    // Get customer statistics
    getStats: async (customerId) => {
      const customer = await base.get(customerId);
      if (!customer) return null;

      // Get purchase history from local cache
      const sales = await db.sales?.where('customer_id').equals(customerId).toArray() || [];

      return {
        ...customer,
        total_orders: sales.length,
        total_spent: sales.reduce((sum, s) => sum + (s.total_amount || 0), 0),
        last_order_date: sales.length > 0
          ? sales.sort((a, b) => new Date(b.sale_date) - new Date(a.sale_date))[0].sale_date
          : null,
      };
    },
  })
);

// ============================================================================
// SUPPLIERS SERVICE
// ============================================================================
export const suppliersService = createExtendedService(
  {
    endpoint: '/suppliers',
    tableName: 'suppliers',
    orgField: 'organization_id',
  },
  (base) => ({
    // Get supplier with account balance
    getWithBalance: async (supplierId) => {
      const supplier = await base.get(supplierId);
      if (!supplier) return null;

      // Get account from local cache
      const account = await db.supplier_accounts
        ?.where('supplier_id')
        .equals(supplierId)
        .first();

      return {
        ...supplier,
        total_invoiced: account?.total_invoiced || 0,
        total_paid: account?.total_paid || 0,
        balance_due: account?.balance_due || 0,
      };
    },

    // Toggle supplier active status
    toggleStatus: async (supplierId) => {
      const supplier = await base.get(supplierId);
      if (!supplier) throw new Error('Supplier not found');

      return base.update(supplierId, {
        is_active: supplier.is_active === 1 ? 0 : 1,
      });
    },
  })
);

// ============================================================================
// CATEGORIES SERVICE
// ============================================================================
export const categoriesService = createExtendedService(
  {
    endpoint: '/product-categories',
    tableName: 'product_categories',
    orgField: 'organization_id',
  },
  (base) => ({
    // Get categories with product counts
    listWithCounts: async (organizationId) => {
      const categories = await base.list({ organization_id: organizationId, is_active: 1 });

      // Get product counts
      const enriched = await Promise.all(
        categories.map(async (category) => {
          const products = await db.products
            ?.where('category_id')
            .equals(category.id)
            .count() || 0;

          return { ...category, product_count: products };
        })
      );

      return enriched;
    },
  })
);

// ============================================================================
// USERS SERVICE
// ============================================================================
export const usersService = createExtendedService(
  {
    endpoint: '/users',
    tableName: 'users',
    orgField: 'organization_id',
  },
  (base) => ({
    // Get users by role
    listByRole: async (organizationId, role) => {
      const users = await base.list({ organization_id: organizationId, is_active: 1 });
      return users.filter(u => u.role === role);
    },

    // Get user by username
    getByUsername: async (username) => {
      const users = await db.users?.where('username').equals(username.toLowerCase()).toArray() || [];
      return users[0] || null;
    },
  })
);

// ============================================================================
// BRANCHES SERVICE
// ============================================================================
export const branchesService = createExtendedService(
  {
    endpoint: '/branches',
    tableName: 'branches',
    orgField: 'organization_id',
  },
  (base) => ({
    // Get main branch
    getMainBranch: async (organizationId) => {
      const branches = await base.list({ organization_id: organizationId });
      return branches.find(b => b.is_main === 1) || branches[0] || null;
    },
  })
);

// ============================================================================
// INVENTORY SERVICE
// ============================================================================
export const inventoryService = createExtendedService(
  {
    endpoint: '/inventory',
    tableName: 'inventory',
    branchField: 'branch_id',
  },
  (base, config) => ({
    // Get inventory for a product
    getByProduct: async (branchId, productId) => {
      const backendAvailable = await isBackendAvailable();

      if (backendAvailable) {
        try {
          const response = await api.get(`/inventory/product/${productId}`, { branch_id: branchId });
          return response.data || [];
        } catch (error) {
          console.warn('API inventory/product failed, using cache:', error.message);
        }
      }

      return await db.inventory
        ?.where({ branch_id: branchId, product_id: productId })
        .toArray() || [];
    },

    // Get total stock for a product across all batches
    getTotalStock: async (branchId, productId) => {
      const batches = await inventoryService.getByProduct(branchId, productId);
      return batches.reduce((sum, b) => sum + (b.quantity_in_stock || 0), 0);
    },

    // Get expiring items
    getExpiring: async (branchId, daysAhead = 90) => {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() + daysAhead);

      const inventory = await base.list({ branch_id: branchId });

      return inventory.filter(item => {
        if (!item.expiry_date) return false;
        const expiryDate = new Date(item.expiry_date);
        return expiryDate <= cutoffDate && item.quantity_in_stock > 0;
      }).sort((a, b) => new Date(a.expiry_date) - new Date(b.expiry_date));
    },

    // Get low stock items
    getLowStock: async (branchId) => {
      const inventory = await base.list({ branch_id: branchId });

      // Group by product and check against reorder level
      const productStock = {};
      for (const item of inventory) {
        if (!productStock[item.product_id]) {
          productStock[item.product_id] = 0;
        }
        productStock[item.product_id] += item.quantity_in_stock || 0;
      }

      const lowStockItems = [];
      for (const [productId, totalStock] of Object.entries(productStock)) {
        const product = await db.products?.get(productId);
        if (product && totalStock <= (product.reorder_level || 10)) {
          lowStockItems.push({
            product_id: productId,
            product_name: product.name,
            total_stock: totalStock,
            reorder_level: product.reorder_level || 10,
          });
        }
      }

      return lowStockItems.sort((a, b) => a.total_stock - b.total_stock);
    },
  })
);

// ============================================================================
// SALES SERVICE
// ============================================================================
export const salesService = createExtendedService(
  {
    endpoint: '/sales',
    tableName: 'sales',
    branchField: 'branch_id',
  },
  (base) => ({
    // Get sales summary for a period
    getSummary: async (branchId, startDate, endDate) => {
      const sales = await base.list({
        branch_id: branchId,
        start_date: startDate,
        end_date: endDate,
        status: 'completed',
      });

      return {
        total_sales: sales.length,
        total_revenue: sales.reduce((sum, s) => sum + (s.total_amount || 0), 0),
        total_discount: sales.reduce((sum, s) => sum + (s.discount_amount || 0), 0),
        average_sale: sales.length > 0
          ? sales.reduce((sum, s) => sum + (s.total_amount || 0), 0) / sales.length
          : 0,
      };
    },

    // Get today's sales
    getTodaysSales: async (branchId) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      return base.list({
        branch_id: branchId,
        start_date: today.toISOString(),
        limit: 1000,
      });
    },
  })
);

// ============================================================================
// PURCHASE ORDERS SERVICE
// ============================================================================
export const purchaseOrdersService = createExtendedService(
  {
    endpoint: '/purchase-orders',
    tableName: 'purchase_orders',
    orgField: 'organization_id',
    branchField: 'branch_id',
  },
  (base) => ({
    // Approve a PO
    approve: async (poId) => {
      const backendAvailable = await isBackendAvailable();
      if (!backendAvailable) {
        throw new Error('Cannot approve PO while offline');
      }

      const response = await api.post(`/purchase-orders/${poId}/approve`, {});
      if (response.data) {
        await db.purchase_orders?.put(response.data);
      }
      return response.data;
    },

    // Cancel a PO
    cancel: async (poId, reason) => {
      const backendAvailable = await isBackendAvailable();
      if (!backendAvailable) {
        throw new Error('Cannot cancel PO while offline');
      }

      const response = await api.post(`/purchase-orders/${poId}/cancel`, { reason });
      if (response.data) {
        await db.purchase_orders?.put(response.data);
      }
      return response.data;
    },

    // Get pending POs for receiving
    getPending: async (organizationId, branchId) => {
      const orders = await base.list({
        organization_id: organizationId,
        branch_id: branchId,
      });

      return orders.filter(po =>
        ['approved', 'sent', 'partial'].includes(po.status)
      );
    },
  })
);

// ============================================================================
// RETURNS SERVICE
// ============================================================================
export const returnsService = createExtendedService(
  {
    endpoint: '/returns',
    tableName: 'returns',
    branchField: 'branch_id',
  },
  (base) => ({
    // Get returns summary
    getSummary: async (branchId, period = 'today') => {
      const returns = await base.list({ branch_id: branchId });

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

      const filtered = startDate
        ? returns.filter(r => new Date(r.return_date) >= startDate)
        : returns;

      return {
        total_returns: filtered.length,
        total_refunded: filtered.reduce((sum, r) => sum + (r.total_refund_amount || 0), 0),
      };
    },
  })
);

// ============================================================================
// HELD CARTS SERVICE
// ============================================================================
export const heldCartsService = createExtendedService(
  {
    endpoint: '/held-carts',
    tableName: 'held_carts',
    branchField: 'branch_id',
  },
  (base) => ({
    // Restore a held cart (get items and delete)
    restore: async (cartId) => {
      const cart = await base.get(cartId);
      if (!cart) throw new Error('Cart not found');

      await base.remove(cartId);
      return cart.items;
    },

    // Get cart count
    getCount: async (branchId) => {
      const carts = await base.list({ branch_id: branchId });
      return carts.length;
    },
  })
);

// ============================================================================
// PRESCRIPTIONS SERVICE
// ============================================================================
export const prescriptionsService = createExtendedService(
  {
    endpoint: '/prescriptions',
    tableName: 'prescriptions',
    orgField: 'organization_id',
    branchField: 'branch_id',
  },
  (base) => ({
    // Get prescriptions by customer
    getByCustomer: async (customerId) => {
      const prescriptions = await db.prescriptions
        ?.where('customer_id')
        .equals(customerId)
        .toArray() || [];

      return prescriptions.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    },

    // Get pending prescriptions
    getPending: async (branchId) => {
      const prescriptions = await base.list({ branch_id: branchId });
      return prescriptions.filter(p => p.status === 'pending');
    },
  })
);

// ============================================================================
// CASH SESSIONS SERVICE
// ============================================================================
export const cashSessionsService = createExtendedService(
  {
    endpoint: '/cash-sessions',
    tableName: 'cash_sessions',
    branchField: 'branch_id',
  },
  (base) => ({
    // Get current open session
    getCurrent: async (branchId, userId) => {
      const sessions = await base.list({ branch_id: branchId });
      return sessions.find(s => s.status === 'open' && s.user_id === userId) || null;
    },

    // Open a new session
    open: async (data) => {
      const backendAvailable = await isBackendAvailable();

      if (backendAvailable) {
        const response = await api.post('/cash-sessions/open', data);
        if (response.data) {
          await db.cash_sessions?.put(response.data);
        }
        return response.data;
      }

      throw new Error('Cannot open cash session while offline');
    },

    // Close a session
    close: async (sessionId, data) => {
      const backendAvailable = await isBackendAvailable();

      if (backendAvailable) {
        const response = await api.post(`/cash-sessions/${sessionId}/close`, data);
        if (response.data) {
          await db.cash_sessions?.put(response.data);
        }
        return response.data;
      }

      throw new Error('Cannot close cash session while offline');
    },
  })
);

// Export all services
export default {
  products: productsService,
  customers: customersService,
  suppliers: suppliersService,
  categories: categoriesService,
  users: usersService,
  branches: branchesService,
  inventory: inventoryService,
  sales: salesService,
  purchaseOrders: purchaseOrdersService,
  returns: returnsService,
  heldCarts: heldCartsService,
  prescriptions: prescriptionsService,
  cashSessions: cashSessionsService,
};
