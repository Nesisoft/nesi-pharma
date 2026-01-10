/**
 * Unified Data Service - Tier-Based Data Access
 *
 * This service provides a unified interface for data access that
 * automatically handles caching based on subscription tier:
 *
 * - Basic/Standard/Professional(Local): Direct API only
 * - Professional(Online)/Enterprise: API + IndexedDB cache
 *
 * SECURITY: Frontend NEVER sends organization_id or branch_id.
 * Backend derives these from JWT (req.user).
 */

import { api } from '@/api/client';
import db, { generateId, now } from '@/services/database/db';
import { isCachingEnabled, getDataAccessConfig } from '@/config/dataAccess';

/**
 * Fields that should never be sent from frontend (security)
 */
const PROTECTED_FIELDS = ['organization_id', 'branch_id'];

/**
 * Remove protected fields from data before sending to API
 */
function sanitizeData(data) {
  if (!data || typeof data !== 'object') return data;

  const sanitized = { ...data };
  PROTECTED_FIELDS.forEach(field => {
    delete sanitized[field];
  });
  return sanitized;
}

/**
 * Create a data service for an entity
 */
export function createDataService(config) {
  const {
    endpoint,           // API endpoint (e.g., '/products')
    tableName,          // IndexedDB table name (e.g., 'products')
    idField = 'id',     // ID field name
    orgField = null,    // Organization field (for cache filtering)
    branchField = null, // Branch field (for cache filtering)
  } = config;

  return {
    /**
     * List all records
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async list(params = {}) {
      // Sanitize params - never send org_id/branch_id
      const sanitizedParams = sanitizeData(params);

      // Always fetch from API
      const response = await api.get(endpoint, sanitizedParams);
      const data = response.data || [];

      // If caching is enabled, update cache
      if (isCachingEnabled() && tableName && data.length > 0) {
        try {
          await db[tableName].bulkPut(data);
        } catch (e) {
          console.warn(`Cache update failed for ${tableName}:`, e);
        }
      }

      return data;
    },

    /**
     * Get a single record by ID
     */
    async get(id) {
      // Always fetch from API
      const response = await api.get(`${endpoint}/${id}`);
      const data = response.data;

      // If caching is enabled, update cache
      if (isCachingEnabled() && tableName && data) {
        try {
          await db[tableName].put(data);
        } catch (e) {
          console.warn(`Cache update failed for ${tableName}:`, e);
        }
      }

      return data;
    },

    /**
     * Create a new record
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async create(data) {
      // Sanitize data - never send org_id/branch_id
      const sanitizedData = sanitizeData(data);

      // Always create via API
      const response = await api.post(endpoint, sanitizedData);
      const created = response.data;

      // If caching is enabled, add to cache
      if (isCachingEnabled() && tableName && created) {
        try {
          await db[tableName].put(created);
        } catch (e) {
          console.warn(`Cache update failed for ${tableName}:`, e);
        }
      }

      return created;
    },

    /**
     * Update an existing record
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async update(id, data) {
      // Sanitize data - never send org_id/branch_id
      const sanitizedData = sanitizeData(data);

      // Always update via API
      const response = await api.put(`${endpoint}/${id}`, sanitizedData);
      const updated = response.data;

      // If caching is enabled, update cache
      if (isCachingEnabled() && tableName && updated) {
        try {
          await db[tableName].put(updated);
        } catch (e) {
          console.warn(`Cache update failed for ${tableName}:`, e);
        }
      }

      return updated;
    },

    /**
     * Delete a record
     */
    async remove(id) {
      // Always delete via API
      await api.delete(`${endpoint}/${id}`);

      // If caching is enabled, remove from cache
      if (isCachingEnabled() && tableName) {
        try {
          await db[tableName].delete(id);
        } catch (e) {
          console.warn(`Cache delete failed for ${tableName}:`, e);
        }
      }

      return true;
    },

    /**
     * Bulk create records
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async bulkCreate(records) {
      // Sanitize each record
      const sanitizedRecords = records.map(r => sanitizeData(r));

      const response = await api.post(`${endpoint}/bulk`, { records: sanitizedRecords });
      const created = response.data || [];

      // If caching is enabled, add to cache
      if (isCachingEnabled() && tableName && created.length > 0) {
        try {
          await db[tableName].bulkPut(created);
        } catch (e) {
          console.warn(`Cache bulk update failed for ${tableName}:`, e);
        }
      }

      return created;
    },

    /**
     * Search/filter records (always from API)
     */
    async search(params) {
      return this.list(params);
    },

    /**
     * Count records
     */
    async count(params = {}) {
      const response = await api.get(`${endpoint}/count`, params);
      return response.data?.count || 0;
    },

    /**
     * Get from cache only (for offline scenarios in cached tiers)
     * Returns empty array if caching is disabled
     */
    async getFromCache(filters = {}) {
      if (!isCachingEnabled() || !tableName) {
        return [];
      }

      try {
        let query = db[tableName];

        // Apply organization filter if applicable
        if (orgField && filters[orgField]) {
          query = query.where(orgField).equals(filters[orgField]);
        } else if (branchField && filters[branchField]) {
          query = query.where(branchField).equals(filters[branchField]);
        }

        const data = await query.toArray();

        // Apply additional filters
        return data.filter(item => {
          for (const [key, value] of Object.entries(filters)) {
            if (key === orgField || key === branchField) continue;
            if (item[key] !== value) return false;
          }
          return true;
        });
      } catch (e) {
        console.warn(`Cache read failed for ${tableName}:`, e);
        return [];
      }
    },
  };
}

