import api from "../api/client";
import { createLogger } from "../utils/logger";

const log = createLogger("permissions");

/**
 * Permissions Service
 * Handles granular role-based access control via backend API
 */

// The permission catalogue and role defaults live in ONE place, shared with
// the backend that enforces them - never copy them here.
import {
	PERMISSIONS,
	ALL_PERMISSIONS,
	ROLE_DEFAULT_PERMISSIONS,
	VALID_ROLES,
} from "../../backend/src/constants/permissions.js";

export { PERMISSIONS, ALL_PERMISSIONS, ROLE_DEFAULT_PERMISSIONS, VALID_ROLES };

// Permission labels for UI display
export const PERMISSION_LABELS = {
	// Dashboard
	"dashboard.view": "View Dashboard",
	"dashboard.view_analytics": "View Analytics & Charts",

	// POS
	"pos.access": "Access Point of Sale",
	"pos.process_sale": "Process Sales",
	"pos.apply_discount": "Apply Discounts",
	"pos.hold_cart": "Hold/Retrieve Carts",

	// Sales
	"sales.view": "View Sales History",
	"sales.view_all": "View All Users' Sales",
	"sales.export": "Export Sales Data",
	"sales.process_refund": "Process Refunds",

	// Products
	"products.view": "View Products",
	"products.create": "Create Products",
	"products.edit": "Edit Products",
	"products.delete": "Delete Products",
	"products.manage_categories": "Manage Categories",

	// Inventory
	"inventory.view": "View Inventory",
	"inventory.add_stock": "Add Stock",
	"inventory.adjust_stock": "Adjust Stock Levels",
	"inventory.view_cost_prices": "View Cost Prices",
	"inventory.manage_batches": "Manage Batches & Expiry",
	"inventory.edit_prices": "Change Selling Prices",
	"inventory.stock_take": "Count Stock (Stock Takes)",
	"inventory.approve_stock_take": "Approve Stock Takes",
	"pos.approve_discounts": "Approve Large Discounts",
	"sales.approve_refunds": "Approve Large Refunds",
	"cash_sessions.review_variances": "Review Till Differences",
	"supplier_returns.view": "View Returns to Suppliers",
	"supplier_returns.manage": "Return Stock to Suppliers and Use Their Credit",
	"expenses.view": "View Expenses",
	"expenses.manage": "Record and Void Expenses",

	// Suppliers
	"suppliers.view": "View Suppliers",
	"suppliers.create": "Create Suppliers",
	"suppliers.edit": "Edit Suppliers",
	"suppliers.delete": "Delete Suppliers",

	// Procurement and payables
	"purchasing.view": "View Purchase Orders",
	"purchasing.manage": "Create & Manage Purchase Orders",
	"purchasing.approve": "Approve Purchase Orders",
	"goods_receipts.view": "View Goods Receipts",
	"goods_receipts.manage": "Receive & Post Goods",
	"supplier_invoices.view": "View Supplier Invoices",
	"supplier_invoices.manage": "Create & Post Supplier Invoices",
	"supplier_invoices.void": "Cancel/Void Supplier Invoices",
	"supplier_payments.view": "View Supplier Payments",
	"supplier_payments.create": "Record Supplier Payments",

	// Cash sessions
	"cash_sessions.view_all": "View & Reconcile All Tills",
	// The page lists other users' tills only with view_all
	"cash_sessions.close_others": "Close Other Users' Cash Sessions (needs View & Reconcile All Tills)",
	"cash_sessions.pay_in_out": "Record Pay-ins & Pay-outs at the Till",

	// Customers
	"customers.view": "View Customers",
	"customers.create": "Create Customers",
	"customers.edit": "Edit Customers",
	"customers.delete": "Delete Customers",
	"customers.view_purchase_history": "View Customer Purchase History",

	// Prescriptions
	"prescriptions.view": "View Prescriptions",
	"prescriptions.create": "Create Prescriptions",
	"prescriptions.edit": "Edit Prescriptions",
	"prescriptions.delete": "Delete Prescriptions",
	"prescriptions.dispense": "Dispense Prescriptions",

	// Reports
	"reports.view_basic": "View Basic Reports",
	"reports.view_advanced": "View Advanced Reports",
	"reports.view_financial": "View Financial Reports",
	"reports.export": "Export Reports",
	"reports.view_all_branches": "See Every Branch's Reports",

	// Users
	"users.view": "View Users",
	"users.create": "Create Users",
	"users.edit": "Edit Users",
	"users.delete": "Delete/Deactivate Users",
	"users.reset_password": "Reset User Passwords",
	"users.manage_permissions": "Manage User Permissions",

	// Settings
	"settings.view": "View Settings",
	"settings.edit_general": "Edit General Settings",
	"settings.edit_receipt": "Edit Receipt Settings",
	"settings.manage_features": "Manage Feature Flags",
	"settings.manage_backups": "Manage Backups & Restore",
	"settings.manage_network": "Manage Other PCs (LAN)",
	"settings.manage_cloud": "Manage the Cloud Connection",

	// Audit
	"audit.view_logs": "View Audit Logs",
};

