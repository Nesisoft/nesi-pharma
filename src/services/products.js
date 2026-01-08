import db, { generateId, now } from './database/db';
import { api, isBackendAvailable } from '../api/client';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';
import { checkLimit } from './license';

/**
 * Products Service - Phase 2: API-First with IndexedDB Cache
 *
 * All product operations go through the backend API first.
 * IndexedDB is used as cache for offline support.
 */

// Get all products for an organization
export const getProducts = async (organizationId, options = {}) => {
  try {
    if (!organizationId) {
      console.warn('getProducts: organizationId is required');
      return [];
    }

    const { searchTerm, categoryId, isActive = 1 } = options;

    // Try API first
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.products.list({
          search: searchTerm,
          category_id: categoryId,
          is_active: isActive,
          limit: 1000,
        });

        const products = response.data;

        // Cache products in IndexedDB
        for (const product of products) {
          await db.products.put(product);
        }

        return products;
      } catch (apiError) {
        console.warn('API getProducts failed, using cache:', apiError.message);
      }
    }

    // Fallback to IndexedDB cache
    let products = await db.products
      .where('organization_id')
      .equals(organizationId)
      .filter(p => !p.deleted_at)
      .toArray();

    if (categoryId) {
      products = products.filter(p => p.category_id === categoryId);
    }

    if (searchTerm) {
      const search = searchTerm.toLowerCase();
      products = products.filter(p =>
        p.name?.toLowerCase().includes(search) ||
        p.generic_name?.toLowerCase().includes(search) ||
        p.barcode?.includes(search)
      );
    }

    return products;
  } catch (error) {
    console.error('Error getting products:', error);
    throw error;
  }
};

// Get a single product by ID
export const getProduct = async (productId) => {
  try {
    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      try {
        const response = await api.products.get(productId);
        const product = response.data;

        // Cache in IndexedDB
        await db.products.put(product);

        return product;
      } catch (apiError) {
        if (apiError.status === 404) {
          return null;
        }
        console.warn('API getProduct failed, using cache:', apiError.message);
      }
    }

    // Fallback to cache
    return await db.products.get(productId);
  } catch (error) {
    console.error('Error getting product:', error);
    throw error;
  }
};

// Create a new product
export const createProduct = async (organizationId, productData, userId = null, branchId = null) => {
  try {
    // Check product limit before creating
    const limitCheck = await checkLimit(organizationId, 'products');
    if (!limitCheck.withinLimit) {
      throw new Error(`Product limit reached (${limitCheck.limit} products). Please upgrade your license to add more products.`);
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      // Create via API
      const response = await api.products.create({
        ...productData,
        organization_id: organizationId,
      });

      const product = response.data;

      // Cache in IndexedDB
      await db.products.put(product);

      return product;
    }

    // Offline: create locally
    const productId = generateId();
    const product = {
      id: productId,
      organization_id: organizationId,
      ...productData,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
      deleted_at: null,
    };

    await db.products.add(product);

    // Log product creation
    if (userId) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: productId,
        action: ACTION_TYPES.CREATE,
        description: `Created product: ${product.name}`,
        newValues: {
          name: product.name,
          generic_name: product.generic_name,
          brand: product.brand,
          category_id: product.category_id,
          barcode: product.barcode,
        },
      });
    }

    return product;
  } catch (error) {
    console.error('Error creating product:', error);
    throw error;
  }
};

// Update a product
export const updateProduct = async (productId, productData, userId = null, branchId = null) => {
  try {
    const existingProduct = await getProduct(productId);
    if (!existingProduct) {
      throw new Error('Product not found');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      // Update via API
      const response = await api.products.update(productId, productData);
      const updatedProduct = response.data;

      // Update cache
      await db.products.put(updatedProduct);

      return updatedProduct;
    }

    // Offline: update locally
    const updates = {
      ...productData,
      updated_at: now(),
    };

    await db.products.update(productId, updates);
    const updatedProduct = await db.products.get(productId);

    // Log product update
    if (userId) {
      await logAuditEvent({
        organizationId: existingProduct.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: productId,
        action: ACTION_TYPES.UPDATE,
        description: `Updated product: ${updatedProduct.name}`,
        oldValues: {
          name: existingProduct.name,
          generic_name: existingProduct.generic_name,
        },
        newValues: {
          name: updatedProduct.name,
          generic_name: updatedProduct.generic_name,
        },
      });
    }

    return updatedProduct;
  } catch (error) {
    console.error('Error updating product:', error);
    throw error;
  }
};

// Delete a product (soft delete)
export const deleteProduct = async (productId, userId = null, branchId = null) => {
  try {
    const product = await getProduct(productId);
    if (!product) {
      throw new Error('Product not found');
    }

    const backendAvailable = await isBackendAvailable();

    if (backendAvailable) {
      await api.products.delete(productId);
    }

    // Update local cache
    await db.products.update(productId, {
      deleted_at: now(),
      is_active: 0,
    });

    // Log product deletion
    if (userId) {
      await logAuditEvent({
        organizationId: product.organization_id,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: productId,
        action: ACTION_TYPES.DELETE,
        description: `Deleted product: ${product.name}`,
        oldValues: {
          name: product.name,
          generic_name: product.generic_name,
        },
      });
    }

    return true;
  } catch (error) {
    console.error('Error deleting product:', error);
    throw error;
  }
};

