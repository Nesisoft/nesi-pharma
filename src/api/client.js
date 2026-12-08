/**
 * API Client for Adurofie PMS Backend
 *
 * This client makes API calls to the Express backend.
 * IndexedDB is used as a cache layer for offline support.
 * On the cloud every request also names its pharmacy (api/cloud.js).
 */
import toast from "react-hot-toast";
import { withPharmacyCode } from "./cloud";

// In the desktop app the backend port is picked at startup, and the preload
// script hands us the resulting URL. VITE_API_URL covers browser development,
// and the cloud's web build (/api/v1: the cloud server serves the app too).
const API_URL =
	(typeof window !== "undefined" && window.electronAPI?.apiUrl) ||
	import.meta.env.VITE_API_URL ||
	"http://127.0.0.1:3001/api/v1";

/**
 * Make an API request with authentication
 */
async function request(endpoint, options = {}) {
	const token = localStorage.getItem("auth_token");

	const headers = withPharmacyCode({
		"Content-Type": "application/json",
		...options.headers,
	});

	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}

	// Desktop app: per-launch secret proving the request comes from this app
	if (typeof window !== "undefined" && window.electronAPI?.apiClientToken) {
		headers["X-Client-Token"] = window.electronAPI.apiClientToken;
	}

	const config = {
		...options,
		headers,
	};

	const response = await fetch(`${API_URL}${endpoint}`, config);

	const data = await response.json();

	if (!response.ok) {
		const error = new Error(data.error?.message || "API request failed");
		error.code = data.error?.code || "API_ERROR";
		error.status = response.status;
		// e.g. the row-by-row problems of a refused product import
		if (data.error?.details !== undefined) error.details = data.error.details;
		throw error;
	}

	// A change saved on the cloud first that hasn't reached this PC yet
	// (backend/src/services/cloudFirst.js)
	if (typeof data?.notice === "string" && data.notice) toast(data.notice, { duration: 8000 });

	return data;
}

/**
 * GET a file (a photo or scan): its Blob. Errors are thrown like request()'s.
 */
async function requestBlob(endpoint) {
	const token = localStorage.getItem("auth_token");
	const headers = withPharmacyCode({});
	if (token) headers.Authorization = `Bearer ${token}`;
	if (typeof window !== "undefined" && window.electronAPI?.apiClientToken) {
		headers["X-Client-Token"] = window.electronAPI.apiClientToken;
	}
	const response = await fetch(`${API_URL}${endpoint}`, { method: "GET", headers });
	if (!response.ok) {
		let data = null;
		try {
			data = await response.json();
		} catch {
			// not JSON
		}
		const error = new Error(data?.error?.message || "Could not load the file");
		error.code = data?.error?.code || "API_ERROR";
		error.status = response.status;
		throw error;
	}
	return response.blob();
}

/**
 * API methods
 */
