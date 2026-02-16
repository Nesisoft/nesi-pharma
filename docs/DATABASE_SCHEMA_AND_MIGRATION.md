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

| Column            | Type          | Nullable | Description                                                     |
| ----------------- | ------------- | -------- | --------------------------------------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                                                     |
| name              | STRING        | NO       | Organization name                                               |
| email             | STRING        | YES      | Contact email                                                   |
| phone             | STRING        | YES      | Contact phone                                                   |
| address           | STRING        | YES      | Physical address                                                |
| subscription_tier | STRING        | NO       | License tier: 'basic', 'standard', 'professional', 'enterprise' |
| license_key       | STRING        | YES      | Active license key                                              |
| is_active         | INTEGER       | NO       | 1=active, 0=inactive                                            |
| created_at        | STRING (ISO)  | NO       | Creation timestamp                                              |
| updated_at        | STRING (ISO)  | NO       | Last update timestamp                                           |

**Indexes:** `id, name, subscription_tier`

---

### 2.1.2 `branches`

**Purpose:** Manage multiple pharmacy branches/locations

| Column          | Type          | Nullable | Description                    |
| --------------- | ------------- | -------- | ------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                    |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id |
| name            | STRING        | NO       | Branch name                    |
| address         | STRING        | YES      | Branch address                 |
| phone           | STRING        | YES      | Branch phone                   |
| email           | STRING        | YES      | Branch email                   |
| is_active       | INTEGER       | NO       | 1=active, 0=inactive           |
| is_main         | INTEGER       | NO       | 1=main branch, 0=secondary     |
| created_at      | STRING (ISO)  | NO       | Creation timestamp             |

**Indexes:** `id, organization_id, name`

---

### 2.1.3 `users`

**Purpose:** Store user accounts with role-based access

| Column                  | Type          | Nullable | Description                                    |
| ----------------------- | ------------- | -------- | ---------------------------------------------- |
| id                      | STRING (UUID) | NO       | Primary key                                    |
| organization_id         | STRING (UUID) | NO       | Foreign key → organizations.id                 |
| branch_id               | STRING (UUID) | YES      | Foreign key → branches.id                      |
| username                | STRING        | NO       | Unique login username (lowercase)              |
| email                   | STRING        | YES      | User email (lowercase)                         |
| password_hash           | STRING        | NO       | Bcrypt hashed password                         |
| full_name               | STRING        | YES      | Display name                                   |
| phone                   | STRING        | YES      | User phone                                     |
| role                    | STRING        | NO       | 'admin', 'pharmacist', 'technician', 'cashier' |
| is_active               | INTEGER       | NO       | 1=active, 0=inactive                           |
| password_reset_required | BOOLEAN       | YES      | Force password change on next login            |
| password_reset_at       | STRING (ISO)  | YES      | When password was reset                        |
| last_login_at           | STRING (ISO)  | YES      | Last successful login                          |
| created_at              | STRING (ISO)  | NO       | Creation timestamp                             |
| updated_at              | STRING (ISO)  | NO       | Last update timestamp                          |

**Indexes:** `id, organization_id, username, email, role`

---

### 2.1.4 `sessions`

**Purpose:** Track user login sessions

| Column     | Type          | Nullable | Description                  |
| ---------- | ------------- | -------- | ---------------------------- |
| id         | STRING (UUID) | NO       | Primary key                  |
| user_id    | STRING (UUID) | NO       | Foreign key → users.id       |
| token      | STRING        | NO       | Session token (UUID)         |
| expires_at | STRING (ISO)  | NO       | Session expiration timestamp |
| created_at | STRING (ISO)  | NO       | Session creation timestamp   |

**Indexes:** `id, user_id, token, expires_at`

---

### 2.1.5 `user_permissions`

**Purpose:** Granular role-based access control

| Column     | Type          | Nullable | Description                   |
| ---------- | ------------- | -------- | ----------------------------- |
| id         | STRING (UUID) | NO       | Primary key                   |
| user_id    | STRING (UUID) | NO       | Foreign key → users.id        |
| permission | STRING        | NO       | Permission key                |
| granted    | BOOLEAN       | NO       | Whether permission is granted |

**Indexes:** `id, user_id`

---

## 2.2 Product & Inventory Tables

### 2.2.1 `product_categories`

**Purpose:** Product classification/categorization

| Column          | Type          | Nullable | Description                    |
| --------------- | ------------- | -------- | ------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                    |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id |
| name            | STRING        | NO       | Category name                  |
| description     | STRING        | YES      | Category description           |
| is_active       | INTEGER       | NO       | 1=active, 0=inactive           |
| created_at      | STRING (ISO)  | NO       | Creation timestamp             |
| updated_at      | STRING (ISO)  | NO       | Last update timestamp          |

**Indexes:** `id, organization_id, name`

---

### 2.2.2 `products`

**Purpose:** Master product catalog

| Column                | Type          | Nullable | Description                         |
| --------------------- | ------------- | -------- | ----------------------------------- |
| id                    | STRING (UUID) | NO       | Primary key                         |
| organization_id       | STRING (UUID) | NO       | Foreign key → organizations.id      |
| category_id           | STRING (UUID) | YES      | Foreign key → product_categories.id |
| name                  | STRING        | NO       | Product name                        |
| generic_name          | STRING        | YES      | Generic/scientific name             |
| brand                 | STRING        | YES      | Manufacturer/brand                  |
| barcode               | STRING        | YES      | Primary barcode                     |
| description           | STRING        | YES      | Product description                 |
| dosage_form           | STRING        | YES      | Tablet, Capsule, Syrup, etc.        |
| strength              | STRING        | YES      | Dosage strength (e.g., "500mg")     |
| unit_of_measure       | STRING        | YES      | Pieces, Boxes, Bottles, etc.        |
| reorder_level         | INTEGER       | YES      | Low stock threshold                 |
| requires_prescription | BOOLEAN       | YES      | Prescription required flag          |
| is_active             | INTEGER       | NO       | 1=active, 0=inactive                |
| created_at            | STRING (ISO)  | NO       | Creation timestamp                  |
| updated_at            | STRING (ISO)  | NO       | Last update timestamp               |
| deleted_at            | STRING (ISO)  | YES      | Soft delete timestamp               |

**Indexes:** `id, organization_id, category_id, name, generic_name, barcode`

---

### 2.2.3 `product_barcodes`

**Purpose:** Track multiple barcodes per product

| Column     | Type          | Nullable | Description               |
| ---------- | ------------- | -------- | ------------------------- |
| id         | STRING (UUID) | NO       | Primary key               |
| product_id | STRING (UUID) | NO       | Foreign key → products.id |
| barcode    | STRING        | NO       | Barcode value             |
| is_primary | INTEGER       | YES      | 1=primary barcode         |
| created_at | STRING (ISO)  | NO       | Creation timestamp        |

**Indexes:** `id, product_id, barcode`

---

### 2.2.4 `inventory`

**Purpose:** Stock tracking by batch and expiry (CRITICAL TABLE)

| Column            | Type          | Nullable | Description                     |
| ----------------- | ------------- | -------- | ------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                     |
| branch_id         | STRING (UUID) | NO       | Foreign key → branches.id       |
| product_id        | STRING (UUID) | NO       | Foreign key → products.id       |
| batch_number      | STRING        | NO       | Batch/lot number                |
| expiry_date       | STRING (DATE) | YES      | Expiration date (YYYY-MM-DD)    |
| quantity_in_stock | NUMBER        | NO       | Current stock quantity          |
| cost_price        | NUMBER        | NO       | Purchase/cost price             |
| selling_price     | NUMBER        | NO       | Retail selling price            |
| supplier_id       | STRING (UUID) | YES      | Foreign key → suppliers.id      |
| date_received     | STRING (DATE) | YES      | Date stock was received         |
| invoice_number    | STRING        | YES      | Supplier invoice reference      |
| grn_id            | STRING (UUID) | YES      | Foreign key → goods_receipts.id |
| is_active         | INTEGER       | NO       | 1=active, 0=inactive            |
| created_at        | STRING (ISO)  | NO       | Creation timestamp              |
| updated_at        | STRING (ISO)  | NO       | Last update timestamp           |

**Indexes:** `id, branch_id, product_id, batch_number, expiry_date, [branch_id+product_id+batch_number]`

**Composite Index:** `[branch_id+product_id+batch_number]` ensures unique batch tracking per product per branch

---

### 2.2.5 `stock_movements`

**Purpose:** Audit trail for all inventory transactions

