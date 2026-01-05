import db, { generateId, now } from './database/db';
import toast from 'react-hot-toast';
import { logAuditEvent, ENTITY_TYPES, ACTION_TYPES } from './auditTrail';
import { checkLimit } from './license';

/**
 * Products Service
 * Handles product operations including bulk import
 */

// Create a new product
export const createProduct = async (organizationId, productData, userId = null, branchId = null) => {
  try {
    // Check product limit before creating
    const limitCheck = await checkLimit(organizationId, 'products');
    if (!limitCheck.withinLimit) {
      throw new Error(`Product limit reached (${limitCheck.limit} products). Please upgrade your license to add more products.`);
    }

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
          dosage_form: product.dosage_form,
          strength: product.strength,
          unit_of_measure: product.unit_of_measure,
          reorder_level: product.reorder_level,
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
    const existingProduct = await db.products.get(productId);
    if (!existingProduct) {
      throw new Error('Product not found');
    }

    const updates = {
      ...productData,
      updated_at: now(),
    };

    await db.products.update(productId, updates);

    // Get updated product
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
          brand: existingProduct.brand,
          category_id: existingProduct.category_id,
          barcode: existingProduct.barcode,
          dosage_form: existingProduct.dosage_form,
          strength: existingProduct.strength,
          unit_of_measure: existingProduct.unit_of_measure,
          reorder_level: existingProduct.reorder_level,
        },
        newValues: {
          name: updatedProduct.name,
          generic_name: updatedProduct.generic_name,
          brand: updatedProduct.brand,
          category_id: updatedProduct.category_id,
          barcode: updatedProduct.barcode,
          dosage_form: updatedProduct.dosage_form,
          strength: updatedProduct.strength,
          unit_of_measure: updatedProduct.unit_of_measure,
          reorder_level: updatedProduct.reorder_level,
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
    const product = await db.products.get(productId);
    if (!product) {
      throw new Error('Product not found');
    }

    await db.products.update(productId, {
      deleted_at: now(),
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
          brand: product.brand,
          category_id: product.category_id,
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

  // Calculate how many products can still be added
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
      // Stop if we've reached the limit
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
          // Create new category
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
        entityId: null, // Bulk operation, no single entity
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
    const products = await db.products
      .where('organization_id')
      .equals(organizationId)
      .filter(p => !p.deleted_at)
      .toArray();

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
        entityId: null, // Bulk operation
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
  createProduct,
  updateProduct,
  deleteProduct,
  bulkImportProducts,
  exportProductsToCSV,
};
