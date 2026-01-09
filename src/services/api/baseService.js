/**
 * Base Service Factory - Phase 4: Service Abstraction
 *
 * Creates standardized API service wrappers with consistent patterns:
 * - API-first with IndexedDB cache fallback
 * - Automatic cache updates
 * - Error handling
 * - Offline support
 */

import { api, isBackendAvailable } from '../../api/client';
import db from '../database/db';

/**
 * Create a base service for an entity
 * @param {Object} config - Service configuration
 * @param {string} config.endpoint - API endpoint (e.g., '/products')
 * @param {string} config.tableName - IndexedDB table name (e.g., 'products')
 * @param {string} config.idField - ID field name (default: 'id')
 * @param {string} config.orgField - Organization ID field (default: 'organization_id')
 * @param {string} config.branchField - Branch ID field (optional)
 * @returns {Object} Service methods
 */
export function createBaseService(config) {
  const {
    endpoint,
    tableName,
    idField = 'id',
    orgField = 'organization_id',
    branchField = null,
  } = config;

  // Get the IndexedDB table
  const getTable = () => db[tableName];

  /**
   * List all entities with optional filters
   */
  const list = async (filters = {}) => {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.get(endpoint, filters);
        const items = response.data || [];

        // Cache in IndexedDB
        if (items.length > 0 && getTable()) {
          await getTable().bulkPut(items);
        }

        return items;
      } catch (error) {
        console.warn(`API ${endpoint} list failed, using cache:`, error.message);
      }
    }

    // Fallback to IndexedDB
    const table = getTable();
    if (!table) return [];

    let query = table;

    // Apply organization filter
    if (filters[orgField]) {
      query = table.where(orgField).equals(filters[orgField]);
    }

    let items = await query.toArray();

    // Apply additional filters
    if (filters.is_active !== undefined) {
      items = items.filter(item => item.is_active === filters.is_active);
    }

    if (branchField && filters[branchField]) {
      items = items.filter(item => item[branchField] === filters[branchField]);
    }

    // Apply search filter if provided
    if (filters.search) {
      const search = filters.search.toLowerCase();
      items = items.filter(item =>
        item.name?.toLowerCase().includes(search) ||
        item.full_name?.toLowerCase().includes(search)
      );
    }

    // Sort by created_at descending (newest first)
    items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // Apply pagination
    if (filters.limit) {
      const offset = filters.offset || 0;
      items = items.slice(offset, offset + filters.limit);
    }

    return items;
  };

  /**
   * Get a single entity by ID
   */
  const get = async (id) => {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.get(`${endpoint}/${id}`);
        const item = response.data;

        // Cache in IndexedDB
        if (item && getTable()) {
          await getTable().put(item);
        }

        return item;
      } catch (error) {
        if (error.status === 404) {
          return null;
        }
        console.warn(`API ${endpoint}/${id} get failed, using cache:`, error.message);
      }
    }

    // Fallback to IndexedDB
    const table = getTable();
    if (!table) return null;

    return await table.get(id);
  };

  /**
   * Create a new entity
   */
  const create = async (data) => {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.post(endpoint, data);
        const item = response.data;

        // Cache in IndexedDB
        if (item && getTable()) {
          await getTable().put(item);
        }

        return item;
      } catch (error) {
        console.warn(`API ${endpoint} create failed:`, error.message);
        throw error;
      }
    }

    // Offline: Cannot create without backend for most entities
    throw new Error('Cannot create records while offline. Please check your connection.');
  };

  /**
   * Update an existing entity
   */
  const update = async (id, data) => {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.put(`${endpoint}/${id}`, data);
        const item = response.data;

        // Cache in IndexedDB
        if (item && getTable()) {
          await getTable().put(item);
        }

        return item;
      } catch (error) {
        console.warn(`API ${endpoint}/${id} update failed:`, error.message);
        throw error;
      }
    }

    // Offline: Cannot update without backend
    throw new Error('Cannot update records while offline. Please check your connection.');
  };

  /**
   * Delete an entity (soft delete)
   */
  const remove = async (id) => {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        await api.delete(`${endpoint}/${id}`);

        // Update cache (soft delete)
        const table = getTable();
        if (table) {
          const existing = await table.get(id);
          if (existing) {
            await table.update(id, { is_active: 0 });
          }
        }

        return true;
      } catch (error) {
        console.warn(`API ${endpoint}/${id} delete failed:`, error.message);
        throw error;
      }
    }

    throw new Error('Cannot delete records while offline. Please check your connection.');
  };

  /**
   * Search entities by term
   */
  const search = async (searchTerm, filters = {}) => {
    return list({ ...filters, search: searchTerm });
  };

  /**
   * Get count of entities
   */
  const count = async (filters = {}) => {
    const items = await list(filters);
    return items.length;
  };

  /**
   * Check if entity exists
   */
  const exists = async (id) => {
    const item = await get(id);
    return item !== null;
  };

  /**
   * Bulk create entities
   */
  const bulkCreate = async (items) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot create records while offline. Please check your connection.');
    }

    const results = [];
    const errors = [];

    for (const item of items) {
      try {
        const result = await create(item);
        results.push(result);
      } catch (error) {
        errors.push({ item, error: error.message });
      }
    }

    return { results, errors };
  };

  /**
   * Refresh cache from server
   */
  const refreshCache = async (filters = {}) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      return false;
    }

    try {
      const response = await api.get(endpoint, filters);
      const items = response.data || [];

      if (items.length > 0 && getTable()) {
        await getTable().bulkPut(items);
      }

      return true;
    } catch (error) {
      console.warn(`Failed to refresh cache for ${tableName}:`, error.message);
      return false;
    }
  };

  /**
   * Clear local cache
   */
  const clearCache = async () => {
    const table = getTable();
    if (table) {
      await table.clear();
    }
  };

  return {
    list,
    get,
    create,
    update,
    remove,
    delete: remove, // Alias
    search,
    count,
    exists,
    bulkCreate,
    refreshCache,
    clearCache,
  };
}

/**
 * Create an extended service with custom methods
 * @param {Object} config - Service configuration
 * @param {Function} extensions - Function that receives base service and returns extensions
 */
export function createExtendedService(config, extensions) {
  const baseService = createBaseService(config);
  const customMethods = extensions ? extensions(baseService, config) : {};

  return {
    ...baseService,
    ...customMethods,
  };
}

export default {
  createBaseService,
  createExtendedService,
};
