/**
 * Unified Data Service - API-Only Mode
 *
 * All data operations go through the backend API.
 * No IndexedDB caching or fallback for Basic/Standard/Professional tiers.
 *
 * SECURITY: Frontend NEVER sends organization_id or branch_id.
 * Backend derives these from JWT (req.user).
 */

import { api } from '@/api/client';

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
    idField = 'id',     // ID field name
  } = config;

  return {
    /**
     * List all records
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async list(params = {}) {
      const sanitizedParams = sanitizeData(params);
      const response = await api.get(endpoint, sanitizedParams);
      return response.data || [];
    },

    /**
     * Get a single record by ID
     */
    async get(id) {
      const response = await api.get(`${endpoint}/${id}`);
      return response.data;
    },

    /**
     * Create a new record
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async create(data) {
      const sanitizedData = sanitizeData(data);
      const response = await api.post(endpoint, sanitizedData);
      return response.data;
    },

    /**
     * Update an existing record
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async update(id, data) {
      const sanitizedData = sanitizeData(data);
      const response = await api.put(`${endpoint}/${id}`, sanitizedData);
      return response.data;
    },

    /**
     * Delete a record
     */
    async remove(id) {
      await api.delete(`${endpoint}/${id}`);
      return true;
    },

    /**
     * Bulk create records
     * Note: organization_id/branch_id are derived from JWT on backend
     */
    async bulkCreate(records) {
      const sanitizedRecords = records.map(r => sanitizeData(r));
      const response = await api.post(`${endpoint}/bulk`, { records: sanitizedRecords });
      return response.data || [];
    },

    /**
     * Search/filter records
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
  };
}

/**
 * Pre-configured data services for all entities
 */
export const dataServices = {
  products: createDataService({ endpoint: '/products' }),
  productCategories: createDataService({ endpoint: '/product-categories' }),
  customers: createDataService({ endpoint: '/customers' }),
  suppliers: createDataService({ endpoint: '/suppliers' }),
  users: createDataService({ endpoint: '/users' }),
  branches: createDataService({ endpoint: '/branches' }),
  inventory: createDataService({ endpoint: '/inventory' }),
  sales: createDataService({ endpoint: '/sales' }),
  saleItems: createDataService({ endpoint: '/sales' }),
  returns: createDataService({ endpoint: '/returns' }),
  prescriptions: createDataService({ endpoint: '/prescriptions' }),
  purchaseOrders: createDataService({ endpoint: '/purchase-orders' }),
  goodsReceipts: createDataService({ endpoint: '/goods-receipts' }),
  supplierInvoices: createDataService({ endpoint: '/supplier-invoices' }),
  supplierPayments: createDataService({ endpoint: '/supplier-payments' }),
  cashSessions: createDataService({ endpoint: '/cash-sessions' }),
  heldCarts: createDataService({ endpoint: '/held-carts' }),
  auditLogs: createDataService({ endpoint: '/audit-logs' }),
  notifications: createDataService({ endpoint: '/notifications' }),
};

/**
 * Get a data service by name
 */
export function getDataService(name) {
  return dataServices[name] || null;
}

export default dataServices;
