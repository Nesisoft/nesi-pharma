/**
 * User Service - API-Only Mode
 *
 * All user operations go through the backend API.
 * No IndexedDB caching or fallback.
 */

import { api } from "../api/client";
import { createLogger } from "../utils/logger";
import { passwordProblem } from "../../backend/src/constants/passwordRules.js";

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
 * Activate or deactivate a user (PUT /users/:id/activate | /deactivate).
 * A deactivated user can't sign in and is signed out everywhere. Resolves to
 * the user row.
 */
export const setUserActive = async (userId, active) => {
	try {
		const response = active ? await api.users.activate(userId) : await api.users.deactivate(userId);
		return response.data;
	} catch (error) {
		log.error(`Error ${active ? "activating" : "deactivating"} user:`, error);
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
 * A user's sales over the last 30 days and today (GET /users/:id/stats):
 * { days, salesCount, salesTotal, averageSale, todayCount, todayTotal }
 */
export const getUserStats = async (userId) => {
	try {
		const response = await api.users.stats(userId);
		return response.data;
	} catch (error) {
		log.error("Error getting user stats:", error);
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

		// The server's password rule (it also checks the username)
		const problem = passwordProblem(newPassword);
		if (problem) throw new Error(problem);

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
	createUser,
	updateUser,
	updateUserPassword,
	setUserActive,
	deleteUser,
	getUserStats,
};
