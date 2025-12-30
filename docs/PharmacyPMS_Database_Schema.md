# PharmacyPMS Database Schema Documentation

**Database Name:** PharmacyPMS
**Database Type:** IndexedDB (via Dexie.js)
**Current Version:** 3
**Generated:** December 2024

---

## Table of Contents

1. Core Organization Tables
2. User Management Tables
3. Product & Inventory Tables
4. Customer & Prescription Tables
5. Sales Tables
6. Supplier Management Tables
7. Purchase Order Tables
8. Goods Receiving Tables
9. Supplier Invoicing Tables
10. Returns & Refunds Tables
11. Cash Management Tables
12. System Tables

---

## 1. Core Organization Tables

### 1.1 organizations

The root entity for multi-tenancy. All data is scoped to an organization.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| name | string | ✓ | Organization name |
| email | string | | Contact email |
| phone | string | | Contact phone |
| address | string | | Physical address |
| subscription_tier | string | ✓ | Tier: basic, standard, professional, enterprise |
| license_key | string | | License key |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- One-to-Many → branches
- One-to-Many → users
- One-to-Many → products
- One-to-Many → customers
- One-to-Many → suppliers

---

### 1.2 branches

Physical locations/branches of an organization.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| name | string | ✓ | Branch name |
| address | string | | Physical address |
| phone | string | | Contact phone |
| email | string | | Contact email |
| is_active | number | | 1 = active, 0 = inactive |
| is_main | number | | 1 = main branch, 0 = sub-branch |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → organizations
- One-to-Many → users
- One-to-Many → inventory
- One-to-Many → sales

---

## 2. User Management Tables

### 2.1 users

System users with role-based access.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | FK | Reference to branches.id |
| username | string | ✓ | Unique username |
| email | string | ✓ | Email address |
| password | string | | Hashed password |
| full_name | string | | User's full name |
| phone | string | | Phone number |
| role | string | ✓ | Role: admin, pharmacist, cashier |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |
| last_login | string (ISO) | | Last login timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → branches
- One-to-Many → sessions
- One-to-Many → audit_logs

---

### 2.2 sessions

Active user sessions for authentication.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| user_id | string | ✓ FK | Reference to users.id |
| token | string | ✓ | Session token |
| expires_at | string (ISO) | ✓ | Expiration timestamp |

**Relationships:**
- Many-to-One → users

---

### 2.3 user_permissions

Granular permissions for role-based access control.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| user_id | string | ✓ FK | Reference to users.id |
| permissions | object/JSON | | Permission flags |

**Relationships:**
- Many-to-One → users

---

## 3. Product & Inventory Tables

### 3.1 product_categories

Categories for organizing products.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| name | string | ✓ | Category name |
| description | string | | Category description |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → organizations
- One-to-Many → products

---

### 3.2 products

Product/medication catalog.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| category_id | string | ✓ FK | Reference to product_categories.id |
| name | string | ✓ | Product name |
| generic_name | string | ✓ | Generic/scientific name |
| barcode | string | ✓ | Primary barcode |
| description | string | | Product description |
| unit | string | | Unit of measure (tablet, bottle, etc.) |
| requires_prescription | number | | 1 = yes, 0 = no |
| reorder_level | number | | Minimum stock threshold |
| is_active | number | | 1 = active, 0 = inactive |
| deleted_at | string (ISO) | | Soft delete timestamp |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → product_categories
- One-to-Many → inventory
- One-to-Many → product_barcodes

---

### 3.3 product_barcodes

Multiple barcodes per product.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| product_id | string | ✓ FK | Reference to products.id |
| barcode | string | ✓ | Barcode value |

**Relationships:**
- Many-to-One → products

---

### 3.4 inventory

Stock levels with batch tracking and expiry dates.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| branch_id | string | ✓ FK | Reference to branches.id |
| product_id | string | ✓ FK | Reference to products.id |
| batch_number | string | ✓ | Batch/lot number |
| expiry_date | string (date) | ✓ | Expiry date (YYYY-MM-DD) |
| quantity_in_stock | number | | Current quantity |
| cost_price | number | | Purchase cost per unit |
| selling_price | number | | Selling price per unit |
| supplier_id | string | FK | Reference to suppliers.id |
| date_received | string (date) | | Date stock was received |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Composite Index:** [branch_id+product_id+batch_number] - Unique batch per branch

