import Dexie from "dexie";

export const db = new Dexie("PharmacyPMS");

db.version(1).stores({
	organizations: "id, name, subscription_tier",
	branches: "id, organization_id, name",
	users: "id, organization_id, username, email, role",
	sessions: "id, user_id, token, expires_at",

	product_categories: "id, organization_id, name",
	products: "id, organization_id, category_id, name, generic_name, barcode",
	product_barcodes: "id, product_id, barcode",

	inventory:
		"id, branch_id, product_id, batch_number, expiry_date, [branch_id+product_id+batch_number]",
	stock_movements: "id, branch_id, product_id, created_at",

	customers: "id, organization_id, phone, full_name",

	prescriptions:
		"id, organization_id, branch_id, prescription_number, customer_id",
	prescription_items: "id, prescription_id, product_id",

	sales: "id, branch_id, sale_number, sale_date, created_by, status",
	sale_items: "id, sale_id, product_id, batch_number",
	sale_payments: "id, sale_id, payment_method",

	suppliers: "id, organization_id, name",

	audit_logs: "id, organization_id, user_id, created_at, entity_type",

	system_settings:
		"id, organization_id, setting_key, [organization_id+setting_key]",

	licenses: "id, organization_id, license_key, tier",

	sync_queue: "id, status, priority, created_at",

	// Held carts for POS
	held_carts: "id, branch_id, created_at, label",

	// Returns and refunds
	returns: "id, branch_id, sale_id, return_number, return_date, processed_by",
	return_items: "id, return_id, sale_id, sale_item_id, product_id",

	// User permissions (for granular role-based access control)
	user_permissions: "id, user_id",

	// Cash reconciliation sessions
	cash_sessions: "id, branch_id, user_id, status, opened_at, closed_at",

	// Notifications
	notifications: "id, organization_id, user_id, type, created_at, read, read_at",
});

// Helper functions
export function generateId() {
	return crypto.randomUUID();
}

export function now() {
	return new Date().toISOString();
}

export default db;