| Column            | Type          | Nullable | Description                                     |
| ----------------- | ------------- | -------- | ----------------------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                                     |
| branch_id         | STRING (UUID) | NO       | Foreign key → branches.id                       |
| product_id        | STRING (UUID) | NO       | Foreign key → products.id                       |
| batch_number      | STRING        | YES      | Batch number affected                           |
| movement_type     | STRING        | NO       | 'in', 'out', 'adjustment', 'return'             |
| quantity          | NUMBER        | NO       | Quantity moved (positive)                       |
| previous_quantity | NUMBER        | YES      | Stock before movement                           |
| new_quantity      | NUMBER        | YES      | Stock after movement                            |
| reference_type    | STRING        | YES      | 'sale', 'goods_receipt', 'adjustment', 'return' |
| reference_id      | STRING (UUID) | YES      | ID of related transaction                       |
| reference_number  | STRING        | YES      | Human-readable reference                        |
| reason            | STRING        | YES      | Movement reason/notes                           |
| created_by        | STRING (UUID) | YES      | Foreign key → users.id                          |
| created_at        | STRING (ISO)  | NO       | Movement timestamp                              |

**Indexes:** `id, branch_id, product_id, created_at`

---

## 2.3 Customer & Prescription Tables

### 2.3.1 `customers`

**Purpose:** Customer profiles for retail sales

| Column          | Type          | Nullable | Description                    |
| --------------- | ------------- | -------- | ------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                    |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id |
| full_name       | STRING        | NO       | Customer name                  |
| phone           | STRING        | YES      | Phone number                   |
| email           | STRING        | YES      | Email address                  |
| address         | STRING        | YES      | Physical address               |
| date_of_birth   | STRING (DATE) | YES      | Birth date                     |
| gender          | STRING        | YES      | 'male', 'female', 'other'      |
| notes           | STRING        | YES      | Customer notes                 |
| loyalty_points  | NUMBER        | NO       | Loyalty points balance         |
| total_purchases | NUMBER        | NO       | Total purchase amount          |
| is_active       | INTEGER       | NO       | 1=active, 0=inactive           |
| created_at      | STRING (ISO)  | NO       | Creation timestamp             |
| updated_at      | STRING (ISO)  | NO       | Last update timestamp          |

**Indexes:** `id, organization_id, phone, full_name`

---

### 2.3.2 `prescriptions`

**Purpose:** Medical prescriptions

| Column              | Type          | Nullable | Description                    |
| ------------------- | ------------- | -------- | ------------------------------ |
| id                  | STRING (UUID) | NO       | Primary key                    |
| organization_id     | STRING (UUID) | NO       | Foreign key → organizations.id |
| branch_id           | STRING (UUID) | NO       | Foreign key → branches.id      |
| prescription_number | STRING        | NO       | Unique prescription reference  |
| customer_id         | STRING (UUID) | YES      | Foreign key → customers.id     |
| prescriber_name     | STRING        | YES      | Doctor/prescriber name         |
| prescriber_license  | STRING        | YES      | Prescriber license number      |
| diagnosis           | STRING        | YES      | Diagnosis notes                |
| notes               | STRING        | YES      | Additional notes               |
| created_at          | STRING (ISO)  | NO       | Creation timestamp             |

**Indexes:** `id, organization_id, branch_id, prescription_number, customer_id`

---

### 2.3.3 `prescription_items`

**Purpose:** Line items in prescriptions

| Column          | Type          | Nullable | Description                    |
| --------------- | ------------- | -------- | ------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                    |
| prescription_id | STRING (UUID) | NO       | Foreign key → prescriptions.id |
| product_id      | STRING (UUID) | NO       | Foreign key → products.id      |
| quantity        | NUMBER        | NO       | Prescribed quantity            |
| dosage          | STRING        | YES      | Dosage instructions            |
| frequency       | STRING        | YES      | Frequency instructions         |
| duration        | STRING        | YES      | Treatment duration             |
| notes           | STRING        | YES      | Item notes                     |

**Indexes:** `id, prescription_id, product_id`

---

## 2.4 Sales & Returns Tables

### 2.4.1 `sales`

**Purpose:** Sales transactions (POS)

| Column           | Type          | Nullable | Description                                   |
| ---------------- | ------------- | -------- | --------------------------------------------- |
| id               | STRING (UUID) | NO       | Primary key                                   |
| branch_id        | STRING (UUID) | NO       | Foreign key → branches.id                     |
| sale_number      | STRING        | NO       | Unique sale reference                         |
| sale_date        | STRING (ISO)  | NO       | Sale date/time                                |
| customer_id      | STRING (UUID) | YES      | Foreign key → customers.id                    |
| prescription_id  | STRING (UUID) | YES      | Foreign key → prescriptions.id                |
| subtotal         | NUMBER        | NO       | Subtotal before discount                      |
| discount_amount  | NUMBER        | NO       | Discount amount                               |
| tax_amount       | NUMBER        | NO       | Tax amount                                    |
| total_amount     | NUMBER        | NO       | Final total                                   |
| payment_method   | STRING        | NO       | 'Cash', 'Card', 'Mobile Money', etc.          |
| is_mixed_payment | BOOLEAN       | NO       | Multiple payment methods used                 |
| amount_tendered  | NUMBER        | YES      | Amount given by customer                      |
| change_amount    | NUMBER        | YES      | Change returned                               |
| status           | STRING        | NO       | 'completed', 'partially_refunded', 'refunded' |
| refund_total     | NUMBER        | YES      | Total amount refunded                         |
| net_amount       | NUMBER        | YES      | Total minus refunds                           |
| net_item_count   | NUMBER        | YES      | Items remaining after returns                 |
| created_by       | STRING (UUID) | NO       | Foreign key → users.id                        |
| created_at       | STRING (ISO)  | NO       | Creation timestamp                            |
| updated_at       | STRING (ISO)  | NO       | Last update timestamp                         |

**Indexes:** `id, branch_id, sale_number, sale_date, created_by, status, prescription_id`

---

### 2.4.2 `sale_items`

**Purpose:** Items sold in each transaction

| Column            | Type          | Nullable | Description                   |
| ----------------- | ------------- | -------- | ----------------------------- |
| id                | STRING (UUID) | NO       | Primary key                   |
| sale_id           | STRING (UUID) | NO       | Foreign key → sales.id        |
| product_id        | STRING (UUID) | NO       | Foreign key → products.id     |
| batch_number      | STRING        | NO       | Batch sold from               |
| expiry_date       | STRING (DATE) | YES      | Batch expiry date             |
| quantity          | NUMBER        | NO       | Quantity sold                 |
| cost_price        | NUMBER        | YES      | Cost at time of sale          |
| unit_price        | NUMBER        | NO       | Selling price per unit        |
| discount_amount   | NUMBER        | YES      | Line item discount            |
| subtotal          | NUMBER        | NO       | Line total (qty × price)      |
| quantity_refunded | NUMBER        | YES      | Quantity returned             |
| refunded_amount   | NUMBER        | YES      | Amount refunded for this item |
| created_at        | STRING (ISO)  | NO       | Creation timestamp            |
| updated_at        | STRING (ISO)  | YES      | Last update timestamp         |

**Indexes:** `id, sale_id, product_id, batch_number`

---

### 2.4.3 `sale_payments`

**Purpose:** Payment details for mixed payments

| Column         | Type          | Nullable | Description                              |
| -------------- | ------------- | -------- | ---------------------------------------- |
| id             | STRING (UUID) | NO       | Primary key                              |
| sale_id        | STRING (UUID) | NO       | Foreign key → sales.id                   |
| payment_method | STRING        | NO       | Payment method used                      |
| amount         | NUMBER        | NO       | Amount paid with this method             |
| reference      | STRING        | YES      | Payment reference (e.g., transaction ID) |
| created_at     | STRING (ISO)  | NO       | Creation timestamp                       |

**Indexes:** `id, sale_id, payment_method`

---

### 2.4.4 `returns`

**Purpose:** Sales returns/refunds header

| Column              | Type          | Nullable | Description                               |
| ------------------- | ------------- | -------- | ----------------------------------------- |
| id                  | STRING (UUID) | NO       | Primary key                               |
| branch_id           | STRING (UUID) | NO       | Foreign key → branches.id                 |
| sale_id             | STRING (UUID) | NO       | Foreign key → sales.id                    |
| sale_number         | STRING        | YES      | Original sale number                      |
| return_number       | STRING        | NO       | Unique return reference                   |
| return_date         | STRING (ISO)  | NO       | Return date/time                          |
| total_refund_amount | NUMBER        | NO       | Total refund amount                       |
| refund_reason       | STRING        | NO       | Reason code                               |
| refund_method       | STRING        | NO       | 'cash', 'store_credit', 'original_method' |
| notes               | STRING        | YES      | Return notes                              |
| processed_by        | STRING (UUID) | NO       | Foreign key → users.id                    |
| created_at          | STRING (ISO)  | NO       | Creation timestamp                        |