// Bulk import products from CSV data
export const bulkImportProducts = async (productsData, organizationId, userId = null, branchId = null) => {
  if (!productsData || productsData.length === 0) {
    throw new Error('No products to import');
  }

  if (!organizationId) {
    throw new Error('Organization ID is required');
  }

  // Check product limit before importing
  const limitCheck = await checkLimit(organizationId, 'products');
  if (!limitCheck.withinLimit) {
    throw new Error(`Product limit reached (${limitCheck.limit} products). Please upgrade your license to add more products.`);
  }

  const remainingSlots = limitCheck.limit === 'Unlimited' ? Infinity : limitCheck.remaining;
  const importCount = Math.min(productsData.length, remainingSlots);

  if (importCount < productsData.length && remainingSlots !== Infinity) {
    console.warn(`Only ${remainingSlots} product slots available, will import up to ${importCount} products`);
  }

  const results = {
    success: 0,
    failed: 0,
    skipped: 0,
    errors: [],
    limitReached: false,
  };

  try {
    // Get existing categories
    const existingCategories = await db.product_categories
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    const categoryMap = {};
    existingCategories.forEach(cat => {
      categoryMap[cat.name.toLowerCase()] = cat.id;
    });

    // Process each product
    for (let i = 0; i < productsData.length; i++) {
      if (results.success >= remainingSlots) {
        results.limitReached = true;
        results.errors.push(`Product limit reached. ${productsData.length - i} products not imported.`);
        break;
      }

      const productData = productsData[i];

      try {
        // Find or create category
        let categoryId = categoryMap[productData.category.toLowerCase()];

        if (!categoryId) {
          const newCategoryId = generateId();
          await db.product_categories.add({
            id: newCategoryId,
            organization_id: organizationId,
            name: productData.category,
            description: '',
            created_at: now(),
            updated_at: now(),
          });
          categoryMap[productData.category.toLowerCase()] = newCategoryId;
          categoryId = newCategoryId;
        }

        // Check if product with same name already exists
        const existingProduct = await db.products
          .where('organization_id')
          .equals(organizationId)
          .filter(p =>
            p.name.toLowerCase() === productData.name.toLowerCase() &&
            !p.deleted_at
          )
          .first();

        if (existingProduct) {
          results.skipped++;
          results.errors.push(`Product "${productData.name}" already exists - skipped`);
          continue;
        }

        // Create product
        await db.products.add({
          id: generateId(),
          organization_id: organizationId,
          name: productData.name,
          generic_name: productData.generic_name || '',
          brand: productData.manufacturer || '',
          barcode: productData.barcode || '',
          category_id: categoryId,
          dosage_form: productData.dosage_form || '',
          strength: productData.strength || '',
          unit_of_measure: 'Pieces',
          description: productData.description || '',
          reorder_level: productData.reorder_level || 10,
          requires_prescription: false,
          is_active: 1,
          created_at: now(),
          updated_at: now(),
          deleted_at: null,
        });

        // If barcode provided, also add to product_barcodes table
        if (productData.barcode) {
          const productId = await db.products
            .where('organization_id')
            .equals(organizationId)
            .filter(p => p.name === productData.name && !p.deleted_at)
            .first()
            .then(p => p?.id);

          if (productId) {
            await db.product_barcodes.add({
              id: generateId(),
              product_id: productId,
              barcode: productData.barcode,
              is_primary: 1,
              created_at: now(),
            });
          }
        }

        results.success++;
      } catch (error) {
        results.failed++;
        results.errors.push(`Row ${i + 1}: ${error.message}`);
        console.error(`Error importing product ${productData.name}:`, error);
      }
    }

    // Log bulk import event
    if (userId && results.success > 0) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: null,
        action: ACTION_TYPES.CREATE,
        description: `Bulk imported ${results.success} products (${results.failed} failed, ${results.skipped} skipped)`,
        metadata: {
          totalAttempted: productsData.length,
          successCount: results.success,
          failedCount: results.failed,
          skippedCount: results.skipped,
          importedAt: now(),
        },
      });
    }

    return results;
  } catch (error) {
    console.error('Bulk import error:', error);
    throw error;
  }
};

// Export products to CSV data
export const exportProductsToCSV = async (organizationId, userId = null, branchId = null) => {
  try {
    const products = await getProducts(organizationId);

    // Get categories
    const categories = await db.product_categories
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    const categoryMap = {};
    categories.forEach(cat => {
      categoryMap[cat.id] = cat.name;
    });

    // Format data for export
    const exportData = products.map(product => ({
      name: product.name,
      generic_name: product.generic_name || '',
      category: categoryMap[product.category_id] || '',
      manufacturer: product.brand || '',
      dosage_form: product.dosage_form || '',
      strength: product.strength || '',
      barcode: product.barcode || '',
      reorder_level: product.reorder_level || 10,
      description: product.description || '',
    }));

    // Log export event
    if (userId) {
      await logAuditEvent({
        organizationId,
        branchId,
        userId,
        entityType: ENTITY_TYPES.PRODUCT,
        entityId: null,
        action: ACTION_TYPES.EXPORT,
        description: `Exported ${exportData.length} products to CSV`,
        metadata: {
          productCount: exportData.length,
          exportedAt: now(),
        },
      });
    }

    return exportData;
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
