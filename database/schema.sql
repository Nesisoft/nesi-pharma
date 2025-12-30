-- PharmacyPMS SQLite Database Schema
-- Version: 1.0
-- Migrated from IndexedDB (Dexie.js) v3
-- Generated: December 2024

-- Enable foreign key support
PRAGMA foreign_keys = ON;

-- ============================================
-- 1. CORE ORGANIZATION TABLES
-- ============================================

-- Organizations (Root entity for multi-tenancy)
CREATE TABLE IF NOT EXISTS organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    address TEXT,
    subscription_tier TEXT NOT NULL DEFAULT 'basic' CHECK (subscription_tier IN ('basic', 'standard', 'professional', 'enterprise')),
    license_key TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_organizations_name ON organizations(name);
CREATE INDEX idx_organizations_subscription_tier ON organizations(subscription_tier);

-- Branches (Physical locations of an organization)
CREATE TABLE IF NOT EXISTS branches (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    name TEXT NOT NULL,
    address TEXT,
    phone TEXT,
    email TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX idx_branches_organization_id ON branches(organization_id);
CREATE INDEX idx_branches_name ON branches(name);

-- ============================================
-- 2. USER MANAGEMENT TABLES
-- ============================================

-- Users (System users with role-based access)
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT,
    username TEXT NOT NULL,
    email TEXT NOT NULL,
    password TEXT NOT NULL,
    full_name TEXT,
    phone TEXT,
    role TEXT NOT NULL DEFAULT 'cashier' CHECK (role IN ('admin', 'pharmacist', 'cashier')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login TEXT,
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX idx_users_username ON users(username);
CREATE INDEX idx_users_organization_id ON users(organization_id);
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role);

-- Sessions (Active user sessions)
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE UNIQUE INDEX idx_sessions_token ON sessions(token);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

-- User Permissions (Granular RBAC)
CREATE TABLE IF NOT EXISTS user_permissions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    permissions TEXT NOT NULL DEFAULT '{}', -- JSON object
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_user_permissions_user_id ON user_permissions(user_id);

-- ============================================
-- 3. PRODUCT & INVENTORY TABLES
-- ============================================

-- Product Categories
CREATE TABLE IF NOT EXISTS product_categories (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX idx_product_categories_organization_id ON product_categories(organization_id);
CREATE INDEX idx_product_categories_name ON product_categories(name);

-- Products (Medication catalog)
CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    category_id TEXT,
    name TEXT NOT NULL,
    generic_name TEXT,
    barcode TEXT,
    description TEXT,
    unit TEXT,
    requires_prescription INTEGER NOT NULL DEFAULT 0 CHECK (requires_prescription IN (0, 1)),
    reorder_level INTEGER DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    deleted_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES product_categories(id) ON DELETE SET NULL
);

CREATE INDEX idx_products_organization_id ON products(organization_id);
CREATE INDEX idx_products_category_id ON products(category_id);
CREATE INDEX idx_products_name ON products(name);
CREATE INDEX idx_products_generic_name ON products(generic_name);
CREATE INDEX idx_products_barcode ON products(barcode);

-- Product Barcodes (Multiple barcodes per product)
CREATE TABLE IF NOT EXISTS product_barcodes (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    barcode TEXT NOT NULL,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX idx_product_barcodes_product_id ON product_barcodes(product_id);
CREATE UNIQUE INDEX idx_product_barcodes_barcode ON product_barcodes(barcode);

-- Inventory (Stock with batch tracking)
CREATE TABLE IF NOT EXISTS inventory (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    batch_number TEXT NOT NULL,
    expiry_date TEXT,
    quantity_in_stock INTEGER NOT NULL DEFAULT 0,
    cost_price REAL NOT NULL DEFAULT 0,
    selling_price REAL NOT NULL DEFAULT 0,
    supplier_id TEXT,
    date_received TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL
);

CREATE INDEX idx_inventory_branch_id ON inventory(branch_id);
CREATE INDEX idx_inventory_product_id ON inventory(product_id);
CREATE INDEX idx_inventory_batch_number ON inventory(batch_number);
CREATE INDEX idx_inventory_expiry_date ON inventory(expiry_date);
CREATE UNIQUE INDEX idx_inventory_branch_product_batch ON inventory(branch_id, product_id, batch_number);

-- Stock Movements (Audit trail for stock changes)
CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    batch_number TEXT,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('sale', 'purchase', 'adjustment', 'return', 'transfer', 'expired')),
    quantity INTEGER NOT NULL,
    reference_type TEXT,
    reference_id TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_stock_movements_branch_id ON stock_movements(branch_id);
CREATE INDEX idx_stock_movements_product_id ON stock_movements(product_id);
CREATE INDEX idx_stock_movements_created_at ON stock_movements(created_at);

-- ============================================
-- 4. CUSTOMER & PRESCRIPTION TABLES
-- ============================================

-- Customers (Patient records)
CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    address TEXT,
    loyalty_points INTEGER NOT NULL DEFAULT 0,
    total_purchases REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX idx_customers_organization_id ON customers(organization_id);
CREATE INDEX idx_customers_full_name ON customers(full_name);
CREATE INDEX idx_customers_phone ON customers(phone);

-- Prescriptions
CREATE TABLE IF NOT EXISTS prescriptions (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    prescription_number TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    doctor_name TEXT,
    doctor_license TEXT,
    diagnosis TEXT,
    prescription_date TEXT,
    expiry_date TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispensed', 'expired', 'cancelled')),
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_prescriptions_organization_id ON prescriptions(organization_id);
CREATE INDEX idx_prescriptions_branch_id ON prescriptions(branch_id);
CREATE UNIQUE INDEX idx_prescriptions_prescription_number ON prescriptions(prescription_number);
CREATE INDEX idx_prescriptions_customer_id ON prescriptions(customer_id);

-- Prescription Items
CREATE TABLE IF NOT EXISTS prescription_items (
    id TEXT PRIMARY KEY,
    prescription_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    dosage TEXT,
    frequency TEXT,
    duration TEXT,
    dispensed_quantity INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX idx_prescription_items_prescription_id ON prescription_items(prescription_id);
CREATE INDEX idx_prescription_items_product_id ON prescription_items(product_id);

-- ============================================
-- 5. SALES TABLES
-- ============================================

-- Sales (POS transactions)
CREATE TABLE IF NOT EXISTS sales (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    sale_number TEXT NOT NULL,
    sale_date TEXT NOT NULL,
    customer_id TEXT,
    prescription_id TEXT,
    subtotal REAL NOT NULL DEFAULT 0,
    discount_amount REAL NOT NULL DEFAULT 0,
    tax_amount REAL NOT NULL DEFAULT 0,
    total_amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'voided', 'refunded')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
    FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_sales_branch_id ON sales(branch_id);
CREATE UNIQUE INDEX idx_sales_sale_number ON sales(sale_number);
CREATE INDEX idx_sales_sale_date ON sales(sale_date);
CREATE INDEX idx_sales_status ON sales(status);
CREATE INDEX idx_sales_created_by ON sales(created_by);

-- Sale Items (Line items in a sale)
CREATE TABLE IF NOT EXISTS sale_items (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    batch_number TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    unit_price REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0,
    line_total REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX idx_sale_items_sale_id ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product_id ON sale_items(product_id);
CREATE INDEX idx_sale_items_batch_number ON sale_items(batch_number);

-- Sale Payments
CREATE TABLE IF NOT EXISTS sale_payments (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit')),
    amount REAL NOT NULL DEFAULT 0,
    reference TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);

CREATE INDEX idx_sale_payments_sale_id ON sale_payments(sale_id);
CREATE INDEX idx_sale_payments_payment_method ON sale_payments(payment_method);

-- Held Carts (Suspended POS carts)
CREATE TABLE IF NOT EXISTS held_carts (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    label TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '[]', -- JSON array
    customer_id TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_held_carts_branch_id ON held_carts(branch_id);
CREATE INDEX idx_held_carts_label ON held_carts(label);
CREATE INDEX idx_held_carts_created_at ON held_carts(created_at);

-- ============================================
-- 6. SUPPLIER MANAGEMENT TABLES
-- ============================================

-- Suppliers
CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    name TEXT NOT NULL,
    contact_person TEXT,
    email TEXT,
    phone TEXT,
    address TEXT,
    payment_terms TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX idx_suppliers_organization_id ON suppliers(organization_id);
CREATE INDEX idx_suppliers_name ON suppliers(name);

-- ============================================
-- 7. PURCHASE ORDER TABLES
-- ============================================

-- Purchase Orders (Intent stage - NO stock impact)
CREATE TABLE IF NOT EXISTS purchase_orders (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    po_number TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'sent', 'partial', 'received', 'closed', 'cancelled')),
    expected_date TEXT,
    total_estimated_cost REAL NOT NULL DEFAULT 0,
    notes TEXT,
    created_by TEXT,
    approved_by TEXT,
    approved_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_purchase_orders_organization_id ON purchase_orders(organization_id);
CREATE INDEX idx_purchase_orders_branch_id ON purchase_orders(branch_id);
CREATE UNIQUE INDEX idx_purchase_orders_po_number ON purchase_orders(po_number);
CREATE INDEX idx_purchase_orders_supplier_id ON purchase_orders(supplier_id);
CREATE INDEX idx_purchase_orders_status ON purchase_orders(status);
CREATE INDEX idx_purchase_orders_expected_date ON purchase_orders(expected_date);
CREATE INDEX idx_purchase_orders_created_at ON purchase_orders(created_at);

-- Purchase Order Items
CREATE TABLE IF NOT EXISTS purchase_order_items (
    id TEXT PRIMARY KEY,
    po_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    expected_quantity INTEGER NOT NULL DEFAULT 0,
    received_quantity INTEGER NOT NULL DEFAULT 0,
    unit_cost REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'received')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (po_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX idx_purchase_order_items_po_id ON purchase_order_items(po_id);
CREATE INDEX idx_purchase_order_items_product_id ON purchase_order_items(product_id);
CREATE INDEX idx_purchase_order_items_status ON purchase_order_items(status);

-- ============================================
-- 8. GOODS RECEIVING TABLES
-- ============================================

-- Goods Receipts (GRN - Reality stage - ONLY place stock changes)
CREATE TABLE IF NOT EXISTS goods_receipts (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    grn_number TEXT NOT NULL,
    po_id TEXT,
    supplier_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
    received_date TEXT NOT NULL,
    invoice_number TEXT,
    notes TEXT,
    total_received_cost REAL NOT NULL DEFAULT 0,
    received_by TEXT,
    posted_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (po_id) REFERENCES purchase_orders(id) ON DELETE SET NULL,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
    FOREIGN KEY (received_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_goods_receipts_organization_id ON goods_receipts(organization_id);
CREATE INDEX idx_goods_receipts_branch_id ON goods_receipts(branch_id);
CREATE UNIQUE INDEX idx_goods_receipts_grn_number ON goods_receipts(grn_number);
CREATE INDEX idx_goods_receipts_po_id ON goods_receipts(po_id);
CREATE INDEX idx_goods_receipts_supplier_id ON goods_receipts(supplier_id);
CREATE INDEX idx_goods_receipts_status ON goods_receipts(status);
CREATE INDEX idx_goods_receipts_received_date ON goods_receipts(received_date);

-- Goods Receipt Items
CREATE TABLE IF NOT EXISTS goods_receipt_items (
    id TEXT PRIMARY KEY,
    grn_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    po_item_id TEXT,
    batch_number TEXT NOT NULL,
    expiry_date TEXT,
    received_quantity INTEGER NOT NULL DEFAULT 0,
    unit_cost REAL NOT NULL DEFAULT 0,
    selling_price REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (grn_id) REFERENCES goods_receipts(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (po_item_id) REFERENCES purchase_order_items(id) ON DELETE SET NULL
);

CREATE INDEX idx_goods_receipt_items_grn_id ON goods_receipt_items(grn_id);
CREATE INDEX idx_goods_receipt_items_product_id ON goods_receipt_items(product_id);
CREATE INDEX idx_goods_receipt_items_batch_number ON goods_receipt_items(batch_number);

-- ============================================
-- 9. SUPPLIER INVOICING TABLES
-- ============================================

-- Supplier Invoices (Financial - NO stock impact)
CREATE TABLE IF NOT EXISTS supplier_invoices (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    invoice_number TEXT NOT NULL,
    supplier_invoice_number TEXT,
    supplier_id TEXT NOT NULL,
    grn_id TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'partial', 'paid', 'cancelled', 'voided')),
    invoice_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    subtotal REAL NOT NULL DEFAULT 0,
    tax_amount REAL NOT NULL DEFAULT 0,
    discount_amount REAL NOT NULL DEFAULT 0,
    total_amount REAL NOT NULL DEFAULT 0,
    amount_paid REAL NOT NULL DEFAULT 0,
    balance_due REAL NOT NULL DEFAULT 0,
    notes TEXT,
    created_by TEXT,
    posted_by TEXT,
    posted_at TEXT,
    cancellation_reason TEXT,
    cancelled_at TEXT,
    cancelled_by TEXT,
    void_reason TEXT,
    voided_at TEXT,
    voided_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
    FOREIGN KEY (grn_id) REFERENCES goods_receipts(id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (posted_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (cancelled_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (voided_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_supplier_invoices_organization_id ON supplier_invoices(organization_id);
CREATE INDEX idx_supplier_invoices_branch_id ON supplier_invoices(branch_id);
CREATE UNIQUE INDEX idx_supplier_invoices_invoice_number ON supplier_invoices(invoice_number);
CREATE INDEX idx_supplier_invoices_supplier_id ON supplier_invoices(supplier_id);
CREATE INDEX idx_supplier_invoices_grn_id ON supplier_invoices(grn_id);
CREATE INDEX idx_supplier_invoices_status ON supplier_invoices(status);
CREATE INDEX idx_supplier_invoices_invoice_date ON supplier_invoices(invoice_date);
CREATE INDEX idx_supplier_invoices_due_date ON supplier_invoices(due_date);

-- Supplier Invoice Items
CREATE TABLE IF NOT EXISTS supplier_invoice_items (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    grn_item_id TEXT,
    description TEXT,
    quantity INTEGER NOT NULL DEFAULT 0,
    unit_cost REAL NOT NULL DEFAULT 0,
    line_total REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (invoice_id) REFERENCES supplier_invoices(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (grn_item_id) REFERENCES goods_receipt_items(id) ON DELETE SET NULL
);

CREATE INDEX idx_supplier_invoice_items_invoice_id ON supplier_invoice_items(invoice_id);
CREATE INDEX idx_supplier_invoice_items_product_id ON supplier_invoice_items(product_id);

-- Supplier Accounts (Accounts Payable ledger)
CREATE TABLE IF NOT EXISTS supplier_accounts (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    supplier_id TEXT NOT NULL UNIQUE,
    total_invoiced REAL NOT NULL DEFAULT 0,
    total_paid REAL NOT NULL DEFAULT 0,
    balance_due REAL NOT NULL DEFAULT 0,
    last_invoice_date TEXT,
    last_payment_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE
);

CREATE INDEX idx_supplier_accounts_organization_id ON supplier_accounts(organization_id);
CREATE UNIQUE INDEX idx_supplier_accounts_supplier_id ON supplier_accounts(supplier_id);

-- Supplier Payments
CREATE TABLE IF NOT EXISTS supplier_payments (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    supplier_id TEXT NOT NULL,
    invoice_id TEXT NOT NULL,
    payment_reference TEXT,
    amount REAL NOT NULL DEFAULT 0,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'bank_transfer', 'cheque', 'mobile_money')),
    payment_date TEXT NOT NULL,
    reference_number TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
    FOREIGN KEY (invoice_id) REFERENCES supplier_invoices(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_supplier_payments_organization_id ON supplier_payments(organization_id);
CREATE INDEX idx_supplier_payments_branch_id ON supplier_payments(branch_id);
CREATE INDEX idx_supplier_payments_supplier_id ON supplier_payments(supplier_id);
CREATE INDEX idx_supplier_payments_invoice_id ON supplier_payments(invoice_id);
CREATE INDEX idx_supplier_payments_payment_method ON supplier_payments(payment_method);
CREATE INDEX idx_supplier_payments_payment_date ON supplier_payments(payment_date);

-- ============================================
-- 10. RETURNS & REFUNDS TABLES
-- ============================================

-- Returns
CREATE TABLE IF NOT EXISTS returns (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    sale_id TEXT NOT NULL,
    return_number TEXT NOT NULL,
    return_date TEXT NOT NULL,
    reason TEXT,
    refund_amount REAL NOT NULL DEFAULT 0,
    refund_method TEXT,
    processed_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (processed_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_returns_branch_id ON returns(branch_id);
CREATE INDEX idx_returns_sale_id ON returns(sale_id);
CREATE UNIQUE INDEX idx_returns_return_number ON returns(return_number);
CREATE INDEX idx_returns_return_date ON returns(return_date);
CREATE INDEX idx_returns_processed_by ON returns(processed_by);

-- Return Items
CREATE TABLE IF NOT EXISTS return_items (
    id TEXT PRIMARY KEY,
    return_id TEXT NOT NULL,
    sale_id TEXT NOT NULL,
    sale_item_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    refund_amount REAL NOT NULL DEFAULT 0,
    restock INTEGER NOT NULL DEFAULT 1 CHECK (restock IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (return_id) REFERENCES returns(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_item_id) REFERENCES sale_items(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX idx_return_items_return_id ON return_items(return_id);
CREATE INDEX idx_return_items_sale_id ON return_items(sale_id);
CREATE INDEX idx_return_items_sale_item_id ON return_items(sale_item_id);
CREATE INDEX idx_return_items_product_id ON return_items(product_id);

-- ============================================
-- 11. CASH MANAGEMENT TABLES
-- ============================================

-- Cash Sessions
CREATE TABLE IF NOT EXISTS cash_sessions (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    opening_balance REAL NOT NULL DEFAULT 0,
    expected_closing REAL NOT NULL DEFAULT 0,
    actual_closing REAL,
    variance REAL,
    notes TEXT,
    opened_at TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at TEXT,
    FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_cash_sessions_branch_id ON cash_sessions(branch_id);
CREATE INDEX idx_cash_sessions_user_id ON cash_sessions(user_id);
CREATE INDEX idx_cash_sessions_status ON cash_sessions(status);
CREATE INDEX idx_cash_sessions_opened_at ON cash_sessions(opened_at);
CREATE INDEX idx_cash_sessions_closed_at ON cash_sessions(closed_at);

-- ============================================
-- 12. SYSTEM TABLES
-- ============================================

-- Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    branch_id TEXT,
    user_id TEXT,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    action TEXT NOT NULL,
    description TEXT,
    old_values TEXT, -- JSON
    new_values TEXT, -- JSON
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_audit_logs_organization_id ON audit_logs(organization_id);
CREATE INDEX idx_audit_logs_user_id ON audit_logs(user_id);
CREATE INDEX idx_audit_logs_entity_type ON audit_logs(entity_type);
CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at);

-- System Settings
CREATE TABLE IF NOT EXISTS system_settings (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    setting_key TEXT NOT NULL,
    setting_value TEXT,
    setting_type TEXT DEFAULT 'string' CHECK (setting_type IN ('string', 'number', 'boolean', 'json')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX idx_system_settings_organization_id ON system_settings(organization_id);
CREATE UNIQUE INDEX idx_system_settings_org_key ON system_settings(organization_id, setting_key);

-- Licenses
CREATE TABLE IF NOT EXISTS licenses (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    license_key TEXT NOT NULL,
    tier TEXT NOT NULL CHECK (tier IN ('basic', 'standard', 'professional', 'enterprise')),
    issued_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);

CREATE INDEX idx_licenses_organization_id ON licenses(organization_id);
CREATE UNIQUE INDEX idx_licenses_license_key ON licenses(license_key);
CREATE INDEX idx_licenses_tier ON licenses(tier);

-- Sync Queue (Offline sync)
CREATE TABLE IF NOT EXISTS sync_queue (
    id TEXT PRIMARY KEY,
    operation TEXT NOT NULL,
    table_name TEXT NOT NULL,
    data TEXT NOT NULL, -- JSON
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    priority INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sync_queue_status ON sync_queue(status);
CREATE INDEX idx_sync_queue_priority ON sync_queue(priority);
CREATE INDEX idx_sync_queue_created_at ON sync_queue(created_at);

-- Notifications
CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    user_id TEXT,
    type TEXT NOT NULL CHECK (type IN ('expiry_alert', 'low_stock', 'system', 'payment_due', 'order_update')),
    title TEXT NOT NULL,
    message TEXT,
    data TEXT, -- JSON
    read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
    read_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_notifications_organization_id ON notifications(organization_id);
CREATE INDEX idx_notifications_user_id ON notifications(user_id);
CREATE INDEX idx_notifications_type ON notifications(type);
CREATE INDEX idx_notifications_read ON notifications(read);
CREATE INDEX idx_notifications_created_at ON notifications(created_at);

-- ============================================
-- TRIGGERS FOR AUTOMATIC TIMESTAMP UPDATES
-- ============================================

-- Organizations updated_at trigger
CREATE TRIGGER update_organizations_timestamp
AFTER UPDATE ON organizations
BEGIN
    UPDATE organizations SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Products updated_at trigger
CREATE TRIGGER update_products_timestamp
AFTER UPDATE ON products
BEGIN
    UPDATE products SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Inventory updated_at trigger
CREATE TRIGGER update_inventory_timestamp
AFTER UPDATE ON inventory
BEGIN
    UPDATE inventory SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Customers updated_at trigger
CREATE TRIGGER update_customers_timestamp
AFTER UPDATE ON customers
BEGIN
    UPDATE customers SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Suppliers updated_at trigger
CREATE TRIGGER update_suppliers_timestamp
AFTER UPDATE ON suppliers
BEGIN
    UPDATE suppliers SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Purchase Orders updated_at trigger
CREATE TRIGGER update_purchase_orders_timestamp
AFTER UPDATE ON purchase_orders
BEGIN
    UPDATE purchase_orders SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Goods Receipts updated_at trigger
CREATE TRIGGER update_goods_receipts_timestamp
AFTER UPDATE ON goods_receipts
BEGIN
    UPDATE goods_receipts SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Supplier Invoices updated_at trigger
CREATE TRIGGER update_supplier_invoices_timestamp
AFTER UPDATE ON supplier_invoices
BEGIN
    UPDATE supplier_invoices SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Supplier Accounts updated_at trigger
CREATE TRIGGER update_supplier_accounts_timestamp
AFTER UPDATE ON supplier_accounts
BEGIN
    UPDATE supplier_accounts SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- System Settings updated_at trigger
CREATE TRIGGER update_system_settings_timestamp
AFTER UPDATE ON system_settings
BEGIN
    UPDATE system_settings SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- ============================================
-- VIEWS FOR COMMON QUERIES
-- ============================================

-- View: Current inventory with product details
CREATE VIEW IF NOT EXISTS v_inventory_details AS
SELECT
    i.id,
    i.branch_id,
    b.name AS branch_name,
    i.product_id,
    p.name AS product_name,
    p.generic_name,
    p.barcode,
    pc.name AS category_name,
    i.batch_number,
    i.expiry_date,
    i.quantity_in_stock,
    i.cost_price,
    i.selling_price,
    i.supplier_id,
    s.name AS supplier_name,
    i.is_active
FROM inventory i
JOIN branches b ON i.branch_id = b.id
JOIN products p ON i.product_id = p.id
LEFT JOIN product_categories pc ON p.category_id = pc.id
LEFT JOIN suppliers s ON i.supplier_id = s.id;

-- View: Low stock alerts
CREATE VIEW IF NOT EXISTS v_low_stock_alerts AS
SELECT
    p.organization_id,
    i.branch_id,
    b.name AS branch_name,
    i.product_id,
    p.name AS product_name,
    p.reorder_level,
    SUM(i.quantity_in_stock) AS total_stock
FROM inventory i
JOIN products p ON i.product_id = p.id
JOIN branches b ON i.branch_id = b.id
WHERE i.is_active = 1
GROUP BY i.branch_id, i.product_id
HAVING SUM(i.quantity_in_stock) <= p.reorder_level;

-- View: Expiring soon (within 90 days)
CREATE VIEW IF NOT EXISTS v_expiring_soon AS
SELECT
    i.id,
    i.branch_id,
    b.name AS branch_name,
    i.product_id,
    p.name AS product_name,
    i.batch_number,
    i.expiry_date,
    i.quantity_in_stock,
    CAST(julianday(i.expiry_date) - julianday('now') AS INTEGER) AS days_until_expiry
FROM inventory i
JOIN products p ON i.product_id = p.id
JOIN branches b ON i.branch_id = b.id
WHERE i.is_active = 1
    AND i.quantity_in_stock > 0
    AND i.expiry_date IS NOT NULL
    AND julianday(i.expiry_date) - julianday('now') <= 90
ORDER BY i.expiry_date ASC;

-- View: Sales summary by day
CREATE VIEW IF NOT EXISTS v_daily_sales_summary AS
SELECT
    branch_id,
    sale_date,
    COUNT(*) AS total_transactions,
    SUM(subtotal) AS total_subtotal,
    SUM(discount_amount) AS total_discounts,
    SUM(tax_amount) AS total_tax,
    SUM(total_amount) AS total_revenue
FROM sales
WHERE status = 'completed'
GROUP BY branch_id, sale_date;

-- View: Supplier account balances
CREATE VIEW IF NOT EXISTS v_supplier_balances AS
SELECT
    s.id AS supplier_id,
    s.organization_id,
    s.name AS supplier_name,
    s.phone,
    s.email,
    COALESCE(sa.total_invoiced, 0) AS total_invoiced,
    COALESCE(sa.total_paid, 0) AS total_paid,
    COALESCE(sa.balance_due, 0) AS balance_due,
    sa.last_invoice_date,
    sa.last_payment_date
FROM suppliers s
LEFT JOIN supplier_accounts sa ON s.id = sa.supplier_id
WHERE s.is_active = 1;

-- ============================================
-- END OF SCHEMA
-- ============================================
