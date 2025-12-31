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

// Version 2: Add Purchase Orders and Goods Receiving tables
db.version(2).stores({
	// Keep all existing tables unchanged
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
	held_carts: "id, branch_id, created_at, label",
	returns: "id, branch_id, sale_id, return_number, return_date, processed_by",
	return_items: "id, return_id, sale_id, sale_item_id, product_id",
	user_permissions: "id, user_id",
	cash_sessions: "id, branch_id, user_id, status, opened_at, closed_at",
	notifications: "id, organization_id, user_id, type, created_at, read, read_at",

	// NEW: Purchase Orders (Intent/Planning stage - NO stock impact)
	purchase_orders:
		"id, organization_id, branch_id, po_number, supplier_id, status, created_at, expected_date",
	purchase_order_items: "id, po_id, product_id, status",

	// NEW: Goods Receipts/Receiving (Reality stage - ONLY place stock changes)
	goods_receipts:
		"id, organization_id, branch_id, grn_number, po_id, supplier_id, status, received_date",
	goods_receipt_items: "id, grn_id, product_id, batch_number",
});

// Version 3: Add Supplier Invoicing and Payments tables
db.version(3).stores({
	// Keep all existing tables unchanged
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
	held_carts: "id, branch_id, created_at, label",
	returns: "id, branch_id, sale_id, return_number, return_date, processed_by",
	return_items: "id, return_id, sale_id, sale_item_id, product_id",
	user_permissions: "id, user_id",
	cash_sessions: "id, branch_id, user_id, status, opened_at, closed_at",
	notifications: "id, organization_id, user_id, type, created_at, read, read_at",
	purchase_orders:
		"id, organization_id, branch_id, po_number, supplier_id, status, created_at, expected_date",
	purchase_order_items: "id, po_id, product_id, status",
	goods_receipts:
		"id, organization_id, branch_id, grn_number, po_id, supplier_id, status, received_date",
	goods_receipt_items: "id, grn_id, product_id, batch_number",

	// NEW: Supplier Invoices (Financial claims - NO stock impact)
	supplier_invoices:
		"id, organization_id, branch_id, invoice_number, supplier_id, grn_id, status, invoice_date, due_date",
	supplier_invoice_items: "id, invoice_id, product_id",

	// NEW: Supplier Accounts (Accounts Payable ledger)
	supplier_accounts: "id, organization_id, supplier_id",

	// NEW: Supplier Payments
	supplier_payments:
		"id, organization_id, branch_id, supplier_id, invoice_id, payment_date, payment_method",
});

// Version 4: Add prescription_id to sales and backup_history table
db.version(4).stores({
	// Keep all existing tables unchanged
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
	// UPDATED: Added prescription_id index to sales
	sales: "id, branch_id, sale_number, sale_date, created_by, status, prescription_id",
	sale_items: "id, sale_id, product_id, batch_number",
	sale_payments: "id, sale_id, payment_method",
	suppliers: "id, organization_id, name",
	audit_logs: "id, organization_id, user_id, created_at, entity_type",
	system_settings:
		"id, organization_id, setting_key, [organization_id+setting_key]",
	licenses: "id, organization_id, license_key, tier",
	sync_queue: "id, status, priority, created_at",
	held_carts: "id, branch_id, created_at, label",
	returns: "id, branch_id, sale_id, return_number, return_date, processed_by",
	return_items: "id, return_id, sale_id, sale_item_id, product_id",
	user_permissions: "id, user_id",
	cash_sessions: "id, branch_id, user_id, status, opened_at, closed_at",
	notifications: "id, organization_id, user_id, type, created_at, read, read_at",
	purchase_orders:
		"id, organization_id, branch_id, po_number, supplier_id, status, created_at, expected_date",
	purchase_order_items: "id, po_id, product_id, status",
	goods_receipts:
		"id, organization_id, branch_id, grn_number, po_id, supplier_id, status, received_date",
	goods_receipt_items: "id, grn_id, product_id, batch_number",
	supplier_invoices:
		"id, organization_id, branch_id, invoice_number, supplier_id, grn_id, status, invoice_date, due_date",
	supplier_invoice_items: "id, invoice_id, product_id",
	supplier_accounts: "id, organization_id, supplier_id",
	supplier_payments:
		"id, organization_id, branch_id, supplier_id, invoice_id, payment_date, payment_method",
	// NEW: Backup history tracking
	backup_history:
		"id, organization_id, backup_type, status, created_at",
	// NEW: Backup schedule settings
	backup_schedules:
		"id, organization_id, schedule_type, enabled, last_run, next_run",
});

// Helper functions
export function generateId() {
	return crypto.randomUUID();
}

export function now() {
	return new Date().toISOString();
}

export default db;
