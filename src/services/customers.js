/**
 * Customer Service - API-Only Mode
 *
 * All customer operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("customers");

/**
 * Get all customers for an organization
 * Note: organization_id is derived from JWT on backend
 */
export const getCustomers = async (organizationId, options = {}) => {
	try {
		const { searchTerm, sortBy = "created_at", sortOrder = "desc" } = options;

		const response = await api.customers.list({
			search: searchTerm,
			sort_by: sortBy,
			sort_order: sortOrder,
			limit: 1000,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error getting customers:", error);
		throw error;
	}
};

/**
 * Get a single customer by ID
 */
export const getCustomer = async (customerId) => {
	try {
		const response = await api.customers.get(customerId);
		return response.data;
	} catch (error) {
		if (error.status === 404) {
			return null;
		}
		log.error("Error getting customer:", error);
		throw error;
	}
};

/**
 * Create a new customer
 * Note: organization_id is derived from JWT on backend
 */
export const createCustomer = async (
	organizationId,
	customerData,
	userId = null,
	branchId = null
) => {
	try {
		const response = await api.customers.create(customerData);
		return response.data;
	} catch (error) {
		log.error("Error creating customer:", error);
		throw error;
	}
};

/**
 * Update a customer
 */
export const updateCustomer = async (
	customerId,
	customerData,
	userId = null,
	branchId = null
) => {
	try {
		const response = await api.customers.update(customerId, customerData);
		return response.data;
	} catch (error) {
		log.error("Error updating customer:", error);
		throw error;
	}
};

/**
 * Delete a customer (soft delete by deactivating)
 */
export const deleteCustomer = async (
	customerId,
	userId = null,
	branchId = null
) => {
	try {
		await api.customers.delete(customerId);
		return true;
	} catch (error) {
		log.error("Error deleting customer:", error);
		throw error;
	}
};

/**
 * Get customer purchase history
 */
export const getCustomerPurchaseHistory = async (customerId, branchId) => {
	try {
		const response = await api.get(`/customers/${customerId}/purchases`);
		return response.data || [];
	} catch (error) {
		log.error("Error getting customer purchase history:", error);
		throw error;
	}
};

/**
 * Get customer statistics
 */
export const getCustomerStats = async (customerId, branchId) => {
	try {
		const response = await api.get(`/customers/${customerId}/stats`);
		return (
			response.data || {
				totalSpent: 0,
				totalTransactions: 0,
				averageTransaction: 0,
				lastPurchase: null,
			}
		);
	} catch (error) {
		log.error("Error getting customer stats:", error);
		throw error;
	}
};

/**
 * A customer's store credit (GET /customers/:id/credit): { balance, entries }
 * with the newest entries first, each { id, kind: 'refund' | 'sale', amount
 * (above 0 added, below 0 spent), sale_number, return_number, user_name,
 * branch_name, created_at }
 */
export const getCustomerCredit = async (customerId) => {
	try {
		const response = await api.get(`/customers/${customerId}/credit`);
		return response.data || { balance: 0, entries: [] };
	} catch (error) {
		log.error("Error getting store credit:", error);
		throw error;
	}
};

/**
 * Search customers by phone or name
 */
export const searchCustomers = async (organizationId, searchTerm) => {
	try {
		if (!searchTerm || searchTerm.length < 2) return [];

		const response = await api.customers.list({
			search: searchTerm,
			is_active: 1,
			limit: 10,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error searching customers:", error);
		throw error;
	}
};

export default {
	getCustomers,
	getCustomer,
	getCustomerCredit,
	createCustomer,
	updateCustomer,
	deleteCustomer,
	getCustomerPurchaseHistory,
	getCustomerStats,
	searchCustomers,
};
