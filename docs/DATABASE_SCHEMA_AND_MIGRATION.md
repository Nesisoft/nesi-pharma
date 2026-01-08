# Database Schema and Migration Guide

## ⚠️ IMPORTANT CORRECTIONS (DO NOT IGNORE THESE)

These are small but critical security and integrity rules that must be followed.

---

## ❗ ISSUE 1: API must NOT accept organization_id from frontend

### ❌ Current Problem

In several places, the frontend sends organization context:

```javascript
api.post('/products', {
  organization_id: orgId,
  ...
});
```

**This is dangerous.**

### ✅ Correct Rule

- Organization & branch context must come **ONLY from JWT**
- Frontend must **NEVER** decide tenancy

### ✅ Fix

**Remove `organization_id` from request bodies** - Backend derives it from `req.user`

**Frontend:**
```javascript
api.post('/products', data);
```

**Backend:**
```javascript
const { organization_id, branch_id } = req.user;
```

### Why This Matters

This prevents:
- Cross-tenant data leaks
- License bypasses
- Malicious requests

---

## ❗ ISSUE 2: SQLite + Knex + Concurrency (Professional Tier)

SQLite is fine **only if**:
- WAL mode is enabled
- Single writer at a time
- LAN usage is light

### ✅ Mandatory Config for SQLite

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
```

### 🔴 Warning

For **Professional tier** with:
- 5–10 users
- High sales volume

👉 **MySQL on LAN is safer**

### Tier Recommendations

Your tier plan already allows database choice — document it clearly:

| Tier | Database | Use Case |
|------|----------|----------|
| Professional (SQLite) | SQLite with WAL | Small shops, low concurrency |
| Professional (MySQL) | MySQL on LAN | Busy shops, multiple concurrent users |

---

## ❗ ISSUE 3: updated_at_seq Triggers Must Be DB-Agnostic

### ❌ Problem

MySQL-specific triggers like:

```sql
UNIX_TIMESTAMP(NOW(6)) * 1000000
```

**SQLite does NOT support this.**

### ✅ Portable Solution

Use **application-level sequencing**:

```javascript
updated_at_seq = Date.now() * 1000 + randomMicroOffset
```

Set it:
- On every `INSERT`
- On every `UPDATE`
- **In backend code, not triggers**

### Compatibility

This works in:
- SQLite
- MySQL
- PostgreSQL (future)

---

## ❗ ISSUE 4: Migration Order

### ❌ Risk

Migrating inventory before validating products + branches can cause **orphaned stock**.

### ✅ Safer Exact Order (Final)

Run migrations in this exact order to preserve foreign key integrity and financial correctness:

```
1.  organizations
2.  branches
3.  users
4.  system_settings
5.  licenses

6.  product_categories
7.  products
8.  product_barcodes

9.  suppliers
10. supplier_accounts

11. customers

12. purchase_orders
13. purchase_order_items

14. goods_receipts
15. goods_receipt_items

16. supplier_invoices
17. supplier_invoice_items
18. supplier_payments

19. inventory
20. stock_movements

21. prescriptions
22. prescription_items

23. sales
24. sale_items
25. sale_payments

26. returns
27. return_items

28. cash_sessions
29. held_carts

30. notifications
31. audit_logs
32. reports
```

**Key principle:** Parent tables before child tables, reference data before transactional data.

---

## ❗ ISSUE 5: Audit Logs Duplication Risk

### ❌ Problem

In Phase 2 migration, if you do:

```javascript
await logAuditEvent(...)
```

But backend also logs automatically, you get **duplicate entries**.

### ✅ Rule

**Only backend writes audit logs after Phase 2**

Frontend audit logging should be:
- **Disabled**, OR
- Marked with `source = 'frontend_legacy'`

### Implementation

```javascript
// In frontend migration code (Phase 2)
// DO NOT call logAuditEvent() - backend handles this

// If you must log from frontend during migration, mark it:
await logAuditEvent({
  ...eventData,
  source: 'frontend_legacy'  // Allows filtering/deduplication
});
```

After Phase 2 completes:
- Remove all frontend audit logging calls
- Backend becomes single source of truth for audit trail

---

## Summary Checklist

Before going live, verify:

- [ ] No `organization_id` or `branch_id` in frontend API request bodies
- [ ] All tenant context derived from JWT in backend
- [ ] SQLite WAL mode enabled (if using SQLite)
- [ ] MySQL configured for high-concurrency shops
- [ ] `updated_at_seq` set in application code, not DB triggers
- [ ] Migrations run in correct dependency order
- [ ] Frontend audit logging disabled post-Phase 2
- [ ] No duplicate audit log entries