**Indexes:** `id, branch_id, sale_id, return_number, return_date, processed_by`

---

### 2.4.5 `return_items`

**Purpose:** Items included in returns

| Column            | Type          | Nullable | Description                 |
| ----------------- | ------------- | -------- | --------------------------- |
| id                | STRING (UUID) | NO       | Primary key                 |
| return_id         | STRING (UUID) | NO       | Foreign key → returns.id    |
| sale_id           | STRING (UUID) | NO       | Foreign key → sales.id      |
| sale_item_id      | STRING (UUID) | NO       | Foreign key → sale_items.id |
| product_id        | STRING (UUID) | NO       | Foreign key → products.id   |
| batch_number      | STRING        | YES      | Batch being returned        |
| quantity_returned | NUMBER        | NO       | Quantity returned           |
| unit_price        | NUMBER        | NO       | Unit price at time of sale  |
| refund_amount     | NUMBER        | NO       | Line refund amount          |
| restore_inventory | BOOLEAN       | NO       | Whether to restore stock    |
| created_at        | STRING (ISO)  | NO       | Creation timestamp          |

**Indexes:** `id, return_id, sale_id, sale_item_id, product_id`

---

## 2.5 Supplier & Procurement Tables

### 2.5.1 `suppliers`

**Purpose:** Supplier master data

| Column          | Type          | Nullable | Description                    |
| --------------- | ------------- | -------- | ------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                    |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id |
| name            | STRING        | NO       | Supplier name                  |
| contact_person  | STRING        | YES      | Primary contact name           |
| phone           | STRING        | YES      | Phone number                   |
| email           | STRING        | YES      | Email address                  |
| address         | STRING        | YES      | Physical address               |
| notes           | STRING        | YES      | Supplier notes                 |
| payment_terms   | STRING        | YES      | Payment terms description      |
| is_active       | INTEGER       | NO       | 1=active, 0=inactive           |
| created_at      | STRING (ISO)  | NO       | Creation timestamp             |
| updated_at      | STRING (ISO)  | NO       | Last update timestamp          |

**Indexes:** `id, organization_id, name`

---

### 2.5.2 `purchase_orders`

**Purpose:** Supplier purchase orders (INTENT/PLANNING stage - NO stock impact)

| Column               | Type          | Nullable | Description                                                               |
| -------------------- | ------------- | -------- | ------------------------------------------------------------------------- |
| id                   | STRING (UUID) | NO       | Primary key                                                               |
| organization_id      | STRING (UUID) | NO       | Foreign key → organizations.id                                            |
| branch_id            | STRING (UUID) | NO       | Foreign key → branches.id                                                 |
| po_number            | STRING        | NO       | Unique PO reference (PO-YYYY-NNNN)                                        |
| supplier_id          | STRING (UUID) | NO       | Foreign key → suppliers.id                                                |
| status               | STRING        | NO       | 'draft', 'approved', 'sent', 'partial', 'received', 'closed', 'cancelled' |
| expected_date        | STRING (DATE) | YES      | Expected delivery date                                                    |
| total_estimated_cost | NUMBER        | NO       | Total estimated order value                                               |
| notes                | STRING        | YES      | Order notes                                                               |
| created_by           | STRING (UUID) | NO       | Foreign key → users.id                                                    |
| approved_by          | STRING (UUID) | YES      | Foreign key → users.id                                                    |
| approved_at          | STRING (ISO)  | YES      | Approval timestamp                                                        |
| sent_at              | STRING (ISO)  | YES      | Sent to supplier timestamp                                                |
| cancellation_reason  | STRING        | YES      | Reason if cancelled                                                       |
| cancelled_at         | STRING (ISO)  | YES      | Cancellation timestamp                                                    |
| cancelled_by         | STRING (UUID) | YES      | Foreign key → users.id                                                    |
| closed_at            | STRING (ISO)  | YES      | Closure timestamp                                                         |
| closed_by            | STRING (UUID) | YES      | Foreign key → users.id                                                    |
| created_at           | STRING (ISO)  | NO       | Creation timestamp                                                        |
| updated_at           | STRING (ISO)  | NO       | Last update timestamp                                                     |

**Indexes:** `id, organization_id, branch_id, po_number, supplier_id, status, created_at, expected_date`

---

### 2.5.3 `purchase_order_items`

**Purpose:** Line items in purchase orders

| Column            | Type          | Nullable | Description                      |
| ----------------- | ------------- | -------- | -------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                      |
| po_id             | STRING (UUID) | NO       | Foreign key → purchase_orders.id |
| product_id        | STRING (UUID) | NO       | Foreign key → products.id        |
| expected_quantity | NUMBER        | NO       | Ordered quantity                 |
| received_quantity | NUMBER        | NO       | Quantity received so far         |
| unit_cost         | NUMBER        | NO       | Expected unit cost               |
| status            | STRING        | NO       | 'pending', 'partial', 'received' |
| created_at        | STRING (ISO)  | NO       | Creation timestamp               |

**Indexes:** `id, po_id, product_id, status`

---

### 2.5.4 `goods_receipts`

**Purpose:** Goods received notes (REALITY stage - ONLY place stock changes)

| Column              | Type          | Nullable | Description                          |
| ------------------- | ------------- | -------- | ------------------------------------ |
| id                  | STRING (UUID) | NO       | Primary key                          |
| organization_id     | STRING (UUID) | NO       | Foreign key → organizations.id       |
| branch_id           | STRING (UUID) | NO       | Foreign key → branches.id            |
| grn_number          | STRING        | NO       | Unique GRN reference (GRN-YYYY-NNNN) |
| po_id               | STRING (UUID) | YES      | Foreign key → purchase_orders.id     |
| supplier_id         | STRING (UUID) | NO       | Foreign key → suppliers.id           |
| status              | STRING        | NO       | 'draft', 'posted', 'cancelled'       |
| received_date       | STRING (DATE) | NO       | Date goods received                  |
| invoice_number      | STRING        | YES      | Supplier invoice number              |
| notes               | STRING        | YES      | Receipt notes                        |
| total_received_cost | NUMBER        | NO       | Total value received                 |
| received_by         | STRING (UUID) | NO       | Foreign key → users.id               |
| posted_at           | STRING (ISO)  | YES      | Posting timestamp                    |
| posted_by           | STRING (UUID) | YES      | Foreign key → users.id               |
| cancellation_reason | STRING        | YES      | Reason if cancelled                  |
| cancelled_at        | STRING (ISO)  | YES      | Cancellation timestamp               |
| cancelled_by        | STRING (UUID) | YES      | Foreign key → users.id               |
| created_at          | STRING (ISO)  | NO       | Creation timestamp                   |
| updated_at          | STRING (ISO)  | NO       | Last update timestamp                |

**Indexes:** `id, organization_id, branch_id, grn_number, po_id, supplier_id, status, received_date`

---

### 2.5.5 `goods_receipt_items`

**Purpose:** Items received in goods receipts

| Column            | Type          | Nullable | Description                           |
| ----------------- | ------------- | -------- | ------------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                           |
| grn_id            | STRING (UUID) | NO       | Foreign key → goods_receipts.id       |
| product_id        | STRING (UUID) | NO       | Foreign key → products.id             |
| po_item_id        | STRING (UUID) | YES      | Foreign key → purchase_order_items.id |
| batch_number      | STRING        | NO       | Batch/lot number                      |
| expiry_date       | STRING (DATE) | YES      | Expiration date                       |
| received_quantity | NUMBER        | NO       | Quantity received                     |
| unit_cost         | NUMBER        | NO       | Actual unit cost                      |
| selling_price     | NUMBER        | NO       | Selling price to set                  |
| created_at        | STRING (ISO)  | NO       | Creation timestamp                    |

**Indexes:** `id, grn_id, product_id, batch_number`

---

### 2.5.6 `supplier_invoices`

**Purpose:** Supplier billing documents (FINANCIAL claims - NO stock impact)