export const api = {
	// A file (a photo or scan) as a Blob
	getBlob: (endpoint) => requestBlob(endpoint),

	// Generic methods
	get: (endpoint, params = {}) => {
		const searchParams = new URLSearchParams();
		Object.entries(params).forEach(([key, value]) => {
			if (value !== undefined && value !== null && value !== "") {
				searchParams.append(key, value);
			}
		});
		const queryString = searchParams.toString();
		const url = queryString ? `${endpoint}?${queryString}` : endpoint;
		return request(url, { method: "GET" });
	},

	post: (endpoint, data) => {
		return request(endpoint, {
			method: "POST",
			body: JSON.stringify(data),
		});
	},

	put: (endpoint, data) => {
		return request(endpoint, {
			method: "PUT",
			body: JSON.stringify(data),
		});
	},

	delete: (endpoint) => {
		return request(endpoint, { method: "DELETE" });
	},

	patch: (endpoint, data) => {
		return request(endpoint, {
			method: "PATCH",
			body: JSON.stringify(data),
		});
	},

	// Auth endpoints
	auth: {
		login: (username, password) =>
			api.post("/auth/login", { username, password }),
		logout: () => api.post("/auth/logout", {}),
		me: () => api.get("/auth/me"),
		changePassword: (current_password, new_password) =>
			api.post("/auth/change-password", { current_password, new_password }),
	},

	// Organizations
	organizations: {
		get: (id) => api.get(`/organizations/${id}`),
		update: (id, data) => api.put(`/organizations/${id}`, data),
	},

	// Branches
	branches: {
		list: (params) => api.get("/branches", params),
		get: (id) => api.get(`/branches/${id}`),
		create: (data) => api.post("/branches", data),
		update: (id, data) => api.put(`/branches/${id}`, data),
	},

	// Users
	users: {
		list: (params) => api.get("/users", params),
		get: (id) => api.get(`/users/${id}`),
		create: (data) => api.post("/users", data),
		update: (id, data) => api.put(`/users/${id}`, data),
		delete: (id) => api.delete(`/users/${id}`),
		resetPassword: (id) => api.post(`/users/${id}/reset-password`, {}),
		activate: (id) => api.put(`/users/${id}/activate`, {}),
		deactivate: (id) => api.put(`/users/${id}/deactivate`, {}),
		stats: (id) => api.get(`/users/${id}/stats`),
	},

	// Product Categories
	productCategories: {
		list: (params) => api.get("/product-categories", params),
		get: (id) => api.get(`/product-categories/${id}`),
		create: (data) => api.post("/product-categories", data),
		update: (id, data) => api.put(`/product-categories/${id}`, data),
		delete: (id) => api.delete(`/product-categories/${id}`),
	},

	// Products
	products: {
		list: (params) => api.get("/products", params),
		get: (id) => api.get(`/products/${id}`),
		create: (data) => api.post("/products", data),
		update: (id, data) => api.put(`/products/${id}`, data),
		delete: (id) => api.delete(`/products/${id}`),
	},

	// Inventory
	inventory: {
		list: (params) => api.get("/inventory", params),
		get: (id) => api.get(`/inventory/${id}`),
		getByProduct: (productId, params) =>
			api.get(`/inventory/product/${productId}`, params),
		adjust: (data) => api.post("/inventory/adjust", data),
		update: (id, data) => api.patch(`/inventory/${id}`, data),
		dispose: (id, reason) => api.post(`/inventory/${id}/dispose`, { reason }),
		return: (id, data) => api.post(`/inventory/${id}/return`, data),
	},

	// Customers
	customers: {
		list: (params) => api.get("/customers", params),
		get: (id) => api.get(`/customers/${id}`),
		create: (data) => api.post("/customers", data),
		update: (id, data) => api.put(`/customers/${id}`, data),
		delete: (id) => api.delete(`/customers/${id}`),
	},

	// Suppliers
	suppliers: {
		list: (params) => api.get("/suppliers", params),
		get: (id) => api.get(`/suppliers/${id}`),
		create: (data) => api.post("/suppliers", data),
		update: (id, data) => api.put(`/suppliers/${id}`, data),
		delete: (id) => api.delete(`/suppliers/${id}`),
	},

	// Purchase Orders
	purchaseOrders: {
		list: (params) => api.get("/purchase-orders", params),
		get: (id) => api.get(`/purchase-orders/${id}`),
		create: (data) => api.post("/purchase-orders", data),
		update: (id, data) => api.put(`/purchase-orders/${id}`, data),
		approve: (id) => api.put(`/purchase-orders/${id}/approve`, {}),
		cancel: (id, reason) =>
			api.put(`/purchase-orders/${id}/cancel`, { reason }),
		close: (id) => api.put(`/purchase-orders/${id}/close`, {}),
	},

	// Goods Receipts
	goodsReceipts: {
		list: (params) => api.get("/goods-receipts", params),
		get: (id) => api.get(`/goods-receipts/${id}`),
		create: (data) => api.post("/goods-receipts", data),
		update: (id, data) => api.put(`/goods-receipts/${id}`, data),
		post: (id) => api.put(`/goods-receipts/${id}/post`, {}),
		cancel: (id, reason) =>
			api.put(`/goods-receipts/${id}/cancel`, { reason }),
	},

	// Supplier Invoices
	supplierInvoices: {
		list: (params) => api.get("/supplier-invoices", params),
		get: (id) => api.get(`/supplier-invoices/${id}`),
		create: (data) => api.post("/supplier-invoices", data),
		post: (id) => api.post(`/supplier-invoices/${id}/post`, {}),
		cancel: (id, reason) =>
			api.post(`/supplier-invoices/${id}/cancel`, { reason }),
	},

	// Supplier Payments
	supplierPayments: {
		list: (params) => api.get("/supplier-payments", params),
		create: (data) => api.post("/supplier-payments", data),
	},

	// Sales
	sales: {
		list: (params) => api.get("/sales", params),
		get: (id) => api.get(`/sales/${id}`),
		create: (data) => api.post("/sales", data),
	},

	// Returns
	returns: {
		list: (params) => api.get("/returns", params),
		get: (id) => api.get(`/returns/${id}`),
		create: (data) => api.post("/returns", data),
		preview: (data) => api.post("/returns/preview", data),
	},

	// Prescriptions
	prescriptions: {
		list: (params) => api.get("/prescriptions", params),
		get: (id) => api.get(`/prescriptions/${id}`),
		create: (data) => api.post("/prescriptions", data),
		update: (id, data) => api.put(`/prescriptions/${id}`, data),
	},

	// Cash Sessions
	cashSessions: {
		list: (params) => api.get("/cash-sessions", params),
		get: (id) => api.get(`/cash-sessions/${id}`),
		current: () => api.get("/cash-sessions/current"),
		open: (data) => api.post("/cash-sessions/open", data),
		close: (id, data) => api.post(`/cash-sessions/${id}/close`, data),
	},

	// Held Carts
	heldCarts: {
		list: (params) => api.get("/held-carts", params),
		get: (id) => api.get(`/held-carts/${id}`),
		create: (data) => api.post("/held-carts", data),
		update: (id, data) => api.put(`/held-carts/${id}`, data),
		delete: (id) => api.delete(`/held-carts/${id}`),
	},

	// Audit Logs
	auditLogs: {
		list: (params) => api.get("/audit-logs", params),
	},

	// Notifications
	notifications: {
		list: (params) => api.get("/notifications", params),
		get: (id) => api.get(`/notifications/${id}`),
		create: (data) => api.post("/notifications", data),
		update: (id, data) => api.put(`/notifications/${id}`, data),
		delete: (id) => api.delete(`/notifications/${id}`),
	},

	// Reports
	reports: {
		expiry: (params) => api.get("/reports/expiry", params),
	},

	// Licenses
	licenses: {
		current: () => api.get("/licenses/current"),
	},
};

/**
 * Check if backend is available
 */
export async function isBackendAvailable() {
	try {
		const response = await fetch(`${API_URL}/health`, { method: "GET" });
		return response.ok;
	} catch {
		return false;
	}
}

/**
 * Get API URL for debugging
 */
export function getApiUrl() {
	return API_URL;
}

export default api;
