# Pharmacy Management System - Database Schema & Migration Strategy

## Table of Contents
1. [Database Overview](#database-overview)
2. [Complete Schema Documentation](#complete-schema-documentation)
3. [Entity Relationships](#entity-relationships)
4. [Migration Strategy](#migration-strategy)
5. [API Design](#api-design)
6. [Caching Strategy](#caching-strategy)
7. [Incremental Migration Plan](#incremental-migration-plan)

---

# Part 1: Database Overview

## Database Information
- **Database Name:** PharmacyPMS
- **Current Technology:** Dexie.js (IndexedDB wrapper)
- **Schema Version:** 5
- **Source File:** `/src/services/database/db.js`

## Architecture Characteristics
- **Multi-tenant:** All tables include `organization_id` for tenant isolation
- **Multi-branch:** Branch-level operations via `branch_id`
- **Soft deletes:** Uses `is_active` flag or `deleted_at` timestamp
- **Audit trail:** Comprehensive logging via `audit_logs` table
- **Batch-based inventory:** Tracks stock by product + batch + branch

---

# Part 2: Complete Schema Documentation

## 2.1 Organization & Access Control Tables

### 2.1.1 `organizations`
**Purpose:** Store pharmacy organization/company details

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| name | STRING | NO | Organization name |
| email | STRING | YES | Contact email |
| phone | STRING | YES | Contact phone |
| address | STRING | YES | Physical address |
| subscription_tier | STRING | NO | License tier: 'basic', 'standard', 'professional', 'enterprise' |
| license_key | STRING | YES | Active license key |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, name, subscription_tier`

---

### 2.1.2 `branches`
**Purpose:** Manage multiple pharmacy branches/locations

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| name | STRING | NO | Branch name |
| address | STRING | YES | Branch address |
| phone | STRING | YES | Branch phone |
| email | STRING | YES | Branch email |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| is_main | INTEGER | NO | 1=main branch, 0=secondary |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, organization_id, name`

---

### 2.1.3 `users`
**Purpose:** Store user accounts with role-based access

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | YES | Foreign key → branches.id |
| username | STRING | NO | Unique login username (lowercase) |
| email | STRING | YES | User email (lowercase) |
| password_hash | STRING | NO | Bcrypt hashed password |
| full_name | STRING | YES | Display name |
| phone | STRING | YES | User phone |
| role | STRING | NO | 'admin', 'pharmacist', 'technician', 'cashier' |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| password_reset_required | BOOLEAN | YES | Force password change on next login |
| password_reset_at | STRING (ISO) | YES | When password was reset |
| last_login_at | STRING (ISO) | YES | Last successful login |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, username, email, role`

---

### 2.1.4 `sessions`
**Purpose:** Track user login sessions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| user_id | STRING (UUID) | NO | Foreign key → users.id |
| token | STRING | NO | Session token (UUID) |
| expires_at | STRING (ISO) | NO | Session expiration timestamp |
| created_at | STRING (ISO) | NO | Session creation timestamp |

**Indexes:** `id, user_id, token, expires_at`

---

### 2.1.5 `user_permissions`
**Purpose:** Granular role-based access control

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| user_id | STRING (UUID) | NO | Foreign key → users.id |
| permission | STRING | NO | Permission key |
| granted | BOOLEAN | NO | Whether permission is granted |

**Indexes:** `id, user_id`

---

## 2.2 Product & Inventory Tables

### 2.2.1 `product_categories`
**Purpose:** Product classification/categorization

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| name | STRING | NO | Category name |
| description | STRING | YES | Category description |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, name`

---

### 2.2.2 `products`
**Purpose:** Master product catalog

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| category_id | STRING (UUID) | YES | Foreign key → product_categories.id |
| name | STRING | NO | Product name |
| generic_name | STRING | YES | Generic/scientific name |
| brand | STRING | YES | Manufacturer/brand |
| barcode | STRING | YES | Primary barcode |
| description | STRING | YES | Product description |
| dosage_form | STRING | YES | Tablet, Capsule, Syrup, etc. |
| strength | STRING | YES | Dosage strength (e.g., "500mg") |
| unit_of_measure | STRING | YES | Pieces, Boxes, Bottles, etc. |
| reorder_level | INTEGER | YES | Low stock threshold |
| requires_prescription | BOOLEAN | YES | Prescription required flag |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |
| deleted_at | STRING (ISO) | YES | Soft delete timestamp |

**Indexes:** `id, organization_id, category_id, name, generic_name, barcode`

---

### 2.2.3 `product_barcodes`
**Purpose:** Track multiple barcodes per product

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| barcode | STRING | NO | Barcode value |
| is_primary | INTEGER | YES | 1=primary barcode |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, product_id, barcode`

---

### 2.2.4 `inventory`
**Purpose:** Stock tracking by batch and expiry (CRITICAL TABLE)

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| batch_number | STRING | NO | Batch/lot number |
| expiry_date | STRING (DATE) | YES | Expiration date (YYYY-MM-DD) |
| quantity_in_stock | NUMBER | NO | Current stock quantity |
| cost_price | NUMBER | NO | Purchase/cost price |
| selling_price | NUMBER | NO | Retail selling price |
| supplier_id | STRING (UUID) | YES | Foreign key → suppliers.id |
| date_received | STRING (DATE) | YES | Date stock was received |
| invoice_number | STRING | YES | Supplier invoice reference |
| grn_id | STRING (UUID) | YES | Foreign key → goods_receipts.id |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, branch_id, product_id, batch_number, expiry_date, [branch_id+product_id+batch_number]`

**Composite Index:** `[branch_id+product_id+batch_number]` ensures unique batch tracking per product per branch

---

### 2.2.5 `stock_movements`
**Purpose:** Audit trail for all inventory transactions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| batch_number | STRING | YES | Batch number affected |
| movement_type | STRING | NO | 'in', 'out', 'adjustment', 'return' |
| quantity | NUMBER | NO | Quantity moved (positive) |
| previous_quantity | NUMBER | YES | Stock before movement |
| new_quantity | NUMBER | YES | Stock after movement |
| reference_type | STRING | YES | 'sale', 'goods_receipt', 'adjustment', 'return' |
| reference_id | STRING (UUID) | YES | ID of related transaction |
| reference_number | STRING | YES | Human-readable reference |
| reason | STRING | YES | Movement reason/notes |
| created_by | STRING (UUID) | YES | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Movement timestamp |

**Indexes:** `id, branch_id, product_id, created_at`

---

## 2.3 Customer & Prescription Tables

### 2.3.1 `customers`
**Purpose:** Customer profiles for retail sales

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| full_name | STRING | NO | Customer name |
| phone | STRING | YES | Phone number |
| email | STRING | YES | Email address |
| address | STRING | YES | Physical address |
| date_of_birth | STRING (DATE) | YES | Birth date |
| gender | STRING | YES | 'male', 'female', 'other' |
| notes | STRING | YES | Customer notes |
| loyalty_points | NUMBER | NO | Loyalty points balance |
| total_purchases | NUMBER | NO | Total purchase amount |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, phone, full_name`

---

### 2.3.2 `prescriptions`
**Purpose:** Medical prescriptions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| prescription_number | STRING | NO | Unique prescription reference |
| customer_id | STRING (UUID) | YES | Foreign key → customers.id |
| prescriber_name | STRING | YES | Doctor/prescriber name |
| prescriber_license | STRING | YES | Prescriber license number |
| diagnosis | STRING | YES | Diagnosis notes |
| notes | STRING | YES | Additional notes |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, organization_id, branch_id, prescription_number, customer_id`

---

### 2.3.3 `prescription_items`
**Purpose:** Line items in prescriptions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| prescription_id | STRING (UUID) | NO | Foreign key → prescriptions.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| quantity | NUMBER | NO | Prescribed quantity |
| dosage | STRING | YES | Dosage instructions |
| frequency | STRING | YES | Frequency instructions |
| duration | STRING | YES | Treatment duration |
| notes | STRING | YES | Item notes |

**Indexes:** `id, prescription_id, product_id`

---

## 2.4 Sales & Returns Tables

### 2.4.1 `sales`
**Purpose:** Sales transactions (POS)

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| sale_number | STRING | NO | Unique sale reference |
| sale_date | STRING (ISO) | NO | Sale date/time |
| customer_id | STRING (UUID) | YES | Foreign key → customers.id |
| prescription_id | STRING (UUID) | YES | Foreign key → prescriptions.id |
| subtotal | NUMBER | NO | Subtotal before discount |
| discount_amount | NUMBER | NO | Discount amount |
| tax_amount | NUMBER | NO | Tax amount |
| total_amount | NUMBER | NO | Final total |
| payment_method | STRING | NO | 'Cash', 'Card', 'Mobile Money', etc. |
| is_mixed_payment | BOOLEAN | NO | Multiple payment methods used |
| amount_tendered | NUMBER | YES | Amount given by customer |
| change_amount | NUMBER | YES | Change returned |
| status | STRING | NO | 'completed', 'partially_refunded', 'refunded' |
| refund_total | NUMBER | YES | Total amount refunded |
| net_amount | NUMBER | YES | Total minus refunds |
| net_item_count | NUMBER | YES | Items remaining after returns |
| created_by | STRING (UUID) | NO | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, branch_id, sale_number, sale_date, created_by, status, prescription_id`

---

### 2.4.2 `sale_items`
**Purpose:** Items sold in each transaction

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| sale_id | STRING (UUID) | NO | Foreign key → sales.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| batch_number | STRING | NO | Batch sold from |
| expiry_date | STRING (DATE) | YES | Batch expiry date |
| quantity | NUMBER | NO | Quantity sold |
| cost_price | NUMBER | YES | Cost at time of sale |
| unit_price | NUMBER | NO | Selling price per unit |
| discount_amount | NUMBER | YES | Line item discount |
| subtotal | NUMBER | NO | Line total (qty × price) |
| quantity_refunded | NUMBER | YES | Quantity returned |
| refunded_amount | NUMBER | YES | Amount refunded for this item |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | YES | Last update timestamp |

**Indexes:** `id, sale_id, product_id, batch_number`

---

### 2.4.3 `sale_payments`
**Purpose:** Payment details for mixed payments

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| sale_id | STRING (UUID) | NO | Foreign key → sales.id |
| payment_method | STRING | NO | Payment method used |
| amount | NUMBER | NO | Amount paid with this method |
| reference | STRING | YES | Payment reference (e.g., transaction ID) |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, sale_id, payment_method`

---

### 2.4.4 `returns`
**Purpose:** Sales returns/refunds header

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| sale_id | STRING (UUID) | NO | Foreign key → sales.id |
| sale_number | STRING | YES | Original sale number |
| return_number | STRING | NO | Unique return reference |
| return_date | STRING (ISO) | NO | Return date/time |
| total_refund_amount | NUMBER | NO | Total refund amount |
| refund_reason | STRING | NO | Reason code |
| refund_method | STRING | NO | 'cash', 'store_credit', 'original_method' |
| notes | STRING | YES | Return notes |
| processed_by | STRING (UUID) | NO | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, branch_id, sale_id, return_number, return_date, processed_by`

---

### 2.4.5 `return_items`
**Purpose:** Items included in returns

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| return_id | STRING (UUID) | NO | Foreign key → returns.id |
| sale_id | STRING (UUID) | NO | Foreign key → sales.id |
| sale_item_id | STRING (UUID) | NO | Foreign key → sale_items.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| batch_number | STRING | YES | Batch being returned |
| quantity_returned | NUMBER | NO | Quantity returned |
| unit_price | NUMBER | NO | Unit price at time of sale |
| refund_amount | NUMBER | NO | Line refund amount |
| restore_inventory | BOOLEAN | NO | Whether to restore stock |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, return_id, sale_id, sale_item_id, product_id`

---

## 2.5 Supplier & Procurement Tables

### 2.5.1 `suppliers`
**Purpose:** Supplier master data

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| name | STRING | NO | Supplier name |
| contact_person | STRING | YES | Primary contact name |
| phone | STRING | YES | Phone number |
| email | STRING | YES | Email address |
| address | STRING | YES | Physical address |
| notes | STRING | YES | Supplier notes |
| payment_terms | STRING | YES | Payment terms description |
| is_active | INTEGER | NO | 1=active, 0=inactive |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, name`

---

### 2.5.2 `purchase_orders`
**Purpose:** Supplier purchase orders (INTENT/PLANNING stage - NO stock impact)

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| po_number | STRING | NO | Unique PO reference (PO-YYYY-NNNN) |
| supplier_id | STRING (UUID) | NO | Foreign key → suppliers.id |
| status | STRING | NO | 'draft', 'approved', 'sent', 'partial', 'received', 'closed', 'cancelled' |
| expected_date | STRING (DATE) | YES | Expected delivery date |
| total_estimated_cost | NUMBER | NO | Total estimated order value |
| notes | STRING | YES | Order notes |
| created_by | STRING (UUID) | NO | Foreign key → users.id |
| approved_by | STRING (UUID) | YES | Foreign key → users.id |
| approved_at | STRING (ISO) | YES | Approval timestamp |
| sent_at | STRING (ISO) | YES | Sent to supplier timestamp |
| cancellation_reason | STRING | YES | Reason if cancelled |
| cancelled_at | STRING (ISO) | YES | Cancellation timestamp |
| cancelled_by | STRING (UUID) | YES | Foreign key → users.id |
| closed_at | STRING (ISO) | YES | Closure timestamp |
| closed_by | STRING (UUID) | YES | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, branch_id, po_number, supplier_id, status, created_at, expected_date`

---

### 2.5.3 `purchase_order_items`
**Purpose:** Line items in purchase orders

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| po_id | STRING (UUID) | NO | Foreign key → purchase_orders.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| expected_quantity | NUMBER | NO | Ordered quantity |
| received_quantity | NUMBER | NO | Quantity received so far |
| unit_cost | NUMBER | NO | Expected unit cost |
| status | STRING | NO | 'pending', 'partial', 'received' |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, po_id, product_id, status`

---

### 2.5.4 `goods_receipts`
**Purpose:** Goods received notes (REALITY stage - ONLY place stock changes)

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| grn_number | STRING | NO | Unique GRN reference (GRN-YYYY-NNNN) |
| po_id | STRING (UUID) | YES | Foreign key → purchase_orders.id |
| supplier_id | STRING (UUID) | NO | Foreign key → suppliers.id |
| status | STRING | NO | 'draft', 'posted', 'cancelled' |
| received_date | STRING (DATE) | NO | Date goods received |
| invoice_number | STRING | YES | Supplier invoice number |
| notes | STRING | YES | Receipt notes |
| total_received_cost | NUMBER | NO | Total value received |
| received_by | STRING (UUID) | NO | Foreign key → users.id |
| posted_at | STRING (ISO) | YES | Posting timestamp |
| posted_by | STRING (UUID) | YES | Foreign key → users.id |
| cancellation_reason | STRING | YES | Reason if cancelled |
| cancelled_at | STRING (ISO) | YES | Cancellation timestamp |
| cancelled_by | STRING (UUID) | YES | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, branch_id, grn_number, po_id, supplier_id, status, received_date`

---

### 2.5.5 `goods_receipt_items`
**Purpose:** Items received in goods receipts

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| grn_id | STRING (UUID) | NO | Foreign key → goods_receipts.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| po_item_id | STRING (UUID) | YES | Foreign key → purchase_order_items.id |
| batch_number | STRING | NO | Batch/lot number |
| expiry_date | STRING (DATE) | YES | Expiration date |
| received_quantity | NUMBER | NO | Quantity received |
| unit_cost | NUMBER | NO | Actual unit cost |
| selling_price | NUMBER | NO | Selling price to set |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, grn_id, product_id, batch_number`

---

### 2.5.6 `supplier_invoices`
**Purpose:** Supplier billing documents (FINANCIAL claims - NO stock impact)

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| invoice_number | STRING | NO | Our internal invoice reference |
| supplier_invoice_number | STRING | YES | Supplier's invoice number |
| supplier_id | STRING (UUID) | NO | Foreign key → suppliers.id |
| grn_id | STRING (UUID) | YES | Foreign key → goods_receipts.id |
| status | STRING | NO | 'draft', 'posted', 'partial', 'paid', 'cancelled', 'voided' |
| invoice_date | STRING (DATE) | NO | Invoice date |
| due_date | STRING (DATE) | YES | Payment due date |
| subtotal | NUMBER | NO | Subtotal before tax/discount |
| tax_amount | NUMBER | NO | Tax amount |
| discount_amount | NUMBER | NO | Discount amount |
| total_amount | NUMBER | NO | Final invoice total |
| amount_paid | NUMBER | NO | Amount paid so far |
| balance_due | NUMBER | NO | Remaining balance |
| notes | STRING | YES | Invoice notes |
| created_by | STRING (UUID) | NO | Foreign key → users.id |
| posted_at | STRING (ISO) | YES | Posting timestamp |
| posted_by | STRING (UUID) | YES | Foreign key → users.id |
| cancellation_reason | STRING | YES | Reason if cancelled |
| cancelled_at | STRING (ISO) | YES | Cancellation timestamp |
| cancelled_by | STRING (UUID) | YES | Foreign key → users.id |
| void_reason | STRING | YES | Reason if voided |
| voided_at | STRING (ISO) | YES | Void timestamp |
| voided_by | STRING (UUID) | YES | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, branch_id, invoice_number, supplier_id, grn_id, status, invoice_date, due_date`

---

### 2.5.7 `supplier_invoice_items`
**Purpose:** Line items in supplier invoices

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| invoice_id | STRING (UUID) | NO | Foreign key → supplier_invoices.id |
| product_id | STRING (UUID) | NO | Foreign key → products.id |
| grn_item_id | STRING (UUID) | YES | Foreign key → goods_receipt_items.id |
| description | STRING | YES | Line item description |
| quantity | NUMBER | NO | Quantity invoiced |
| unit_cost | NUMBER | NO | Unit cost |
| line_total | NUMBER | NO | Line total (qty × cost) |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, invoice_id, product_id`

---

### 2.5.8 `supplier_accounts`
**Purpose:** Accounts payable ledger for suppliers

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| supplier_id | STRING (UUID) | NO | Foreign key → suppliers.id |
| total_invoiced | NUMBER | NO | Total amount invoiced |
| total_paid | NUMBER | NO | Total amount paid |
| balance_due | NUMBER | NO | Outstanding balance |
| last_invoice_date | STRING (DATE) | YES | Date of last invoice |
| last_payment_date | STRING (DATE) | YES | Date of last payment |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, supplier_id`

---

### 2.5.9 `supplier_payments`
**Purpose:** Track supplier payment transactions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| supplier_id | STRING (UUID) | NO | Foreign key → suppliers.id |
| invoice_id | STRING (UUID) | NO | Foreign key → supplier_invoices.id |
| payment_reference | STRING | NO | Payment reference number |
| amount | NUMBER | NO | Payment amount |
| payment_method | STRING | NO | 'cash', 'bank_transfer', 'cheque', 'mobile_money', 'credit_note' |
| payment_date | STRING (DATE) | NO | Payment date |
| reference_number | STRING | YES | External reference (cheque #, transfer ID) |
| notes | STRING | YES | Payment notes |
| created_by | STRING (UUID) | NO | Foreign key → users.id |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, organization_id, branch_id, supplier_id, invoice_id, payment_date, payment_method`

---

## 2.6 Operations Tables

### 2.6.1 `cash_sessions`
**Purpose:** Track cashier shift sessions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| session_number | STRING | NO | Unique session reference |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| user_id | STRING (UUID) | NO | Foreign key → users.id |
| opening_balance | NUMBER | NO | Cash at start of shift |
| closing_balance | NUMBER | YES | Cash at end of shift |
| expected_balance | NUMBER | YES | Calculated expected cash |
| variance | NUMBER | YES | Difference (closing - expected) |
| cash_sales | NUMBER | YES | Total cash sales during session |
| cash_refunds | NUMBER | YES | Total cash refunds during session |
| transaction_count | NUMBER | YES | Number of transactions |
| refund_count | NUMBER | YES | Number of refunds |
| status | STRING | NO | 'open', 'closed' |
| opened_at | STRING (ISO) | NO | Session start time |
| closed_at | STRING (ISO) | YES | Session end time |
| opening_notes | STRING | YES | Notes at opening |
| closing_notes | STRING | YES | Notes at closing |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, branch_id, user_id, status, opened_at, closed_at`

---

### 2.6.2 `held_carts`
**Purpose:** POS carts saved for later completion

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| branch_id | STRING (UUID) | NO | Foreign key → branches.id |
| created_by | STRING (UUID) | NO | Foreign key → users.id |
| label | STRING | NO | Cart label/name |
| phone | STRING | YES | Customer phone for identification |
| items | JSON/ARRAY | NO | Cart items as JSON |
| item_count | NUMBER | NO | Total item count |
| subtotal | NUMBER | NO | Cart subtotal |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, branch_id, created_at, label`

---

### 2.6.3 `notifications`
**Purpose:** System notifications and alerts

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| user_id | STRING (UUID) | YES | Target user (null = all users) |
| type | STRING | NO | Notification type |
| title | STRING | YES | Notification title |
| message | STRING | NO | Notification message |
| data | JSON | YES | Additional data payload |
| read | BOOLEAN | NO | Read status |
| read_at | STRING (ISO) | YES | When notification was read |
| created_at | STRING (ISO) | NO | Creation timestamp |

**Indexes:** `id, organization_id, user_id, type, created_at, read, read_at`

---

## 2.7 System Tables

### 2.7.1 `audit_logs`
**Purpose:** Comprehensive audit trail for all transactions

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| branch_id | STRING (UUID) | YES | Foreign key → branches.id |
| user_id | STRING (UUID) | NO | Foreign key → users.id |
| entity_type | STRING | NO | Type of entity (user, product, sale, etc.) |
| entity_id | STRING (UUID) | YES | ID of affected entity |
| action | STRING | NO | Action performed (create, update, delete, etc.) |
| description | STRING | NO | Human-readable description |
| old_values | JSON/STRING | YES | Previous values (JSON string) |
| new_values | JSON/STRING | YES | New values (JSON string) |
| metadata | JSON/STRING | YES | Additional context (JSON string) |
| ip_address | STRING | YES | Client IP (not available in browser) |
| user_agent | STRING | YES | Browser user agent |
| created_at | STRING (ISO) | NO | Event timestamp |

**Indexes:** `id, organization_id, user_id, created_at, entity_type`

---

### 2.7.2 `system_settings`
**Purpose:** Configuration and feature flags

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| setting_key | STRING | NO | Setting identifier |
| setting_value | STRING | NO | Setting value |
| setting_type | STRING | YES | Value type (string, number, boolean, json) |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, setting_key, [organization_id+setting_key]`

**Composite Index:** `[organization_id+setting_key]` ensures unique settings per organization

---

### 2.7.3 `licenses`
**Purpose:** License and subscription management

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| license_key | STRING | NO | License key |
| tier | STRING | NO | 'basic', 'standard', 'professional', 'enterprise' |
| status | STRING | NO | 'active', 'deactivated', 'replaced', 'revoked' |
| duration | NUMBER | YES | License duration in days |
| valid_from | STRING (ISO) | YES | License validity start |
| activated_at | STRING (ISO) | YES | Activation timestamp |
| expires_at | STRING (ISO) | YES | Expiration timestamp |
| deactivated_at | STRING (ISO) | YES | Deactivation timestamp |
| features | JSON/STRING | YES | Enabled features (JSON) |
| limits | JSON/STRING | YES | Resource limits (JSON) |
| activation_id | STRING | YES | Server activation ID |
| server_license_id | STRING | YES | Server license ID |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, license_key, tier`

---

### 2.7.4 `sync_queue`
**Purpose:** Queue for data synchronization

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| status | STRING | NO | 'pending', 'processing', 'completed', 'failed' |
| priority | NUMBER | NO | Sync priority (higher = more urgent) |
| entity_type | STRING | YES | Type of entity to sync |
| entity_id | STRING (UUID) | YES | ID of entity to sync |
| operation | STRING | YES | 'create', 'update', 'delete' |
| data | JSON | YES | Data payload |
| error_message | STRING | YES | Error if failed |
| retry_count | NUMBER | YES | Number of retry attempts |
| created_at | STRING (ISO) | NO | Queue timestamp |
| processed_at | STRING (ISO) | YES | Processing timestamp |

**Indexes:** `id, status, priority, created_at`

---

### 2.7.5 `backup_history`
**Purpose:** Database backup records

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| backup_type | STRING | NO | 'local', 'google_drive', 'auto_local', 'auto_google_drive' |
| status | STRING | NO | 'success', 'failed' |
| filename | STRING | YES | Backup filename |
| file_id | STRING | YES | Google Drive file ID |
| file_size | NUMBER | YES | File size in bytes |
| record_count | NUMBER | YES | Number of records backed up |
| error_message | STRING | YES | Error message if failed |
| created_at | STRING (ISO) | NO | Backup timestamp |

**Indexes:** `id, organization_id, backup_type, status, created_at`

---

### 2.7.6 `backup_schedules`
**Purpose:** Backup scheduling configuration

| Column | Type | Nullable | Description |
|--------|------|----------|-------------|
| id | STRING (UUID) | NO | Primary key |
| organization_id | STRING (UUID) | NO | Foreign key → organizations.id |
| schedule_type | STRING | NO | 'hourly', 'daily', 'weekly' |
| enabled | BOOLEAN | NO | Whether schedule is active |
| backup_destination | STRING | NO | 'local', 'google_drive' |
| preferred_time | STRING | YES | Time for daily backups (HH:MM) |
| preferred_day | NUMBER | YES | Day for weekly backups (0-6) |
| last_run | STRING (ISO) | YES | Last execution timestamp |
| next_run | STRING (ISO) | YES | Next scheduled execution |
| created_at | STRING (ISO) | NO | Creation timestamp |
| updated_at | STRING (ISO) | NO | Last update timestamp |

**Indexes:** `id, organization_id, schedule_type, enabled, last_run, next_run`

---

# Part 3: Entity Relationships

## 3.1 Visual Relationship Diagram (Text)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              ORGANIZATIONS                                   │
│                                   │                                          │
│         ┌─────────────┬───────────┼───────────┬─────────────┐               │
│         ▼             ▼           ▼           ▼             ▼               │
│     branches       users      licenses   suppliers    customers             │
│         │             │                       │             │               │
│         │             │                       │             │               │
│         ▼             ▼                       ▼             ▼               │
│  ┌──────────────────────────────────────────────────────────────┐           │
│  │                        BRANCH LEVEL                           │           │
│  │  ┌───────────┐    ┌───────────┐    ┌───────────────────┐    │           │
│  │  │ inventory │◄───│  products │    │  purchase_orders  │    │           │
│  │  └───────────┘    └───────────┘    └───────────────────┘    │           │
│  │        │                │                    │               │           │
│  │        │                │                    ▼               │           │
│  │        │                │          ┌─────────────────┐       │           │
│  │        │                │          │ goods_receipts  │───────┼──► STOCK  │
│  │        │                │          └─────────────────┘       │   CHANGES │
│  │        │                │                    │               │           │
│  │        ▼                │                    ▼               │           │
│  │  ┌───────────┐          │          ┌─────────────────┐       │           │
│  │  │   sales   │◄─────────┘          │supplier_invoices│       │           │
│  │  └───────────┘                     └─────────────────┘       │           │
│  │        │                                     │               │           │
│  │        ▼                                     ▼               │           │
│  │  ┌───────────┐                     ┌─────────────────┐       │           │
│  │  │  returns  │                     │supplier_payments│       │           │
│  │  └───────────┘                     └─────────────────┘       │           │
│  └──────────────────────────────────────────────────────────────┘           │
└─────────────────────────────────────────────────────────────────────────────┘
```

## 3.2 Key Relationships

### Organization Hierarchy
- `organizations` 1:N `branches`
- `organizations` 1:N `users`
- `organizations` 1:N `products`
- `organizations` 1:N `customers`
- `organizations` 1:N `suppliers`
- `organizations` 1:N `licenses`

### Product & Inventory
- `products` 1:N `inventory` (via product_id)
- `products` N:1 `product_categories` (via category_id)
- `products` 1:N `product_barcodes`
- `inventory` is keyed by `[branch_id + product_id + batch_number]`

### Sales Flow
- `sales` 1:N `sale_items`
- `sales` 1:N `sale_payments` (for mixed payments)
- `sales` N:1 `customers` (optional)
- `sales` N:1 `prescriptions` (optional)
- `sale_items` N:1 `products`
- `sale_items` N:1 `inventory` (via batch_number)

### Returns Flow
- `returns` N:1 `sales`
- `returns` 1:N `return_items`
- `return_items` N:1 `sale_items`
- `return_items` → inventory (restores stock)

### Procurement Flow (3-Stage)
```
purchase_orders (INTENT) → goods_receipts (REALITY) → supplier_invoices (FINANCIAL)
        │                          │                           │
        ▼                          ▼                           ▼
purchase_order_items    goods_receipt_items         supplier_invoice_items
                                   │                           │
                                   ▼                           ▼
                              inventory               supplier_payments
                                   │                           │
                                   ▼                           ▼
                           stock_movements             supplier_accounts
```

**CRITICAL:** Only `goods_receipts` posting affects inventory. Purchase orders and invoices are purely planning/financial.

---

# Part 4: Migration Strategy

## 4.1 Architecture Overview

### Current State
```
┌─────────────┐     ┌─────────────────┐
│   React     │────▶│    Dexie.js     │
│   Frontend  │     │   (IndexedDB)   │
└─────────────┘     │   PRIMARY DB    │
                    └─────────────────┘
```

### Target State
```
┌─────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   React     │────▶│    IndexedDB    │     │    Backend      │
│   Frontend  │     │   (CACHE ONLY)  │     │   (Express.js)  │
└─────────────┘     └────────┬────────┘     └────────┬────────┘
                             │                       │
                    ┌────────▼────────┐     ┌────────▼────────┐
                    │   Read Cache    │     │   SQLite (dev)  │
                    │   Offline Queue │     │   MySQL (prod)  │
                    └─────────────────┘     │   PRIMARY DB    │
                                            └─────────────────┘
```

## 4.2 Data Flow Rules

### WRITE Operations
```
1. Frontend initiates write
2. Send to Backend API
3. Backend writes to SQLite/MySQL
4. On success: Backend returns result
5. Frontend updates IndexedDB cache
6. If offline: Queue in sync_queue, retry when online
```

### READ Operations
```
1. Frontend checks IndexedDB cache
2. If cache hit and fresh: Return cached data
3. If cache miss or stale: Fetch from Backend
4. Update IndexedDB cache
5. Return data to UI
```

### OFFLINE Mode
```
1. All writes go to sync_queue
2. Reads served from IndexedDB cache
3. When online: Process sync_queue sequentially
4. Handle conflicts with "last-write-wins" or merge strategy
```

## 4.3 Backend Database Schema

The backend will use **identical table and column names**. Here's the SQLite/MySQL equivalent:

```sql
-- Example: products table
CREATE TABLE products (
    id VARCHAR(36) PRIMARY KEY,
    organization_id VARCHAR(36) NOT NULL,
    category_id VARCHAR(36),
    name VARCHAR(255) NOT NULL,
    generic_name VARCHAR(255),
    brand VARCHAR(255),
    barcode VARCHAR(100),
    description TEXT,
    dosage_form VARCHAR(100),
    strength VARCHAR(100),
    unit_of_measure VARCHAR(50),
    reorder_level INT DEFAULT 10,
    requires_prescription BOOLEAN DEFAULT FALSE,
    is_active TINYINT DEFAULT 1,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    deleted_at DATETIME,

    INDEX idx_organization (organization_id),
    INDEX idx_category (category_id),
    INDEX idx_name (name),
    INDEX idx_barcode (barcode),
    FOREIGN KEY (organization_id) REFERENCES organizations(id),
    FOREIGN KEY (category_id) REFERENCES product_categories(id)
);

-- Example: inventory table (with composite unique constraint)
CREATE TABLE inventory (
    id VARCHAR(36) PRIMARY KEY,
    branch_id VARCHAR(36) NOT NULL,
    product_id VARCHAR(36) NOT NULL,
    batch_number VARCHAR(100) NOT NULL,
    expiry_date DATE,
    quantity_in_stock DECIMAL(10,2) NOT NULL,
    cost_price DECIMAL(10,2) NOT NULL,
    selling_price DECIMAL(10,2) NOT NULL,
    supplier_id VARCHAR(36),
    date_received DATE,
    invoice_number VARCHAR(100),
    grn_id VARCHAR(36),
    is_active TINYINT DEFAULT 1,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,

    UNIQUE INDEX idx_unique_batch (branch_id, product_id, batch_number),
    INDEX idx_expiry (expiry_date),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (product_id) REFERENCES products(id),
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
    FOREIGN KEY (grn_id) REFERENCES goods_receipts(id)
);
```

---

# Part 5: API Design

## 5.1 API Structure

The API will mirror the existing Dexie service layer exactly:

```
/api/v1/
├── auth/
│   ├── POST   /login
│   ├── POST   /logout
│   ├── GET    /me
│   └── POST   /change-password
│
├── organizations/
│   ├── GET    /:id
│   └── PUT    /:id
│
├── branches/
│   ├── GET    /                    # List by organization
│   ├── GET    /:id
│   ├── POST   /
│   └── PUT    /:id
│
├── users/
│   ├── GET    /                    # List by organization
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── DELETE /:id
│   └── POST   /:id/reset-password
│
├── products/
│   ├── GET    /                    # List by organization
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── DELETE /:id
│   └── POST   /bulk-import
│
├── product-categories/
│   ├── GET    /
│   ├── POST   /
│   ├── PUT    /:id
│   └── DELETE /:id
│
├── inventory/
│   ├── GET    /                    # List by branch
│   ├── GET    /:id
│   ├── GET    /product/:productId  # All batches for product
│   └── POST   /adjust              # Stock adjustment
│
├── customers/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── DELETE /:id
│   └── GET    /:id/history
│
├── suppliers/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── DELETE /:id
│   └── GET    /:id/performance
│
├── purchase-orders/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── POST   /:id/approve
│   ├── POST   /:id/send
│   ├── POST   /:id/cancel
│   └── POST   /:id/close
│
├── goods-receipts/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /                    # Create draft
│   ├── PUT    /:id                 # Update draft
│   ├── POST   /:id/post            # Post GRN (updates inventory)
│   ├── POST   /:id/cancel
│   └── POST   /quick-receive       # Create and post in one step
│
├── supplier-invoices/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── POST   /:id/post
│   ├── POST   /:id/cancel
│   ├── POST   /:id/void
│   └── POST   /from-grn/:grnId
│
├── supplier-payments/
│   ├── GET    /
│   ├── POST   /
│   └── GET    /account/:supplierId
│
├── sales/
│   ├── GET    /                    # List by branch
│   ├── GET    /:id
│   ├── POST   /                    # Create sale
│   └── GET    /:id/receipt
│
├── returns/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /                    # Process refund
│   └── GET    /sale/:saleId
│
├── cash-sessions/
│   ├── GET    /
│   ├── GET    /current
│   ├── POST   /open
│   └── POST   /:id/close
│
├── held-carts/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /
│   ├── PUT    /:id
│   ├── DELETE /:id
│   └── POST   /:id/restore
│
├── prescriptions/
│   ├── GET    /
│   ├── GET    /:id
│   ├── POST   /
│   └── PUT    /:id
│
├── audit-logs/
│   ├── GET    /
│   └── GET    /entity/:type/:id
│
├── reports/
│   ├── GET    /sales
│   ├── GET    /inventory
│   ├── GET    /expiry
│   ├── GET    /low-stock
│   └── GET    /supplier-accounts
│
├── licenses/
│   ├── GET    /current
│   ├── POST   /activate
│   ├── POST   /deactivate
│   └── POST   /verify
│
├── backup/
│   ├── GET    /
│   ├── POST   /create
│   ├── POST   /restore
│   └── GET    /schedule
│
└── sync/
    ├── GET    /status
    ├── POST   /push                # Push offline changes
    ├── GET    /pull/:table         # Pull updates for table
    └── GET    /pull-all            # Full sync
```

## 5.2 Request/Response Format

### Standard Response Envelope
```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "timestamp": "2024-01-15T10:30:00Z",
    "requestId": "uuid",
    "cached": false
  }
}
```

### Error Response
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Product name is required",
    "field": "name"
  },
  "meta": {
    "timestamp": "2024-01-15T10:30:00Z",
    "requestId": "uuid"
  }
}
```

### Pagination
```json
{
  "success": true,
  "data": [ ... ],
  "meta": {
    "page": 1,
    "limit": 50,
    "total": 245,
    "hasMore": true
  }
}
```

## 5.3 Sync Header Protocol

Every request includes sync metadata:

```http
X-Organization-Id: uuid
X-Branch-Id: uuid
X-Client-Timestamp: 2024-01-15T10:30:00Z
X-Last-Sync: 2024-01-15T09:00:00Z
```

Every response includes:

```http
X-Server-Timestamp: 2024-01-15T10:30:01Z
X-Cache-TTL: 300
```

---

# Part 6: Caching Strategy

## 6.1 Cache Layer Design

### IndexedDB Cache Structure
```javascript
// Cache metadata table (new)
const CACHE_SCHEMA = {
  cache_meta: "table_name, last_synced, etag, version"
};

// Example cache_meta record
{
  table_name: "products",
  last_synced: "2024-01-15T10:30:00Z",
  etag: "abc123",
  version: 5,
  record_count: 150
}
```

## 6.2 Cache Invalidation Rules

| Table | TTL | Invalidation Trigger |
|-------|-----|---------------------|
| organizations | 1 hour | On update |
| branches | 1 hour | On update |
| users | 30 min | On update |
| products | 5 min | On create/update/delete |
| inventory | 1 min | On sale, GRN post, adjustment |
| sales | Immediate | Always fetch fresh |
| customers | 10 min | On update |
| suppliers | 10 min | On update |

## 6.3 Sync Queue Management

```javascript
// sync_queue table structure (existing, enhanced)
{
  id: "uuid",
  status: "pending", // pending, processing, completed, failed
  priority: 10,      // Higher = more urgent
  entity_type: "sales",
  entity_id: "uuid",
  operation: "create",
  data: { /* full entity data */ },
  error_message: null,
  retry_count: 0,
  max_retries: 3,
  created_at: "2024-01-15T10:30:00Z",
  processed_at: null,
  conflict_resolution: "client_wins" // or "server_wins", "merge"
}
```

### Queue Processing Order
1. Priority (descending)
2. Created timestamp (ascending)
3. Entity type dependency order:
   - organizations → branches → users
   - product_categories → products → inventory
   - customers → prescriptions → sales
   - suppliers → purchase_orders → goods_receipts → supplier_invoices

## 6.4 Conflict Resolution

```javascript
// Conflict detection
const detectConflict = (localRecord, serverRecord) => {
  return new Date(localRecord.updated_at) < new Date(serverRecord.updated_at);
};

// Resolution strategies
const CONFLICT_STRATEGIES = {
  CLIENT_WINS: (local, server) => local,
  SERVER_WINS: (local, server) => server,
  MERGE: (local, server) => ({
    ...server,
    // Preserve specific local fields
    local_changes: local.local_changes
  }),
  MANUAL: (local, server) => {
    throw new ConflictError({ local, server });
  }
};
```

---

# Part 7: Incremental Migration Plan

## Phase 1: Infrastructure Setup (Week 1-2)

### 1.1 Backend Project Setup
```
backend/
├── src/
│   ├── config/
│   │   ├── database.js       # SQLite/MySQL config
│   │   └── index.js
│   ├── models/               # Sequelize/Knex models
│   ├── routes/
│   ├── controllers/
│   ├── services/             # Business logic (mirror frontend services)
│   ├── middleware/
│   │   ├── auth.js
│   │   ├── organization.js   # Multi-tenant isolation
│   │   └── sync.js           # Sync headers
│   └── utils/
├── migrations/               # Database migrations
├── seeds/                    # Seed data
└── package.json
```

### 1.2 Database Setup
- Create all 36 tables with exact same schema
- Set up migrations for version control
- Configure SQLite for development
- Configure MySQL for production

### 1.3 API Gateway
- Set up Express.js with middleware
- Implement authentication (JWT)
- Set up organization/branch isolation

---

## Phase 2: Service Layer Abstraction (Week 3-4)

### 2.1 Create DataService Interface
```javascript
// src/services/DataService.js
class DataService {
  constructor(entityType) {
    this.entityType = entityType;
    this.isOnline = navigator.onLine;
  }

  async get(id) {
    // Try cache first, then API
  }

  async getAll(filters) {
    // Check cache freshness, fetch if stale
  }

  async create(data) {
    // Write to API, update cache on success
    // Queue if offline
  }

  async update(id, data) {
    // Write to API, update cache on success
    // Queue if offline
  }

  async delete(id) {
    // Write to API, update cache on success
    // Queue if offline
  }
}
```

### 2.2 Wrap Existing Services
```javascript
// src/services/products.js (modified)
import { DataService } from './DataService';
import db from './database/db';

class ProductService extends DataService {
  constructor() {
    super('products');
  }

  async createProduct(organizationId, productData, userId, branchId) {
    // Same business logic
    // Different storage layer
    return this.create({
      organization_id: organizationId,
      ...productData,
      created_by: userId
    });
  }
}

export const productService = new ProductService();
```

---

## Phase 3: Module-by-Module Migration (Week 5-10)

### Migration Order (by dependency and risk)

#### Batch 1: Low-Risk, Self-Contained (Week 5)
1. **product_categories** - Simple CRUD, no dependencies
2. **suppliers** - Simple CRUD, few dependencies
3. **customers** - Simple CRUD, optional in sales

#### Batch 2: Core Product Management (Week 6)
4. **products** - Core entity, depends on categories
5. **product_barcodes** - Depends on products

#### Batch 3: User & Access (Week 7)
6. **users** - Core but isolated
7. **user_permissions** - Depends on users
8. **sessions** - Depends on users

#### Batch 4: Procurement (Week 8)
9. **purchase_orders** + **purchase_order_items**
10. **goods_receipts** + **goods_receipt_items** (CRITICAL - affects inventory)
11. **supplier_invoices** + **supplier_invoice_items**
12. **supplier_payments** + **supplier_accounts**

#### Batch 5: Inventory (Week 9)
13. **inventory** (CRITICAL)
14. **stock_movements**

#### Batch 6: Sales (Week 10)
15. **sales** + **sale_items** + **sale_payments** (CRITICAL - high volume)
16. **returns** + **return_items**
17. **prescriptions** + **prescription_items**

#### Batch 7: Operations & System (Week 11)
18. **cash_sessions**
19. **held_carts**
20. **notifications**
21. **audit_logs**
22. **system_settings**
23. **licenses**
24. **backup_history** + **backup_schedules**
25. **sync_queue**

### Migration Pattern Per Module

```javascript
// Step 1: Add API client
// src/api/products.js
import { apiClient } from './client';

export const productsApi = {
  getAll: (params) => apiClient.get('/products', { params }),
  get: (id) => apiClient.get(`/products/${id}`),
  create: (data) => apiClient.post('/products', data),
  update: (id, data) => apiClient.put(`/products/${id}`, data),
  delete: (id) => apiClient.delete(`/products/${id}`),
};

// Step 2: Create hybrid service
// src/services/products.hybrid.js
import { productsApi } from '../api/products';
import db from './database/db';
import { cacheManager } from './cache';
import { syncQueue } from './syncQueue';

export const createProduct = async (orgId, data, userId, branchId) => {
  // Check limit (still local)
  const limitCheck = await checkLimit(orgId, 'products');
  if (!limitCheck.withinLimit) throw new Error('Product limit reached');

  if (navigator.onLine) {
    try {
      // Write to backend
      const result = await productsApi.create({
        organization_id: orgId,
        ...data,
        created_by: userId
      });

      // Update cache
      await db.products.put(result.data);
      await cacheManager.markFresh('products');

      return result.data;
    } catch (error) {
      if (error.isNetworkError) {
        // Fall through to offline handling
      } else {
        throw error;
      }
    }
  }

  // Offline: Write to cache and queue
  const product = {
    id: generateId(),
    organization_id: orgId,
    ...data,
    _pendingSync: true,
    created_at: now(),
    updated_at: now()
  };

  await db.products.add(product);
  await syncQueue.add({
    entity_type: 'products',
    entity_id: product.id,
    operation: 'create',
    data: product
  });

  return product;
};

// Step 3: Update component imports (no changes to components!)
// Components still call same functions, just routed differently
```

---

## Phase 4: Testing & Validation (Week 11-12)

### 4.1 Test Scenarios
1. **Online CRUD** - All operations work via API
2. **Offline CRUD** - Operations queue correctly
3. **Reconnection** - Queue processes in order
4. **Conflict Resolution** - Concurrent edits handled
5. **Cache Invalidation** - Stale data refreshed
6. **Data Integrity** - Transactions maintain consistency

### 4.2 Rollback Plan
- Keep Dexie as cache means data is always available
- Feature flag to switch between IndexedDB-primary and Backend-primary
- Per-module rollback capability

---

## Phase 5: Cutover (Week 13)

### 5.1 Data Migration Script
```javascript
// migrate-data.js
async function migrateToBackend(organizationId) {
  const tables = [
    'organizations', 'branches', 'users', 'product_categories',
    'products', 'suppliers', 'customers', 'inventory', 'sales', ...
  ];

  for (const table of tables) {
    const records = await db[table]
      .where('organization_id')
      .equals(organizationId)
      .toArray();

    // Batch upload to backend
    await apiClient.post(`/sync/import/${table}`, { records });
  }
}
```

### 5.2 Verification Checklist
- [ ] All tables migrated
- [ ] Record counts match
- [ ] Relationships intact
- [ ] Audit logs preserved
- [ ] User passwords working
- [ ] License activation working

---

# Summary

## What Changes
1. **Data storage**: Backend (SQLite/MySQL) becomes primary
2. **IndexedDB role**: Becomes read cache + offline queue only
3. **Service layer**: Wrapped with API calls + caching logic
4. **Sync mechanism**: New sync_queue processing for offline support

## What Stays The Same
1. **Table names**: All 36 tables keep exact same names
2. **Column names**: All columns keep exact same names
3. **Business logic**: All validation, calculations, workflows unchanged
4. **UI components**: No changes to React components
5. **User experience**: Transparent to end users

## Key Files to Create
1. `backend/` - New Node.js backend project
2. `src/api/` - API client modules
3. `src/services/*.hybrid.js` - Hybrid service wrappers
4. `src/services/cache.js` - Cache management
5. `src/services/syncQueue.js` - Offline queue management
6. `src/services/DataService.js` - Base service class

## Risk Mitigation
1. **Feature flags** for gradual rollout
2. **Per-module migration** allows partial rollback
3. **IndexedDB cache** ensures offline capability
4. **Audit logging** tracks all changes during migration