| Column                  | Type          | Nullable | Description                                                 |
| ----------------------- | ------------- | -------- | ----------------------------------------------------------- |
| id                      | STRING (UUID) | NO       | Primary key                                                 |
| organization_id         | STRING (UUID) | NO       | Foreign key → organizations.id                              |
| branch_id               | STRING (UUID) | NO       | Foreign key → branches.id                                   |
| invoice_number          | STRING        | NO       | Our internal invoice reference                              |
| supplier_invoice_number | STRING        | YES      | Supplier's invoice number                                   |
| supplier_id             | STRING (UUID) | NO       | Foreign key → suppliers.id                                  |
| grn_id                  | STRING (UUID) | YES      | Foreign key → goods_receipts.id                             |
| status                  | STRING        | NO       | 'draft', 'posted', 'partial', 'paid', 'cancelled', 'voided' |
| invoice_date            | STRING (DATE) | NO       | Invoice date                                                |
| due_date                | STRING (DATE) | YES      | Payment due date                                            |
| subtotal                | NUMBER        | NO       | Subtotal before tax/discount                                |
| tax_amount              | NUMBER        | NO       | Tax amount                                                  |
| discount_amount         | NUMBER        | NO       | Discount amount                                             |
| total_amount            | NUMBER        | NO       | Final invoice total                                         |
| amount_paid             | NUMBER        | NO       | Amount paid so far                                          |
| balance_due             | NUMBER        | NO       | Remaining balance                                           |
| notes                   | STRING        | YES      | Invoice notes                                               |
| created_by              | STRING (UUID) | NO       | Foreign key → users.id                                      |
| posted_at               | STRING (ISO)  | YES      | Posting timestamp                                           |
| posted_by               | STRING (UUID) | YES      | Foreign key → users.id                                      |
| cancellation_reason     | STRING        | YES      | Reason if cancelled                                         |
| cancelled_at            | STRING (ISO)  | YES      | Cancellation timestamp                                      |
| cancelled_by            | STRING (UUID) | YES      | Foreign key → users.id                                      |
| void_reason             | STRING        | YES      | Reason if voided                                            |
| voided_at               | STRING (ISO)  | YES      | Void timestamp                                              |
| voided_by               | STRING (UUID) | YES      | Foreign key → users.id                                      |
| created_at              | STRING (ISO)  | NO       | Creation timestamp                                          |
| updated_at              | STRING (ISO)  | NO       | Last update timestamp                                       |

**Indexes:** `id, organization_id, branch_id, invoice_number, supplier_id, grn_id, status, invoice_date, due_date`

---

### 2.5.7 `supplier_invoice_items`

**Purpose:** Line items in supplier invoices

| Column      | Type          | Nullable | Description                          |
| ----------- | ------------- | -------- | ------------------------------------ |
| id          | STRING (UUID) | NO       | Primary key                          |
| invoice_id  | STRING (UUID) | NO       | Foreign key → supplier_invoices.id   |
| product_id  | STRING (UUID) | NO       | Foreign key → products.id            |
| grn_item_id | STRING (UUID) | YES      | Foreign key → goods_receipt_items.id |
| description | STRING        | YES      | Line item description                |
| quantity    | NUMBER        | NO       | Quantity invoiced                    |
| unit_cost   | NUMBER        | NO       | Unit cost                            |
| line_total  | NUMBER        | NO       | Line total (qty × cost)              |
| created_at  | STRING (ISO)  | NO       | Creation timestamp                   |

**Indexes:** `id, invoice_id, product_id`

---

### 2.5.8 `supplier_accounts`

**Purpose:** Accounts payable ledger for suppliers

| Column            | Type          | Nullable | Description                    |
| ----------------- | ------------- | -------- | ------------------------------ |
| id                | STRING (UUID) | NO       | Primary key                    |
| organization_id   | STRING (UUID) | NO       | Foreign key → organizations.id |
| supplier_id       | STRING (UUID) | NO       | Foreign key → suppliers.id     |
| total_invoiced    | NUMBER        | NO       | Total amount invoiced          |
| total_paid        | NUMBER        | NO       | Total amount paid              |
| balance_due       | NUMBER        | NO       | Outstanding balance            |
| last_invoice_date | STRING (DATE) | YES      | Date of last invoice           |
| last_payment_date | STRING (DATE) | YES      | Date of last payment           |
| created_at        | STRING (ISO)  | NO       | Creation timestamp             |
| updated_at        | STRING (ISO)  | NO       | Last update timestamp          |

**Indexes:** `id, organization_id, supplier_id`

---

### 2.5.9 `supplier_payments`

**Purpose:** Track supplier payment transactions

