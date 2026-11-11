/**
 * Products Service - API-Only Mode
 *
 * All product operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("products");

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
		log.error("Error getting products:", error);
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
		log.error("Error getting product:", error);
		throw error;
	}
};

/**
 * Create a new product
 * Note: organization_id is derived from JWT on backend
 */
export const createProduct = async (
	organizationId,
	productData,
	userId = null,
	branchId = null
) => {
	try {
		const response = await api.products.create(productData);
		return response.data;
	} catch (error) {
		log.error("Error creating product:", error);
		throw error;
	}
};

/**
 * Update a product
 */
export const updateProduct = async (
	productId,
	productData,
	userId = null,
	branchId = null
) => {
	try {
		const response = await api.products.update(productId, productData);
		return response.data;
	} catch (error) {
		log.error("Error updating product:", error);
		throw error;
	}
};

/**
 * Delete a product (soft delete)
 */
export const deleteProduct = async (
	productId,
	userId = null,
	branchId = null
) => {
	try {
		await api.products.delete(productId);
		return true;
	} catch (error) {
		log.error("Error deleting product:", error);
		throw error;
	}
};

/**
 * Import products and opening stock from CSV rows (src/utils/productCsv.js).
 * dryRun: only check the rows ("Check file"); nothing is saved.
 * Resolves with { imported, summary, errors, warnings }. A real import with
 * problems in the file is refused (status 422); the result is then on
 * error.details.
 */
export const bulkImportProducts = async (rows, { dryRun = false, fileName, pcMonthFirst = false } = {}) => {
	if (!rows || rows.length === 0) {
		throw new Error("The file has no product rows");
	}

	try {
		const response = await api.post("/products/bulk", {
			products: rows,
			dryRun,
			fileName,
			pcMonthFirst,
		});
		return response.data;
	} catch (error) {
		log.error("Bulk import error:", error);
		throw error;
	}
};

/**
 * Export products to CSV data
 */
export const exportProductsToCSV = async (
	organizationId,
	userId = null,
	branchId = null
) => {
	try {
		const response = await api.get("/products/export");
		return response.data || [];
	} catch (error) {
		log.error("Export error:", error);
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