/**
 * Pre-configured data services for all entities
 */
export const dataServices = {
  // Products
  products: createDataService({
    endpoint: '/products',
    tableName: 'products',
    orgField: 'organization_id',
  }),

  // Product Categories
  productCategories: createDataService({
    endpoint: '/product-categories',
    tableName: 'product_categories',
    orgField: 'organization_id',
  }),

  // Customers
  customers: createDataService({
    endpoint: '/customers',
    tableName: 'customers',
    orgField: 'organization_id',
  }),

  // Suppliers
  suppliers: createDataService({
    endpoint: '/suppliers',
    tableName: 'suppliers',
    orgField: 'organization_id',
  }),

  // Users
  users: createDataService({
    endpoint: '/users',
    tableName: 'users',
    orgField: 'organization_id',
  }),

  // Branches
  branches: createDataService({
    endpoint: '/branches',
    tableName: 'branches',
    orgField: 'organization_id',
  }),

  // Inventory
  inventory: createDataService({
    endpoint: '/inventory',
    tableName: 'inventory',
    branchField: 'branch_id',
  }),

  // Sales
  sales: createDataService({
    endpoint: '/sales',
    tableName: 'sales',
    branchField: 'branch_id',
  }),

  // Sale Items (nested under sales)
  saleItems: createDataService({
    endpoint: '/sales',
    tableName: 'sale_items',
  }),

  // Returns
  returns: createDataService({
    endpoint: '/returns',
    tableName: 'returns',
    branchField: 'branch_id',
  }),

  // Prescriptions
  prescriptions: createDataService({
    endpoint: '/prescriptions',
    tableName: 'prescriptions',
    orgField: 'organization_id',
    branchField: 'branch_id',
  }),

  // Purchase Orders
  purchaseOrders: createDataService({
    endpoint: '/purchase-orders',
    tableName: 'purchase_orders',
    orgField: 'organization_id',
    branchField: 'branch_id',
  }),

  // Goods Receipts
  goodsReceipts: createDataService({
    endpoint: '/goods-receipts',
    tableName: 'goods_receipts',
    orgField: 'organization_id',
    branchField: 'branch_id',
  }),

  // Supplier Invoices
  supplierInvoices: createDataService({
    endpoint: '/supplier-invoices',
    tableName: 'supplier_invoices',
    orgField: 'organization_id',
    branchField: 'branch_id',
  }),

  // Supplier Payments
  supplierPayments: createDataService({
    endpoint: '/supplier-payments',
    tableName: 'supplier_payments',
    orgField: 'organization_id',
    branchField: 'branch_id',
  }),

  // Cash Sessions
  cashSessions: createDataService({
    endpoint: '/cash-sessions',
    tableName: 'cash_sessions',
    branchField: 'branch_id',
  }),

  // Held Carts
  heldCarts: createDataService({
    endpoint: '/held-carts',
    tableName: 'held_carts',
    branchField: 'branch_id',
  }),

  // Audit Logs
  auditLogs: createDataService({
    endpoint: '/audit-logs',
    tableName: 'audit_logs',
    orgField: 'organization_id',
  }),

  // Notifications
  notifications: createDataService({
    endpoint: '/notifications',
    tableName: 'notifications',
    orgField: 'organization_id',
  }),
};

/**
 * Get a data service by name
 */
export function getDataService(name) {
  return dataServices[name] || null;
}

/**
 * Check if current tier uses caching
 */
export function usesCaching() {
  return isCachingEnabled();
}

export default dataServices;