// Permission groups for organized display
export const PERMISSION_GROUPS = {
	Dashboard: ["dashboard.view", "dashboard.view_analytics"],
	"Point of Sale": [
		"pos.access",
		"pos.process_sale",
		"pos.apply_discount",
		"pos.hold_cart",
		"pos.approve_discounts",
	],
	Sales: [
		"sales.view",
		"sales.view_all",
		"sales.export",
		"sales.process_refund",
		"sales.approve_refunds",
	],
	Products: [
		"products.view",
		"products.create",
		"products.edit",
		"products.delete",
		"products.manage_categories",
	],
	Inventory: [
		"inventory.view",
		"inventory.add_stock",
		"inventory.adjust_stock",
		"inventory.view_cost_prices",
		"inventory.manage_batches",
		"inventory.edit_prices",
		"inventory.stock_take",
		"inventory.approve_stock_take",
	],
	Suppliers: [
		"suppliers.view",
		"suppliers.create",
		"suppliers.edit",
		"suppliers.delete",
	],
	Procurement: [
		"purchasing.view",
		"purchasing.manage",
		"purchasing.approve",
		"goods_receipts.view",
		"goods_receipts.manage",
	],
	"Accounts Payable": [
		"supplier_invoices.view",
		"supplier_invoices.manage",
		"supplier_invoices.void",
		"supplier_payments.view",
		"supplier_payments.create",
		"supplier_returns.view",
		"supplier_returns.manage",
	],
	Expenses: ["expenses.view", "expenses.manage"],
	"Cash Sessions": ["cash_sessions.view_all", "cash_sessions.close_others", "cash_sessions.pay_in_out", "cash_sessions.review_variances"],
	Customers: [
		"customers.view",
		"customers.create",
		"customers.edit",
		"customers.delete",
		"customers.view_purchase_history",
	],
	Prescriptions: [
		"prescriptions.view",
		"prescriptions.create",
		"prescriptions.edit",
		"prescriptions.delete",
		"prescriptions.dispense",
	],
	Reports: [
		"reports.view_basic",
		"reports.view_advanced",
		"reports.view_financial",
		"reports.export",
		"reports.view_all_branches",
	],
	"User Management": [
		"users.view",
		"users.create",
		"users.edit",
		"users.delete",
		"users.reset_password",
		"users.manage_permissions",
	],
	Settings: [
		"settings.view",
		"settings.edit_general",
		"settings.edit_receipt",
		"settings.manage_features",
		"settings.manage_backups",
		"settings.manage_network",
		"settings.manage_cloud",
	],
	Audit: ["audit.view_logs"],
};

// Get permissions for a user (combines role defaults with custom permissions)
export const getUserPermissions = async (userId) => {
	try {
		const response = await api.get(`/users/${userId}/permissions`);
		if (!response.success) {
			log.error("Error getting user permissions:", response.error);
			return [];
		}
		return response.data?.permissions || [];
	} catch (error) {
		log.error("Error getting user permissions:", error);
		// Return empty array on error (safe default)
		return [];
	}
};

// Check if user has a specific permission
export const hasPermission = async (userId, permission) => {
	try {
		const permissions = await getUserPermissions(userId);
		return permissions.includes(permission);
	} catch (error) {
		log.error("Error checking permission:", error);
		return false;
	}
};

// Check if user has any of the specified permissions
export const hasAnyPermission = async (userId, permissionList) => {
	try {
		const permissions = await getUserPermissions(userId);
		return permissionList.some((p) => permissions.includes(p));
	} catch (error) {
		log.error("Error checking permissions:", error);
		return false;
	}
};

// Check if user has all of the specified permissions
export const hasAllPermissions = async (userId, permissionList) => {
	try {
		const permissions = await getUserPermissions(userId);
		return permissionList.every((p) => permissions.includes(p));
	} catch (error) {
		log.error("Error checking permissions:", error);
		return false;
	}
};

// Set custom permissions for a user
export const setUserPermissions = async (userId, permissions) => {
	try {
		// Validate permissions
		const invalidPermissions = permissions.filter(
			(p) => !ALL_PERMISSIONS.includes(p)
		);
		if (invalidPermissions.length > 0) {
			throw new Error(`Invalid permissions: ${invalidPermissions.join(", ")}`);
		}

		const response = await api.put(`/users/${userId}/permissions`, {
			permissions,
		});
		if (!response.success) {
			throw new Error(response.error?.message || "Failed to set permissions");
		}
		return true;
	} catch (error) {
		log.error("Error setting user permissions:", error);
		throw error;
	}
};

// Reset user permissions to role defaults
export const resetUserPermissions = async (userId) => {
	try {
		const response = await api.delete(`/users/${userId}/permissions`);
		if (!response.success) {
			throw new Error(response.error?.message || "Failed to reset permissions");
		}
		return true;
	} catch (error) {
		log.error("Error resetting user permissions:", error);
		throw error;
	}
};

// Check if user has custom permissions (not using role defaults)
export const hasCustomPermissions = async (userId) => {
	try {
		const response = await api.get(`/users/${userId}/permissions/custom`);
		if (!response.success) {
			return false;
		}
		return response.data?.hasCustom || false;
	} catch (error) {
		log.error("Error checking custom permissions:", error);
		return false;
	}
};

// Get permissions difference from role defaults
export const getPermissionsDiff = async (userId) => {
	try {
		const response = await api.get(`/users/${userId}/permissions/diff`);
		if (!response.success) {
			throw new Error(
				response.error?.message || "Failed to get permissions diff"
			);
		}
		return response.data || { added: [], removed: [] };
	} catch (error) {
		log.error("Error getting permissions diff:", error);
		throw error;
	}
};

export default {
	PERMISSIONS,
	ALL_PERMISSIONS,
	PERMISSION_LABELS,
	PERMISSION_GROUPS,
	ROLE_DEFAULT_PERMISSIONS,
	getUserPermissions,
	hasPermission,
	hasAnyPermission,
	hasAllPermissions,
	setUserPermissions,
	resetUserPermissions,
	hasCustomPermissions,
	getPermissionsDiff,
};