**Relationships:**
- Many-to-One → branches
- Many-to-One → products
- Many-to-One → suppliers

---

### 3.5 stock_movements

Audit trail for all stock changes.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| branch_id | string | ✓ FK | Reference to branches.id |
| product_id | string | ✓ FK | Reference to products.id |
| batch_number | string | | Batch number |
| movement_type | string | | Type: sale, purchase, adjustment, return |
| quantity | number | | Quantity moved (+ or -) |
| reference_type | string | | Reference entity type |
| reference_id | string | | Reference entity ID |
| notes | string | | Movement notes |
| created_by | string | FK | Reference to users.id |
| created_at | string (ISO) | ✓ | Movement timestamp |

**Relationships:**
- Many-to-One → branches
- Many-to-One → products

---

## 4. Customer & Prescription Tables

### 4.1 customers

Customer/patient records.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| full_name | string | ✓ | Customer name |
| phone | string | ✓ | Phone number |
| email | string | | Email address |
| address | string | | Physical address |
| loyalty_points | number | | Accumulated loyalty points |
| total_purchases | number | | Total purchase amount |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- One-to-Many → prescriptions
- One-to-Many → sales

---

### 4.2 prescriptions

Prescription records for controlled medications.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | ✓ FK | Reference to branches.id |
| prescription_number | string | ✓ | Unique prescription number |
| customer_id | string | ✓ FK | Reference to customers.id |
| doctor_name | string | | Prescribing doctor |
| doctor_license | string | | Doctor's license number |
| diagnosis | string | | Diagnosis notes |
| prescription_date | string (date) | | Date prescribed |
| expiry_date | string (date) | | Prescription expiry |
| status | string | | Status: pending, dispensed, expired |
| created_by | string | FK | Reference to users.id |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → branches
- Many-to-One → customers
- One-to-Many → prescription_items

---

### 4.3 prescription_items

Individual medications in a prescription.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| prescription_id | string | ✓ FK | Reference to prescriptions.id |
| product_id | string | ✓ FK | Reference to products.id |
| quantity | number | | Prescribed quantity |
| dosage | string | | Dosage instructions |
| frequency | string | | Frequency (e.g., "3 times daily") |
| duration | string | | Duration (e.g., "7 days") |
| dispensed_quantity | number | | Quantity dispensed |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → prescriptions
- Many-to-One → products

---

## 5. Sales Tables

### 5.1 sales

Sales transactions (POS).

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| branch_id | string | ✓ FK | Reference to branches.id |
| sale_number | string | ✓ | Unique sale/receipt number |
| sale_date | string (date) | ✓ | Date of sale |
| customer_id | string | FK | Reference to customers.id (nullable) |
| prescription_id | string | FK | Reference to prescriptions.id (nullable) |
| subtotal | number | | Subtotal before discounts |
| discount_amount | number | | Discount applied |
| tax_amount | number | | Tax amount |
| total_amount | number | | Final total |
| status | string | ✓ | Status: completed, voided, refunded |
| created_by | string | ✓ FK | Reference to users.id |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → branches
- Many-to-One → customers
- Many-to-One → prescriptions
- Many-to-One → users
- One-to-Many → sale_items
- One-to-Many → sale_payments

---

### 5.2 sale_items

Line items in a sale.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| sale_id | string | ✓ FK | Reference to sales.id |
| product_id | string | ✓ FK | Reference to products.id |
| batch_number | string | ✓ | Batch sold from |
| quantity | number | | Quantity sold |
| unit_price | number | | Price per unit |
| discount | number | | Item discount |
| line_total | number | | Line total |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → sales
- Many-to-One → products

---

### 5.3 sale_payments

Payment records for sales.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| sale_id | string | ✓ FK | Reference to sales.id |
| payment_method | string | ✓ | Method: cash, card, mobile_money |
| amount | number | | Payment amount |
| reference | string | | Payment reference |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → sales

---

### 5.4 held_carts

Temporarily held/suspended carts in POS.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| branch_id | string | ✓ FK | Reference to branches.id |
| label | string | ✓ | Cart label/identifier |
| items | array/JSON | | Cart items |
| customer_id | string | FK | Reference to customers.id |
| created_by | string | FK | Reference to users.id |
| created_at | string (ISO) | ✓ | Creation timestamp |

