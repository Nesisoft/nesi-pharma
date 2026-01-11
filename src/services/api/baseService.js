/**
 * Base Service Factory - API-Only Mode
 *
 * Creates standardized API service wrappers with consistent patterns:
 * - API-only operations (no local cache)
 * - Error handling
 * - Connection status awareness
 */

import { api, isBackendAvailable } from '../../api/client';

/**
 * Create a base service for an entity
 * @param {Object} config - Service configuration
 * @param {string} config.endpoint - API endpoint (e.g., '/products')
 * @param {string} config.idField - ID field name (default: 'id')
 * @returns {Object} Service methods
 */
export function createBaseService(config) {
  const {
    endpoint,
    idField = 'id',
  } = config;

  /**
   * List all entities with optional filters
   */
  const list = async (filters = {}) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot fetch data while offline. Please check your connection.');
    }

    const response = await api.get(endpoint, filters);
    return response.data || [];
  };

  /**
   * Get a single entity by ID
   */
  const get = async (id) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot fetch data while offline. Please check your connection.');
    }

    const response = await api.get(`${endpoint}/${id}`);
    return response.data;
  };

  /**
   * Create a new entity
   */
  const create = async (data) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot create records while offline. Please check your connection.');
    }

    const response = await api.post(endpoint, data);
    return response.data;
  };

  /**
   * Update an existing entity
   */
  const update = async (id, data) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot update records while offline. Please check your connection.');
    }

    const response = await api.put(`${endpoint}/${id}`, data);
    return response.data;
  };

  /**
   * Delete an entity (soft delete)
   */
  const remove = async (id) => {
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot delete records while offline. Please check your connection.');
    }

    await api.delete(`${endpoint}/${id}`);
    return true;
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
    const backendAvailable = await isBackendAvailable();

    if (!backendAvailable) {
      throw new Error('Cannot fetch data while offline. Please check your connection.');
    }

    const response = await api.get(`${endpoint}/count`, filters);
    return response.data?.count || 0;
  };

  /**
   * Check if entity exists
   */
  const exists = async (id) => {
    try {
      const item = await get(id);
      return item !== null;
    } catch {
      return false;
    }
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