| Column            | Type          | Nullable | Description                                                      |
| ----------------- | ------------- | -------- | ---------------------------------------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                                                      |
| organization_id   | STRING (UUID) | NO       | Foreign key → organizations.id                                   |
| branch_id         | STRING (UUID) | NO       | Foreign key → branches.id                                        |
| supplier_id       | STRING (UUID) | NO       | Foreign key → suppliers.id                                       |
| invoice_id        | STRING (UUID) | NO       | Foreign key → supplier_invoices.id                               |
| payment_reference | STRING        | NO       | Payment reference number                                         |
| amount            | NUMBER        | NO       | Payment amount                                                   |
| payment_method    | STRING        | NO       | 'cash', 'bank_transfer', 'cheque', 'mobile_money', 'credit_note' |
| payment_date      | STRING (DATE) | NO       | Payment date                                                     |
| reference_number  | STRING        | YES      | External reference (cheque #, transfer ID)                       |
| notes             | STRING        | YES      | Payment notes                                                    |
| created_by        | STRING (UUID) | NO       | Foreign key → users.id                                           |
| created_at        | STRING (ISO)  | NO       | Creation timestamp                                               |

**Indexes:** `id, organization_id, branch_id, supplier_id, invoice_id, payment_date, payment_method`

---

## 2.6 Operations Tables

### 2.6.1 `cash_sessions`

**Purpose:** Track cashier shift sessions

| Column            | Type          | Nullable | Description                       |
| ----------------- | ------------- | -------- | --------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                       |
| session_number    | STRING        | NO       | Unique session reference          |
| branch_id         | STRING (UUID) | NO       | Foreign key → branches.id         |
| user_id           | STRING (UUID) | NO       | Foreign key → users.id            |
| opening_balance   | NUMBER        | NO       | Cash at start of shift            |
| closing_balance   | NUMBER        | YES      | Cash at end of shift              |
| expected_balance  | NUMBER        | YES      | Calculated expected cash          |
| variance          | NUMBER        | YES      | Difference (closing - expected)   |
| cash_sales        | NUMBER        | YES      | Total cash sales during session   |
| cash_refunds      | NUMBER        | YES      | Total cash refunds during session |
| transaction_count | NUMBER        | YES      | Number of transactions            |
| refund_count      | NUMBER        | YES      | Number of refunds                 |
| status            | STRING        | NO       | 'open', 'closed'                  |
| opened_at         | STRING (ISO)  | NO       | Session start time                |
| closed_at         | STRING (ISO)  | YES      | Session end time                  |
| opening_notes     | STRING        | YES      | Notes at opening                  |
| closing_notes     | STRING        | YES      | Notes at closing                  |
| created_at        | STRING (ISO)  | NO       | Creation timestamp                |
| updated_at        | STRING (ISO)  | NO       | Last update timestamp             |

**Indexes:** `id, branch_id, user_id, status, opened_at, closed_at`

---

### 2.6.2 `held_carts`

**Purpose:** POS carts saved for later completion

| Column     | Type          | Nullable | Description                       |
| ---------- | ------------- | -------- | --------------------------------- |
| id         | STRING (UUID) | NO       | Primary key                       |
| branch_id  | STRING (UUID) | NO       | Foreign key → branches.id         |
| created_by | STRING (UUID) | NO       | Foreign key → users.id            |
| label      | STRING        | NO       | Cart label/name                   |
| phone      | STRING        | YES      | Customer phone for identification |
| items      | JSON/ARRAY    | NO       | Cart items as JSON                |
| item_count | NUMBER        | NO       | Total item count                  |
| subtotal   | NUMBER        | NO       | Cart subtotal                     |
| created_at | STRING (ISO)  | NO       | Creation timestamp                |

**Indexes:** `id, branch_id, created_at, label`

---

### 2.6.3 `notifications`

**Purpose:** System notifications and alerts

| Column          | Type          | Nullable | Description                    |
| --------------- | ------------- | -------- | ------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                    |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id |
| user_id         | STRING (UUID) | YES      | Target user (null = all users) |
| type            | STRING        | NO       | Notification type              |
| title           | STRING        | YES      | Notification title             |
| message         | STRING        | NO       | Notification message           |
| data            | JSON          | YES      | Additional data payload        |
| read            | BOOLEAN       | NO       | Read status                    |
| read_at         | STRING (ISO)  | YES      | When notification was read     |
| created_at      | STRING (ISO)  | NO       | Creation timestamp             |

**Indexes:** `id, organization_id, user_id, type, created_at, read, read_at`

---

## 2.7 System Tables

### 2.7.1 `audit_logs`

**Purpose:** Comprehensive audit trail for all transactions

| Column          | Type          | Nullable | Description                                     |
| --------------- | ------------- | -------- | ----------------------------------------------- |
| id              | STRING (UUID) | NO       | Primary key                                     |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id                  |
| branch_id       | STRING (UUID) | YES      | Foreign key → branches.id                       |
| user_id         | STRING (UUID) | NO       | Foreign key → users.id                          |
| entity_type     | STRING        | NO       | Type of entity (user, product, sale, etc.)      |
| entity_id       | STRING (UUID) | YES      | ID of affected entity                           |
| action          | STRING        | NO       | Action performed (create, update, delete, etc.) |
| description     | STRING        | NO       | Human-readable description                      |
| old_values      | JSON/STRING   | YES      | Previous values (JSON string)                   |
| new_values      | JSON/STRING   | YES      | New values (JSON string)                        |
| metadata        | JSON/STRING   | YES      | Additional context (JSON string)                |
| ip_address      | STRING        | YES      | Client IP (not available in browser)            |
| user_agent      | STRING        | YES      | Browser user agent                              |
| created_at      | STRING (ISO)  | NO       | Event timestamp                                 |

**Indexes:** `id, organization_id, user_id, created_at, entity_type`

---

### 2.7.2 `system_settings`

**Purpose:** Configuration and feature flags

| Column          | Type          | Nullable | Description                                |
| --------------- | ------------- | -------- | ------------------------------------------ |
| id              | STRING (UUID) | NO       | Primary key                                |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id             |
| setting_key     | STRING        | NO       | Setting identifier                         |
| setting_value   | STRING        | NO       | Setting value                              |
| setting_type    | STRING        | YES      | Value type (string, number, boolean, json) |
| created_at      | STRING (ISO)  | NO       | Creation timestamp                         |
| updated_at      | STRING (ISO)  | NO       | Last update timestamp                      |

**Indexes:** `id, organization_id, setting_key, [organization_id+setting_key]`

**Composite Index:** `[organization_id+setting_key]` ensures unique settings per organization

---

### 2.7.3 `licenses`

**Purpose:** License and subscription management

| Column            | Type          | Nullable | Description                                       |
| ----------------- | ------------- | -------- | ------------------------------------------------- |
| id                | STRING (UUID) | NO       | Primary key                                       |
| organization_id   | STRING (UUID) | NO       | Foreign key → organizations.id                    |
| license_key       | STRING        | NO       | License key                                       |
| tier              | STRING        | NO       | 'basic', 'standard', 'professional', 'enterprise' |
| status            | STRING        | NO       | 'active', 'deactivated', 'replaced', 'revoked'    |
| duration          | NUMBER        | YES      | License duration in days                          |
| valid_from        | STRING (ISO)  | YES      | License validity start                            |
| activated_at      | STRING (ISO)  | YES      | Activation timestamp                              |
| expires_at        | STRING (ISO)  | YES      | Expiration timestamp                              |
| deactivated_at    | STRING (ISO)  | YES      | Deactivation timestamp                            |
| features          | JSON/STRING   | YES      | Enabled features (JSON)                           |
| limits            | JSON/STRING   | YES      | Resource limits (JSON)                            |
| activation_id     | STRING        | YES      | Server activation ID                              |
| server_license_id | STRING        | YES      | Server license ID                                 |
| created_at        | STRING (ISO)  | NO       | Creation timestamp                                |
| updated_at        | STRING (ISO)  | NO       | Last update timestamp                             |

**Indexes:** `id, organization_id, license_key, tier`

---

### 2.7.4 `sync_queue`

**Purpose:** Queue for data synchronization

| Column        | Type          | Nullable | Description                                    |
| ------------- | ------------- | -------- | ---------------------------------------------- |
| id            | STRING (UUID) | NO       | Primary key                                    |
| status        | STRING        | NO       | 'pending', 'processing', 'completed', 'failed' |
| priority      | NUMBER        | NO       | Sync priority (higher = more urgent)           |
| entity_type   | STRING        | YES      | Type of entity to sync                         |
| entity_id     | STRING (UUID) | YES      | ID of entity to sync                           |
| operation     | STRING        | YES      | 'create', 'update', 'delete'                   |
| data          | JSON          | YES      | Data payload                                   |
| error_message | STRING        | YES      | Error if failed                                |
| retry_count   | NUMBER        | YES      | Number of retry attempts                       |
| created_at    | STRING (ISO)  | NO       | Queue timestamp                                |
| processed_at  | STRING (ISO)  | YES      | Processing timestamp                           |

**Indexes:** `id, status, priority, created_at`

---

### 2.7.5 `backup_history`

**Purpose:** Database backup records

| Column          | Type          | Nullable | Description                                                |
| --------------- | ------------- | -------- | ---------------------------------------------------------- |
| id              | STRING (UUID) | NO       | Primary key                                                |
| organization_id | STRING (UUID) | NO       | Foreign key → organizations.id                             |
| backup_type     | STRING        | NO       | 'local', 'google_drive', 'auto_local', 'auto_google_drive' |
| status          | STRING        | NO       | 'success', 'failed'                                        |
| filename        | STRING        | YES      | Backup filename                                            |
| file_id         | STRING        | YES      | Google Drive file ID                                       |
| file_size       | NUMBER        | YES      | File size in bytes                                         |
| record_count    | NUMBER        | YES      | Number of records backed up                                |
| error_message   | STRING        | YES      | Error message if failed                                    |
| created_at      | STRING (ISO)  | NO       | Backup timestamp                                           |

**Indexes:** `id, organization_id, backup_type, status, created_at`

---

### 2.7.6 `backup_schedules`

**Purpose:** Backup scheduling configuration

| Column             | Type          | Nullable | Description                    |
| ------------------ | ------------- | -------- | ------------------------------ |
| id                 | STRING (UUID) | NO       | Primary key                    |
| organization_id    | STRING (UUID) | NO       | Foreign key → organizations.id |
| schedule_type      | STRING        | NO       | 'hourly', 'daily', 'weekly'    |
| enabled            | BOOLEAN       | NO       | Whether schedule is active     |
| backup_destination | STRING        | NO       | 'local', 'google_drive'        |
| preferred_time     | STRING        | YES      | Time for daily backups (HH:MM) |
| preferred_day      | NUMBER        | YES      | Day for weekly backups (0-6)   |
| last_run           | STRING (ISO)  | YES      | Last execution timestamp       |
| next_run           | STRING (ISO)  | YES      | Next scheduled execution       |
| created_at         | STRING (ISO)  | NO       | Creation timestamp             |
| updated_at         | STRING (ISO)  | NO       | Last update timestamp          |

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

# Part 4: Migration Strategy (Simplified, Tier-Based)

## 4.1 Design Principles

### Core Constraints

1. **IndexedDB = Cache + Offline Queue ONLY** (never authoritative)
2. **Backend = Source of Truth** (SQLite or MySQL)
3. **No premature abstractions** (no DataService, no hybrid layers until Phase 4)
4. **Tier-based sync complexity** (ship simple first, add complexity per tier)
5. **6 major phases** (not per-table micro phases)

### Tier-Based Architecture

| Tier             | Backend Runtime        | Database     | Sync Model           | Conflict Resolution   |
| ---------------- | ---------------------- | ------------ | -------------------- | --------------------- |
| **Basic**        | Embedded (Tauri/local) | SQLite       | Single-user, no sync | None needed           |
| **Standard**     | Embedded (Tauri/local) | SQLite       | Single-user, no sync | None needed           |
| **Professional** | LAN Server             | SQLite/MySQL | Shared DB on LAN     | Last-write-wins       |
| **Enterprise**   | Cloud Server           | MySQL        | Full sync engine     | Configurable strategy |

## 4.2 Backend Runtime Assumptions

### Option A: Tauri Desktop App (Basic/Standard/Professional)

```
┌────────────────────────────────────────────────────────┐
│                    Tauri App                           │
│  ┌─────────────┐     ┌─────────────┐     ┌──────────┐ │
│  │   React     │────▶│  Rust/Node  │────▶│  SQLite  │ │
│  │   WebView   │     │  Sidecar    │     │  (local) │ │
│  └─────────────┘     └─────────────┘     └──────────┘ │
│         │                                              │
│         ▼                                              │
│  ┌─────────────┐                                       │
│  │  IndexedDB  │  (cache only, for fast reads)        │
│  └─────────────┘                                       │
└────────────────────────────────────────────────────────┘
```

### Option B: LAN Server (Professional Multi-User)

```
┌─────────────────┐         ┌─────────────────────────────┐
│  Workstation 1  │         │      LAN Server             │
│  ┌───────────┐  │   HTTP  │  ┌─────────┐  ┌──────────┐  │
│  │  React +  │──┼────────▶│  │ Express │─▶│  SQLite/ │  │
│  │  IDB Cache│  │         │  │   API   │  │  MySQL   │  │
│  └───────────┘  │         │  └─────────┘  └──────────┘  │
└─────────────────┘         └─────────────────────────────┘
┌─────────────────┐                    ▲
│  Workstation 2  │────────────────────┘
└─────────────────┘
```

### Option C: Cloud Backend (Enterprise)

```
┌─────────────────┐         ┌─────────────────────────────┐
│   Browser/App   │         │      Cloud Server           │
│  ┌───────────┐  │  HTTPS  │  ┌─────────┐  ┌──────────┐  │
│  │  React +  │──┼────────▶│  │ Express │─▶│  MySQL   │  │
│  │  IDB Cache│  │         │  │   API   │  │ (RDS)    │  │
│  │  + Queue  │  │         │  └─────────┘  └──────────┘  │
│  └───────────┘  │         │       │                     │
└─────────────────┘         │  ┌────▼────┐                │
                            │  │  Sync   │  (Enterprise)  │
                            │  │ Engine  │                │
                            │  └─────────┘                │
                            └─────────────────────────────┘
```

## 4.3 Data Flow Rules

### Basic/Standard Tier (Single User, Local Backend)

```
WRITE:
1. Frontend calls API (localhost)
2. Backend writes to SQLite
3. Backend returns result
4. Frontend updates IndexedDB cache
5. Done (no sync needed - single user)

READ:
1. Frontend reads from IndexedDB cache
2. If cache miss: fetch from API, update cache
3. Return data
```

### Professional Tier (Multi-User, LAN Backend)

```
WRITE:
1. Frontend calls API (LAN server)
2. Backend writes to shared DB
3. Backend returns result + server timestamp
4. Frontend updates IndexedDB cache
5. Other clients poll for updates (simple polling, no websockets)

READ:
1. Frontend reads from IndexedDB cache
2. Background: poll API every 30s for changes
3. If newer data: update cache silently
```

### Enterprise Tier (Cloud, Full Sync)

```
WRITE (Online):
1. Frontend calls cloud API
2. Backend writes to MySQL
3. Backend returns result
4. Frontend updates IndexedDB cache

WRITE (Offline):
1. Frontend writes to IndexedDB
2. Frontend adds to sync_queue
3. When online: process queue in order
4. Conflict resolution per configured strategy

READ:
1. Frontend reads from IndexedDB cache
2. WebSocket receives real-time updates
3. Cache updated automatically
```

## 4.4 Sync Logic Per Tier

### Basic/Standard: No Sync

```javascript
// Simple direct API calls, no sync logic
const createProduct = async (data) => {
	const result = await api.post("/products", data);
	await db.products.put(result.data); // Update cache
	return result.data;
};
```

### Professional: Polling + Last-Write-Wins

```javascript
// Poll for updates, no conflict resolution UI
const POLL_INTERVAL = 30000; // 30 seconds

const startPolling = (table) => {
	setInterval(async () => {
		const lastSync = await getLastSync(table);
		const updates = await api.get(`/${table}?since=${lastSync}`);
		if (updates.data.length > 0) {
			await db[table].bulkPut(updates.data); // Overwrites local
			await setLastSync(table, Date.now());
		}
	}, POLL_INTERVAL);
};
```

### Enterprise: Full Sync Engine (Phase 6 Only)

```javascript
// Conflict resolution, offline queue, real-time sync
// See Phase 6 for implementation details
```

## 4.5 Backend Database Schema

The backend uses **identical table and column names**. Example DDL:

```sql
-- SQLite/MySQL compatible (use appropriate types per DB)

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
    requires_prescription TINYINT DEFAULT 0,
    is_active TINYINT DEFAULT 1,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    deleted_at DATETIME
);

CREATE INDEX idx_products_org ON products(organization_id);
CREATE INDEX idx_products_barcode ON products(barcode);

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
    grn_id VARCHAR(36),
    is_active TINYINT DEFAULT 1,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,

    UNIQUE(branch_id, product_id, batch_number)
);

CREATE INDEX idx_inventory_expiry ON inventory(expiry_date);
```

---

# Part 5: API Design (Minimal Viable)

## 5.1 API Structure

The API mirrors existing Dexie services. **Ship this in Phase 2, enhance later.**

```
/api/v1/
├── auth/
│   ├── POST   /login
│   ├── POST   /logout
│   └── GET    /me
│
├── organizations/:id          GET, PUT
├── branches/                  GET, POST, GET/:id, PUT/:id
├── users/                     GET, POST, GET/:id, PUT/:id, DELETE/:id
│
├── product-categories/        GET, POST, PUT/:id, DELETE/:id
├── products/                  GET, POST, GET/:id, PUT/:id, DELETE/:id
├── inventory/                 GET, GET/:id, POST/adjust
│
├── customers/                 GET, POST, GET/:id, PUT/:id, DELETE/:id
├── suppliers/                 GET, POST, GET/:id, PUT/:id, DELETE/:id
│
├── purchase-orders/           GET, POST, GET/:id, PUT/:id
│   └── /:id/approve, /:id/cancel, /:id/close
├── goods-receipts/            GET, POST, GET/:id, PUT/:id
│   └── /:id/post, /:id/cancel
├── supplier-invoices/         GET, POST, GET/:id, PUT/:id
│   └── /:id/post, /:id/cancel
├── supplier-payments/         GET, POST
│
├── sales/                     GET, POST, GET/:id
├── returns/                   GET, POST, GET/:id
├── cash-sessions/             GET, GET/current, POST/open, POST/:id/close
├── held-carts/                GET, POST, GET/:id, PUT/:id, DELETE/:id
├── prescriptions/             GET, POST, GET/:id, PUT/:id
│
├── audit-logs/                GET
├── reports/                   GET/sales, GET/inventory, GET/expiry
├── licenses/                  GET/current, POST/activate
│
└── sync/                      (Phase 5+ only)
    ├── GET    /changes?since=timestamp    # For polling (Professional)
    ├── POST   /push                        # For offline queue (Enterprise)
    └── WS     /realtime                    # WebSocket (Enterprise only)
```

## 5.2 Request/Response Format

### Standard Response

```json
{
  "success": true,
  "data": { ... },
  "timestamp": "2024-01-15T10:30:00Z"
}
```

### Error Response

```json
{
	"success": false,
	"error": {
		"code": "VALIDATION_ERROR",
		"message": "Product name is required"
	}
}
```

### List Response (with simple pagination)

```json
{
  "success": true,
  "data": [ ... ],
  "total": 245,
  "page": 1,
  "limit": 50
}
```

## 5.3 Headers (Keep Simple)

**Request:**

```http
Authorization: Bearer <jwt>
X-Organization-Id: uuid
X-Branch-Id: uuid
```

**Response:**

```http
X-Server-Time: 2024-01-15T10:30:01Z
```

**No complex sync headers until Phase 5 (Enterprise).**

---

# Part 6: Caching Strategy (Tier-Based)

## 6.1 Basic/Standard Tier: Simple Cache

IndexedDB is a **read-through cache**. No TTL tracking, no sync queue.

```javascript
// Simple pattern - no abstractions
const getProducts = async (organizationId) => {
	// Try cache first
	let products = await db.products
		.where("organization_id")
		.equals(organizationId)
		.toArray();

	// If empty, fetch from API
	if (products.length === 0) {
		const response = await api.get("/products");
		products = response.data;
		await db.products.bulkPut(products);
	}

	return products;
};

const createProduct = async (data) => {
	// Write to API first (source of truth)
	const response = await api.post("/products", data);
	const product = response.data;

	// Update cache
	await db.products.put(product);

	return product;
};
```

## 6.2 Professional Tier: Add Polling

Add background polling for multi-user freshness. Still no offline queue.

```javascript
// Add to existing services - not a new abstraction layer
let lastSync = {};

const startCacheRefresh = () => {
	setInterval(async () => {
		const tables = ["products", "inventory", "customers", "suppliers"];

		for (const table of tables) {
			try {
				const since = lastSync[table] || 0;
				const response = await api.get(`/${table}?updated_since=${since}`);

				if (response.data.length > 0) {
					await db[table].bulkPut(response.data);
					lastSync[table] = Date.now();
				}
			} catch (e) {
				console.warn(`Failed to refresh ${table}:`, e);
			}
		}
	}, 30000); // 30 second polling
};
```

## 6.3 Enterprise Tier: Full Sync (Phase 6 Only)

Only Enterprise tier gets:

- Offline write queue (`sync_queue` table)
- Conflict detection and resolution
- Real-time WebSocket updates

```javascript
// sync_queue structure (Enterprise only)
{
  id: "uuid",
  entity_type: "sales",
  entity_id: "uuid",
  operation: "create",
  data: { /* full payload */ },
  status: "pending",  // pending, syncing, failed
  retry_count: 0,
  created_at: "2024-01-15T10:30:00Z"
}
```

**Do not implement sync_queue until Phase 6.**

---

# Part 7: Six-Phase Migration Plan

## Overview

| Phase | Focus                | Tiers Affected | Deliverable                        |
| ----- | -------------------- | -------------- | ---------------------------------- |
| **1** | Backend Foundation   | All            | Working API + SQLite               |
| **2** | Frontend Integration | Basic/Standard | Direct API calls, IDB cache        |
| **3** | Data Migration       | All            | Existing data moved to backend     |
| **4** | Service Abstraction  | All            | Clean service layer (optional)     |
| **5** | Multi-User Sync      | Professional   | Polling + LAN support              |
| **6** | Enterprise Sync      | Enterprise     | Offline queue, conflict resolution |

---

## Phase 1: Backend Foundation

**Goal:** Working Express + SQLite backend with all 36 tables.

### 1.1 Project Structure

```
backend/
├── src/
│   ├── index.js              # Express app entry
│   ├── config/
│   │   └── database.js       # SQLite/MySQL connection
│   ├── routes/
│   │   ├── auth.js
│   │   ├── products.js
│   │   ├── inventory.js
│   │   ├── sales.js
│   │   └── ...               # One file per resource
│   ├── middleware/
│   │   ├── auth.js           # JWT verification
│   │   └── tenant.js         # Organization isolation
│   └── db/
│       ├── migrations/       # Knex migrations
│       └── seeds/            # Test data
├── package.json
└── knexfile.js
```

### 1.2 Database Setup

```javascript
// knexfile.js
module.exports = {
	development: {
		client: "sqlite3",
		connection: { filename: "./data/pharmacy.db" },
		useNullAsDefault: true,
	},
	production: {
		client: "mysql2",
		connection: {
			host: process.env.DB_HOST,
			user: process.env.DB_USER,
			password: process.env.DB_PASSWORD,
			database: process.env.DB_NAME,
		},
	},
};
```

### 1.3 Migration Files

Create Knex migrations for all 36 tables with **exact same column names**.

```javascript
// migrations/001_create_organizations.js
exports.up = function (knex) {
	return knex.schema.createTable("organizations", (table) => {
		table.string("id", 36).primary();
		table.string("name").notNullable();
		table.string("email");
		table.string("phone");
		table.string("address");
		table.string("subscription_tier").defaultTo("basic");
		table.string("license_key");
		table.integer("is_active").defaultTo(1);
		table.datetime("created_at").notNullable();
		table.datetime("updated_at").notNullable();
	});
};
```

### 1.4 Simple Route Pattern

```javascript
// routes/products.js
const express = require("express");
const router = express.Router();
const db = require("../config/database");

// GET /api/v1/products
router.get("/", async (req, res) => {
	const { organization_id } = req.user;
	const products = await db("products").where({
		organization_id,
		is_active: 1,
	});
	res.json({ success: true, data: products });
});

// POST /api/v1/products
router.post("/", async (req, res) => {
	const { organization_id } = req.user;
	const product = {
		id: generateId(),
		organization_id,
		...req.body,
		created_at: new Date().toISOString(),
		updated_at: new Date().toISOString(),
	};
	await db("products").insert(product);
	res.json({ success: true, data: product });
});

module.exports = router;
```

### 1.5 Deliverables

- [ ] All 36 tables created via migrations
- [ ] CRUD routes for all entities
- [ ] JWT authentication working
- [ ] Multi-tenant isolation (organization_id filtering)
- [ ] SQLite working locally
- [ ] MySQL config ready (not deployed yet)

---

## Phase 2: Frontend Integration (Basic/Standard)

**Goal:** Frontend calls API instead of Dexie directly. IndexedDB becomes cache.

### 2.1 API Client Setup

```javascript
// src/api/client.js
import axios from "axios";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3001/api/v1";

export const api = axios.create({
	baseURL: API_URL,
	headers: { "Content-Type": "application/json" },
});

// Add auth token to requests
api.interceptors.request.use((config) => {
	const token = localStorage.getItem("auth_token");
	if (token) {
		config.headers.Authorization = `Bearer ${token}`;
	}
	return config;
});
```

### 2.2 Modify Existing Services (No New Abstractions)

**IMPORTANT:** Do NOT create DataService, hybrid services, or cache managers yet.
Simply modify existing service files to call API first, then update cache.

```javascript
// src/services/products.js - MODIFIED (not new file)
import db, { generateId, now } from './database/db';
import { api } from '../api/client';

// BEFORE (IndexedDB primary):
// export const createProduct = async (orgId, data, userId, branchId) => {
//   const product = { id: generateId(), ... };
//   await db.products.add(product);
//   return product;
// };

// AFTER (API primary, IDB cache):
export const createProduct = async (orgId, data, userId, branchId) => {
  // Call API (source of truth)
  const response = await api.post('/products', {
    organization_id: orgId,
    ...data,
    created_by: userId
  });

  const product = response.data.data;

  // Update cache
  await db.products.put(product);

  // Audit log still works (backend handles it too)
  await logAuditEvent({ ... });

  return product;
};

export const getProducts = async (organizationId, options = {}) => {
  try {
    // Try API first
    const response = await api.get('/products', {
      params: { organization_id: organizationId, ...options }
    });
    const products = response.data.data;

    // Update cache
    await db.products.bulkPut(products);

    return products;
  } catch (error) {
    // Fallback to cache if API fails
    console.warn('API failed, using cache:', error.message);
    return db.products
      .where('organization_id')
      .equals(organizationId)
      .toArray();
  }
};
```

### 2.3 Auth Flow Update

```javascript
// src/services/auth.js - MODIFIED
export const login = async (username, password) => {
	// Call backend auth
	const response = await api.post("/auth/login", { username, password });
	const { token, user, organization, branch } = response.data.data;

	// Store token
	localStorage.setItem("auth_token", token);

	// Cache user data locally
	await db.users.put(user);
	await db.organizations.put(organization);
	if (branch) await db.branches.put(branch);

	return { user, organization, branch };
};
```

### 2.4 Deliverables

- [ ] API client configured
- [ ] All service files modified (API first, cache fallback)
- [ ] Auth flow uses backend
- [ ] App works with local backend running
- [ ] No new abstraction layers introduced

---

## Phase 3: Data Migration

**Goal:** Move existing IndexedDB data to backend database.

### 3.1 Migration Script (Run Once Per Installation)

```javascript
// src/utils/migrateToBackend.js
export const migrateToBackend = async () => {
	const migrationOrder = [
		"organizations",
		"branches",
		"users",
		"product_categories",
		"products",
		"product_barcodes",
		"suppliers",
		"customers",
		"inventory",
		"stock_movements",
		"purchase_orders",
		"purchase_order_items",
		"goods_receipts",
		"goods_receipt_items",
		"supplier_invoices",
		"supplier_invoice_items",
		"supplier_accounts",
		"supplier_payments",
		"prescriptions",
		"prescription_items",
		"sales",
		"sale_items",
		"sale_payments",
		"returns",
		"return_items",
		"cash_sessions",
		"held_carts",
		"notifications",
		"audit_logs",
		"system_settings",
		"licenses",
	];

	for (const table of migrationOrder) {
		console.log(`Migrating ${table}...`);

		const records = await db[table].toArray();
		if (records.length === 0) continue;

		// Batch upload (100 at a time)
		for (let i = 0; i < records.length; i += 100) {
			const batch = records.slice(i, i + 100);
			await api.post(`/sync/import/${table}`, { records: batch });
		}

		console.log(`  Migrated ${records.length} records`);
	}

	// Mark migration complete
	localStorage.setItem("migration_complete", "true");
};
```

### 3.2 Migration UI

```jsx
// Show migration prompt on first run after update
const MigrationPrompt = () => {
	const [migrating, setMigrating] = useState(false);
	const [progress, setProgress] = useState("");

	const handleMigrate = async () => {
		setMigrating(true);
		try {
			await migrateToBackend();
			window.location.reload();
		} catch (error) {
			alert("Migration failed: " + error.message);
		}
		setMigrating(false);
	};

	return (
		<div>
			<h2>Database Upgrade Required</h2>
			<p>Your data needs to be migrated to the new backend.</p>
			<button onClick={handleMigrate} disabled={migrating}>
				{migrating ? "Migrating..." : "Start Migration"}
			</button>
		</div>
	);
};
```

### 3.3 Deliverables

- [ ] Migration script tested
- [ ] Backend import endpoint working
- [ ] Data integrity verified (counts match)
- [ ] Rollback procedure documented
- [ ] Migration flag prevents re-running

---

## Phase 4: Service Abstraction (Optional Refactor)

**Goal:** Clean up service layer IF needed. Skip if Phase 2 code is maintainable.

### 4.1 Only If Needed

If the modified services from Phase 2 are getting messy, NOW introduce a thin abstraction:

```javascript
// src/services/api/base.js
export const createApiService = (endpoint) => ({
	getAll: async (params) => {
		const response = await api.get(endpoint, { params });
		return response.data.data;
	},

	get: async (id) => {
		const response = await api.get(`${endpoint}/${id}`);
		return response.data.data;
	},

	create: async (data) => {
		const response = await api.post(endpoint, data);
		return response.data.data;
	},

	update: async (id, data) => {
		const response = await api.put(`${endpoint}/${id}`, data);
		return response.data.data;
	},

	delete: async (id) => {
		await api.delete(`${endpoint}/${id}`);
	},
});

// Usage in services:
const productsApi = createApiService("/products");
```

### 4.2 Deliverables

- [ ] Services cleaned up (if needed)
- [ ] No breaking changes to components
- [ ] Code review completed

---

## Phase 5: Multi-User Sync (Professional Tier)

**Goal:** Support multiple users on LAN with shared database.

### 5.1 Backend: Add Change Tracking

```sql
-- Add to all tables that need sync
ALTER TABLE products ADD COLUMN updated_at_seq BIGINT;
CREATE INDEX idx_products_seq ON products(updated_at_seq);

-- Trigger to auto-update sequence (MySQL example)
CREATE TRIGGER products_seq_update
BEFORE UPDATE ON products
FOR EACH ROW
SET NEW.updated_at_seq = UNIX_TIMESTAMP(NOW(6)) * 1000000;
```

### 5.2 Backend: Changes Endpoint

```javascript
// routes/sync.js
router.get("/changes", async (req, res) => {
	const { since } = req.query; // Timestamp in ms
	const { organization_id } = req.user;

	const tables = ["products", "inventory", "customers", "suppliers", "sales"];
	const changes = {};

	for (const table of tables) {
		changes[table] = await db(table)
			.where("organization_id", organization_id)
			.where("updated_at_seq", ">", since)
			.select("*");
	}

	res.json({
		success: true,
		data: changes,
		server_time: Date.now(),
	});
});
```

### 5.3 Frontend: Polling Service

```javascript
// src/services/sync/polling.js
let pollInterval = null;
let lastSyncTime = Date.now();

export const startPolling = () => {
	if (pollInterval) return;

	pollInterval = setInterval(async () => {
		try {
			const response = await api.get("/sync/changes", {
				params: { since: lastSyncTime },
			});

			const { data, server_time } = response.data;

			// Update local cache
			for (const [table, records] of Object.entries(data)) {
				if (records.length > 0) {
					await db[table].bulkPut(records);
				}
			}

			lastSyncTime = server_time;
		} catch (error) {
			console.warn("Sync poll failed:", error.message);
		}
	}, 30000); // 30 seconds
};

export const stopPolling = () => {
	if (pollInterval) {
		clearInterval(pollInterval);
		pollInterval = null;
	}
};
```

### 5.4 Deliverables

- [ ] Change tracking on backend
- [ ] Polling service on frontend
- [ ] Multi-user tested on LAN
- [ ] Last-write-wins confirmed working

---

## Phase 6: Enterprise Sync (Enterprise Tier Only)

**Goal:** Full offline support with conflict resolution.

### 6.1 Offline Queue

```javascript
// src/services/sync/queue.js
export const queueOfflineOperation = async (operation) => {
	await db.sync_queue.add({
		id: generateId(),
		entity_type: operation.entity_type,
		entity_id: operation.entity_id,
		operation: operation.type, // create, update, delete
		data: operation.data,
		status: "pending",
		retry_count: 0,
		created_at: new Date().toISOString(),
	});
};

export const processOfflineQueue = async () => {
	const pending = await db.sync_queue
		.where("status")
		.equals("pending")
		.toArray();

	for (const item of pending) {
		try {
			await db.sync_queue.update(item.id, { status: "syncing" });

			// Push to server
			await api.post("/sync/push", {
				entity_type: item.entity_type,
				entity_id: item.entity_id,
				operation: item.operation,
				data: item.data,
				client_timestamp: item.created_at,
			});

			// Success - remove from queue
			await db.sync_queue.delete(item.id);
		} catch (error) {
			// Failed - increment retry
			await db.sync_queue.update(item.id, {
				status: "pending",
				retry_count: item.retry_count + 1,
				error_message: error.message,
			});
		}
	}
};
```

### 6.2 Conflict Resolution (Simple)

```javascript
// Backend: /sync/push
router.post("/push", async (req, res) => {
	const { entity_type, entity_id, operation, data, client_timestamp } =
		req.body;

	// Check for conflict
	const existing = await db(entity_type).where("id", entity_id).first();

	if (existing && new Date(existing.updated_at) > new Date(client_timestamp)) {
		// Conflict detected - server wins by default
		return res.json({
			success: false,
			conflict: true,
			server_version: existing,
			message: "Server has newer version",
		});
	}

	// No conflict - apply change
	if (operation === "create") {
		await db(entity_type).insert(data);
	} else if (operation === "update") {
		await db(entity_type).where("id", entity_id).update(data);
	} else if (operation === "delete") {
		await db(entity_type).where("id", entity_id).update({ is_active: 0 });
	}

	res.json({ success: true });
});
```

### 6.3 WebSocket (Optional Enhancement)

```javascript
// Only for Enterprise tier real-time updates
const io = require("socket.io")(server);

io.on("connection", (socket) => {
	const { organization_id } = socket.user;
	socket.join(`org:${organization_id}`);
});

// Broadcast changes after any write
const broadcastChange = (organization_id, table, record) => {
	io.to(`org:${organization_id}`).emit("change", { table, record });
};
```

### 6.4 Deliverables

- [ ] Offline queue working
- [ ] Queue processes on reconnect
- [ ] Conflicts detected and resolved
- [ ] WebSocket updates (optional)
- [ ] Enterprise-only feature flag

---

# Summary

## What We're Building

| Phase | What Ships           | Risk Level |
| ----- | -------------------- | ---------- |
| 1     | Backend + SQLite     | Low        |
| 2     | Frontend → API       | Medium     |
| 3     | Data Migration       | Medium     |
| 4     | Code Cleanup         | Low        |
| 5     | Multi-User (Pro)     | Low        |
| 6     | Offline (Enterprise) | High       |

## What Stays The Same

1. **All 36 table names** - unchanged
2. **All column names** - unchanged
3. **All business logic** - unchanged
4. **React components** - unchanged
5. **User workflows** - unchanged

## Key Rules

1. **No premature abstractions** - add complexity only when needed
2. **Ship Basic/Standard first** - single-user is simpler
3. **Professional = polling** - no offline queue
4. **Enterprise = full sync** - queue + conflict resolution
5. **IndexedDB = cache only** - never authoritative after Phase 2

## Files Changed (Not Created)

- `src/services/*.js` - Modified to call API first
- `src/services/auth.js` - Backend auth
- `src/api/client.js` - New (small)

## Files Created

- `backend/` - New project (Phase 1)
- `src/services/sync/polling.js` - Phase 5 only
- `src/services/sync/queue.js` - Phase 6 only