**Relationships:**
- Many-to-One → branches

---

## 6. Supplier Management Tables

### 6.1 suppliers

Supplier/vendor records.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| name | string | ✓ | Supplier name |
| contact_person | string | | Contact person name |
| email | string | | Email address |
| phone | string | | Phone number |
| address | string | | Physical address |
| payment_terms | string | | Payment terms (Net 30, etc.) |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- One-to-Many → purchase_orders
- One-to-Many → goods_receipts
- One-to-Many → supplier_invoices
- One-to-One → supplier_accounts

---

## 7. Purchase Order Tables

### 7.1 purchase_orders

Purchase orders (Intent stage - NO stock impact).

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | ✓ FK | Reference to branches.id |
| po_number | string | ✓ | Unique PO number |
| supplier_id | string | ✓ FK | Reference to suppliers.id |
| status | string | ✓ | Status: draft, approved, sent, partial, received, closed, cancelled |
| expected_date | string (date) | ✓ | Expected delivery date |
| total_estimated_cost | number | | Total estimated cost |
| notes | string | | Order notes |
| created_by | string | FK | Reference to users.id |
| approved_by | string | FK | Reference to users.id |
| approved_at | string (ISO) | | Approval timestamp |
| created_at | string (ISO) | ✓ | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → branches
- Many-to-One → suppliers
- One-to-Many → purchase_order_items
- One-to-Many → goods_receipts

---

### 7.2 purchase_order_items

Line items in a purchase order.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| po_id | string | ✓ FK | Reference to purchase_orders.id |
| product_id | string | ✓ FK | Reference to products.id |
| expected_quantity | number | | Quantity ordered |
| received_quantity | number | | Quantity received so far |
| unit_cost | number | | Cost per unit |
| status | string | ✓ | Status: pending, partial, received |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → purchase_orders
- Many-to-One → products

---

## 8. Goods Receiving Tables

### 8.1 goods_receipts

Goods Receipt Notes - GRN (Reality stage - ONLY place stock changes).

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | ✓ FK | Reference to branches.id |
| grn_number | string | ✓ | Unique GRN number |
| po_id | string | ✓ FK | Reference to purchase_orders.id (nullable) |
| supplier_id | string | ✓ FK | Reference to suppliers.id |
| status | string | ✓ | Status: draft, posted, cancelled |
| received_date | string (date) | ✓ | Date goods received |
| invoice_number | string | | Supplier's invoice number |
| notes | string | | Receipt notes |
| total_received_cost | number | | Total cost of received goods |
| received_by | string | FK | Reference to users.id |
| posted_at | string (ISO) | | Posting timestamp |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → branches
- Many-to-One → purchase_orders
- Many-to-One → suppliers
- One-to-Many → goods_receipt_items
- One-to-Many → supplier_invoices

---

### 8.2 goods_receipt_items

Line items in a goods receipt.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| grn_id | string | ✓ FK | Reference to goods_receipts.id |
| product_id | string | ✓ FK | Reference to products.id |
| po_item_id | string | FK | Reference to purchase_order_items.id |
| batch_number | string | ✓ | Batch number assigned |
| expiry_date | string (date) | | Expiry date |
| received_quantity | number | | Quantity received |
| unit_cost | number | | Cost per unit |
| selling_price | number | | Selling price set |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → goods_receipts
- Many-to-One → products
- Many-to-One → purchase_order_items

---

## 9. Supplier Invoicing Tables

### 9.1 supplier_invoices

Supplier invoices (Financial claims - NO stock impact).

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | ✓ FK | Reference to branches.id |
| invoice_number | string | ✓ | Internal invoice number |
| supplier_invoice_number | string | | Supplier's invoice number |
| supplier_id | string | ✓ FK | Reference to suppliers.id |
| grn_id | string | ✓ FK | Reference to goods_receipts.id (nullable) |
| status | string | ✓ | Status: draft, posted, partial, paid, cancelled, voided |
| invoice_date | string (date) | ✓ | Invoice date |
| due_date | string (date) | ✓ | Payment due date |
| subtotal | number | | Subtotal |
| tax_amount | number | | Tax amount |
| discount_amount | number | | Discount amount |
| total_amount | number | | Total amount |
| amount_paid | number | | Amount paid so far |
| balance_due | number | | Remaining balance |
| notes | string | | Invoice notes |
| created_by | string | FK | Reference to users.id |
| posted_by | string | FK | Reference to users.id |
| posted_at | string (ISO) | | Posting timestamp |
| cancellation_reason | string | | Reason for cancellation |
| cancelled_at | string (ISO) | | Cancellation timestamp |
| cancelled_by | string | FK | Reference to users.id |
| void_reason | string | | Reason for voiding |
| voided_at | string (ISO) | | Void timestamp |
| voided_by | string | FK | Reference to users.id |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → branches
- Many-to-One → suppliers
- Many-to-One → goods_receipts
- One-to-Many → supplier_invoice_items
- One-to-Many → supplier_payments

