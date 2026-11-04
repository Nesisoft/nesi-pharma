/**
 * User Service - API-Only Mode
 *
 * All user operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("users");

// Available roles
export const USER_ROLES = {
	ADMIN: "admin",
	PHARMACIST: "pharmacist",
	TECHNICIAN: "technician",
	CASHIER: "cashier",
	ACCOUNTANT: "accountant",
	INVENTORY_MANAGER: "inventory_manager",
};

export const ROLE_LABELS = {
	admin: "Administrator",
	pharmacist: "Pharmacist",
	technician: "Technician",
	cashier: "Cashier",
	accountant: "Accountant",
	inventory_manager: "Inventory / Store Manager",
};

export const ROLE_DESCRIPTIONS = {
	admin: "Full access to all features",
	pharmacist: "Sales, inventory, purchasing, reports, prescriptions, customers",
	technician: "Stock management and receiving deliveries",
	cashier: "Point of Sale and their own sales and till only",
	accountant: "Financial reports, all sales, cash reconciliation, supplier invoices and payments (no selling or stock changes)",
	inventory_manager: "Products, stock, suppliers, purchase orders and goods receiving (no selling or financial reports)",
};

/**
 * Get all users for an organization
 */
export const getUsers = async (organizationId, options = {}) => {
	try {
		const { searchTerm, includeInactive = false } = options;

		const response = await api.users.list({
			search: searchTerm,
			include_inactive: includeInactive,
		});

		return response.data || [];
	} catch (error) {
		log.error("Error getting users:", error);
		throw error;
	}
};

/**
 * Get a single user by ID
 */
export const getUser = async (userId) => {
	try {
		const response = await api.users.get(userId);
		return response.data;
	} catch (error) {
		if (error.status === 404) {
			return null;
		}
		log.error("Error getting user:", error);
		throw error;
	}
};

/**
 * Check if username is available
 */
export const isUsernameAvailable = async (username, excludeUserId = null) => {
	try {
		const response = await api.get("/users/check-username", {
			username,
			exclude_id: excludeUserId,
		});
		return response.data?.available ?? true;
	} catch (error) {
		log.error("Error checking username:", error);
		return true;
	}
};

/**
 * Check if email is available
 */
export const isEmailAvailable = async (email, excludeUserId = null) => {
	try {
		if (!email) return true;

		const response = await api.get("/users/check-email", {
			email,
			exclude_id: excludeUserId,
		});
		return response.data?.available ?? true;
	} catch (error) {
		log.error("Error checking email:", error);
		return true;
	}
};

/**
 * Create a new user
 */
export const createUser = async (
	organizationId,
	branchId,
	userData,
	currentUserId = null
) => {
	try {
		if (!userData.username || !userData.password) {
			throw new Error("Username and password are required");
		}

		const payload = {
			username: userData.username.toLowerCase().trim(),
			email: userData.email?.toLowerCase().trim() || null,
			password: userData.password,
			full_name: userData.full_name?.trim() || null,
			role: userData.role || USER_ROLES.CASHIER,
		};

		// Include custom permissions if provided
		if (userData.permissions && Array.isArray(userData.permissions)) {
			payload.permissions = userData.permissions;
		}

		const response = await api.users.create(payload);

		return response.data;
	} catch (error) {
		log.error("Error creating user:", error);
		throw error;
	}
};

/**
 * Update a user
 */
export const updateUser = async (userId, userData, currentUserId = null) => {
	try {
		const updates = {};

		if (userData.username !== undefined) {
			updates.username = userData.username.toLowerCase().trim();
		}
		if (userData.email !== undefined) {
			updates.email = userData.email?.toLowerCase().trim() || null;
		}
		if (userData.full_name !== undefined) {
			updates.full_name = userData.full_name?.trim() || null;
		}
		if (userData.phone !== undefined) {
			updates.phone = userData.phone?.trim() || null;
		}
		if (userData.role !== undefined) {
			updates.role = userData.role;
		}

		const response = await api.users.update(userId, updates);
		return response.data;
	} catch (error) {
		log.error("Error updating user:", error);
		throw error;
	}
};

/**
 * Reset user password (admin function)
 */
export const resetUserPassword = async (
	userId,
	newPassword,
	currentUserId = null
) => {
	try {
		if (!newPassword || newPassword.length < 6) {
			throw new Error("Password must be at least 6 characters");
		}

		await api.users.update(userId, { password: newPassword });
		return true;
	} catch (error) {
		log.error("Error resetting password:", error);
		throw error;
	}
};

/**
 * Toggle user active status
 */
export const toggleUserStatus = async (userId, currentUserId = null) => {
	try {
		const response = await api.put(`/users/${userId}/toggle-status`);
		return response.data?.is_active;
	} catch (error) {
		log.error("Error toggling user status:", error);
		throw error;
	}
};

/**
 * Activate user
 */
export const activateUser = async (userId, currentUserId = null) => {
	try {
		await api.put(`/users/${userId}/activate`);
		return true;
	} catch (error) {
		log.error("Error activating user:", error);
		throw error;
	}
};

/**
 * Deactivate user
 */
export const deactivateUser = async (userId, currentUserId = null) => {
	try {
		await api.put(`/users/${userId}/deactivate`);
		return true;
	} catch (error) {
		log.error("Error deactivating user:", error);
		throw error;
	}
};

/**
 * Delete user (soft delete)
 */
export const deleteUser = async (userId, currentUserId) => {
	try {
		if (userId === currentUserId) {
			throw new Error("You cannot delete your own account");
		}

		await api.users.delete(userId);
		return true;
	} catch (error) {
		log.error("Error deleting user:", error);
		throw error;
	}
};

/**
 * Get user statistics
 */
export const getUserStats = async (userId, branchId) => {
	try {
		const response = await api.get(`/users/${userId}/stats`);
		return (
			response.data || {
				totalSales: 0,
				totalRevenue: 0,
				averageSale: 0,
				todaySales: 0,
				todayRevenue: 0,
			}
		);
	} catch (error) {
		log.error("Error getting user stats:", error);
		throw error;
	}
};

/**
 * Count active users for an organization
 */
export const countActiveUsers = async (organizationId) => {
	try {
		const response = await api.get("/users/count", { is_active: 1 });
		return response.data?.count || 0;
	} catch (error) {
		log.error("Error counting users:", error);
		throw error;
	}
};

/**
 * Update user password (user self-service)
 */
export const updateUserPassword = async (
	userId,
	{ currentPassword, newPassword }
) => {
	try {
		if (!currentPassword || !newPassword) {
			throw new Error("Current password and new password are required");
		}

		if (newPassword.length < 6) {
			throw new Error("Password must be at least 6 characters");
		}

		await api.auth.changePassword(currentPassword, newPassword);
		return true;
	} catch (error) {
		log.error("Error updating password:", error);
		throw error;
	}
};

export default {
	USER_ROLES,
	ROLE_LABELS,
	ROLE_DESCRIPTIONS,
	getUsers,
	getUser,
	isUsernameAvailable,
	isEmailAvailable,
	createUser,
	updateUser,
	updateUserPassword,
	resetUserPassword,
	toggleUserStatus,
	activateUser,
	deactivateUser,
	deleteUser,
	getUserStats,
	countActiveUsers,
};
