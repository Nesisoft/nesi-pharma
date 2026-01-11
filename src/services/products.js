/**
 * Products Service - API-Only Mode
 *
 * All product operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from '../api/client';

/**
 * Get all products for an organization
 * Note: organization_id is derived from JWT on backend
 */
export const getProducts = async (organizationId, options = {}) => {
  try {
    const { searchTerm, categoryId, isActive = 1 } = options;

    const response = await api.products.list({
      search: searchTerm,
      category_id: categoryId,
      is_active: isActive,
      limit: 1000,
    });

    return response.data || [];
  } catch (error) {
    console.error('Error getting products:', error);
    throw error;
  }
};

/**
 * Get a single product by ID
 */
export const getProduct = async (productId) => {
  try {
    const response = await api.products.get(productId);
    return response.data;
  } catch (error) {
    if (error.status === 404) {
      return null;
    }
    console.error('Error getting product:', error);
    throw error;
  }
};

/**
 * Create a new product
 * Note: organization_id is derived from JWT on backend
 */
export const createProduct = async (organizationId, productData, userId = null, branchId = null) => {
  try {
    const response = await api.products.create(productData);
    return response.data;
  } catch (error) {
    console.error('Error creating product:', error);
    throw error;
  }
};

/**
 * Update a product
 */
export const updateProduct = async (productId, productData, userId = null, branchId = null) => {
  try {
    const response = await api.products.update(productId, productData);
    return response.data;
  } catch (error) {
    console.error('Error updating product:', error);
    throw error;
  }
};

/**
 * Delete a product (soft delete)
 */
export const deleteProduct = async (productId, userId = null, branchId = null) => {
  try {
    await api.products.delete(productId);
    return true;
  } catch (error) {
    console.error('Error deleting product:', error);
    throw error;
  }
};

/**
 * Bulk import products from CSV data
 * Note: organization_id is derived from JWT on backend
 */
export const bulkImportProducts = async (productsData, organizationId, userId = null, branchId = null) => {
  if (!productsData || productsData.length === 0) {
    throw new Error('No products to import');
  }

  try {
    const response = await api.post('/products/bulk', {
      products: productsData,
    });

    return response.data || {
      success: 0,
      failed: 0,
      skipped: 0,
      errors: [],
    };
  } catch (error) {
    console.error('Bulk import error:', error);
    throw error;
  }
};

/**
 * Export products to CSV data
 */
export const exportProductsToCSV = async (organizationId, userId = null, branchId = null) => {
  try {
    const response = await api.get('/products/export');
    return response.data || [];
  } catch (error) {
    console.error('Export error:', error);
    throw error;
  }
};

export default {
  getProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  bulkImportProducts,
  exportProductsToCSV,
};