---

### 9.2 supplier_invoice_items

Line items in a supplier invoice.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| invoice_id | string | ✓ FK | Reference to supplier_invoices.id |
| product_id | string | ✓ FK | Reference to products.id |
| grn_item_id | string | FK | Reference to goods_receipt_items.id |
| description | string | | Item description |
| quantity | number | | Quantity |
| unit_cost | number | | Cost per unit |
| line_total | number | | Line total |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → supplier_invoices
- Many-to-One → products

---

### 9.3 supplier_accounts

Accounts payable ledger per supplier.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| supplier_id | string | ✓ FK | Reference to suppliers.id |
| total_invoiced | number | | Total amount invoiced |
| total_paid | number | | Total amount paid |
| balance_due | number | | Current balance due |
| last_invoice_date | string (date) | | Last invoice date |
| last_payment_date | string (date) | | Last payment date |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Relationships:**
- Many-to-One → organizations
- One-to-One → suppliers

---

### 9.4 supplier_payments

Payments made to suppliers.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | ✓ FK | Reference to branches.id |
| supplier_id | string | ✓ FK | Reference to suppliers.id |
| invoice_id | string | ✓ FK | Reference to supplier_invoices.id |
| payment_reference | string | | Internal payment reference |
| amount | number | | Payment amount |
| payment_method | string | ✓ | Method: cash, bank_transfer, cheque, mobile_money |
| payment_date | string (date) | ✓ | Payment date |
| reference_number | string | | External reference (cheque #, etc.) |
| notes | string | | Payment notes |
| created_by | string | FK | Reference to users.id |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → branches
- Many-to-One → suppliers
- Many-to-One → supplier_invoices

---

## 10. Returns & Refunds Tables

### 10.1 returns

Customer returns/refunds.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| branch_id | string | ✓ FK | Reference to branches.id |
| sale_id | string | ✓ FK | Reference to sales.id |
| return_number | string | ✓ | Unique return number |
| return_date | string (date) | ✓ | Date of return |
| reason | string | | Return reason |
| refund_amount | number | | Amount refunded |
| refund_method | string | | Refund method |
| processed_by | string | ✓ FK | Reference to users.id |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → branches
- Many-to-One → sales
- One-to-Many → return_items

---

### 10.2 return_items

Individual items being returned.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| return_id | string | ✓ FK | Reference to returns.id |
| sale_id | string | ✓ FK | Reference to sales.id |
| sale_item_id | string | ✓ FK | Reference to sale_items.id |
| product_id | string | ✓ FK | Reference to products.id |
| quantity | number | | Quantity returned |
| refund_amount | number | | Item refund amount |
| restock | number | | 1 = restock, 0 = do not restock |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → returns
- Many-to-One → sales
- Many-to-One → sale_items
- Many-to-One → products

---

## 11. Cash Management Tables

### 11.1 cash_sessions

Cash drawer sessions for reconciliation.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| branch_id | string | ✓ FK | Reference to branches.id |
| user_id | string | ✓ FK | Reference to users.id |
| status | string | ✓ | Status: open, closed |
| opening_balance | number | | Starting cash amount |
| expected_closing | number | | Expected closing amount |
| actual_closing | number | | Actual counted amount |
| variance | number | | Difference |
| notes | string | | Session notes |
| opened_at | string (ISO) | ✓ | Session open time |
| closed_at | string (ISO) | ✓ | Session close time |

**Relationships:**
- Many-to-One → branches
- Many-to-One → users

---

## 12. System Tables

### 12.1 audit_logs

Comprehensive audit trail for all actions.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| branch_id | string | FK | Reference to branches.id |
| user_id | string | ✓ FK | Reference to users.id |
| entity_type | string | ✓ | Entity type (user, product, sale, etc.) |
| entity_id | string | | Entity ID |
| action | string | | Action (create, update, delete, etc.) |
| description | string | | Human-readable description |
| old_values | object/JSON | | Previous values |
| new_values | object/JSON | | New values |
| ip_address | string | | Client IP |
| user_agent | string | | Browser user agent |
| created_at | string (ISO) | ✓ | Event timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → users

---

### 12.2 system_settings

Organization-specific settings and configurations.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| setting_key | string | ✓ | Setting key (unique per org) |
| setting_value | string | | Setting value |
| setting_type | string | | Type: string, number, boolean, json |
| created_at | string (ISO) | | Creation timestamp |
| updated_at | string (ISO) | | Last update timestamp |

**Composite Index:** [organization_id+setting_key] - Unique setting per organization

**Relationships:**
- Many-to-One → organizations

---

### 12.3 licenses

License keys and subscription management.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| license_key | string | ✓ | License key |
| tier | string | ✓ | Tier: basic, standard, professional, enterprise |
| issued_at | string (ISO) | | Issue date |
| expires_at | string (ISO) | | Expiry date |
| is_active | number | | 1 = active, 0 = inactive |
| created_at | string (ISO) | | Creation timestamp |

**Relationships:**
- Many-to-One → organizations

---

### 12.4 sync_queue

Offline sync queue for pending operations.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| operation | string | | Operation type |
| table_name | string | | Target table |
| data | object/JSON | | Operation data |
| status | string | ✓ | Status: pending, processing, completed, failed |
| priority | number | ✓ | Priority level |
| error_message | string | | Error if failed |
| retry_count | number | | Number of retries |
| created_at | string (ISO) | ✓ | Creation timestamp |

---

### 12.5 notifications

User notifications.

| Column | Type | Indexed | Description |
|--------|------|---------|-------------|
| id | string (UUID) | ✓ PK | Unique identifier |
| organization_id | string | ✓ FK | Reference to organizations.id |
| user_id | string | ✓ FK | Reference to users.id (nullable for org-wide) |
| type | string | ✓ | Type: expiry_alert, low_stock, system, etc. |
| title | string | | Notification title |
| message | string | | Notification message |
| data | object/JSON | | Additional data |
| read | number | ✓ | 1 = read, 0 = unread |
| read_at | string (ISO) | ✓ | Read timestamp |
| created_at | string (ISO) | ✓ | Creation timestamp |

**Relationships:**
- Many-to-One → organizations
- Many-to-One → users

---

## Entity Relationship Diagram (Text)

```
organizations
    │
    ├── 1:N → branches
    │           │
    │           ├── 1:N → inventory
    │           ├── 1:N → sales → sale_items, sale_payments
    │           ├── 1:N → goods_receipts → goods_receipt_items
    │           ├── 1:N → purchase_orders → purchase_order_items
    │           ├── 1:N → supplier_invoices → supplier_invoice_items
    │           ├── 1:N → returns → return_items
    │           └── 1:N → cash_sessions
    │
    ├── 1:N → users → sessions, user_permissions
    │
    ├── 1:N → product_categories
    │           └── 1:N → products → product_barcodes, inventory
    │
    ├── 1:N → customers → prescriptions → prescription_items
    │
    ├── 1:N → suppliers
    │           ├── 1:N → purchase_orders
    │           ├── 1:N → goods_receipts
    │           ├── 1:N → supplier_invoices
    │           ├── 1:1 → supplier_accounts
    │           └── 1:N → supplier_payments
    │
    ├── 1:N → system_settings
    ├── 1:N → licenses
    ├── 1:N → audit_logs
    └── 1:N → notifications
```

---

## Key Business Rules

1. **Stock Updates:** Only goods_receipts (when posted) can add stock to inventory. Purchase orders and invoices do NOT affect stock.

2. **Batch Tracking:** Each inventory record is unique by [branch_id + product_id + batch_number].

3. **Multi-tenancy:** All data is scoped by organization_id.

4. **Audit Trail:** All significant operations log to audit_logs.

5. **Feature Flags:** Controlled via system_settings with key "feature_config".

---

*Document generated for PharmacyPMS - Pharmacy Management System*
