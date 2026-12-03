/**
 * What the PostgreSQL baseline (baseline.sql) covers. No imports: the
 * generator (scripts/postgres-baseline.js) and the backend both read it.
 */

// The last SQLite migration in the baseline. Migrations after it are written
// for both databases and run on both
export const BASELINE_LAST_MIGRATION = '046_add_supplier_return_packs.js';

// The baseline's name in PostgreSQL's knex_migrations
export const BASELINE_MIGRATION = '000_postgres_baseline';

// The rows the SQLite migrations write into database_info on a new database,
// dated when it is made: the baseline migration writes them at that moment
// (money stored as pesewas, migration 029; licence enforcement's start, 031)
export const DATABASE_INFO_KEYS = Object.freeze(['licence_enforcement_since', 'money_unit']);

// Tables whose newest-first lists break ties with SQLite's rowid: on
// PostgreSQL they get an identity column of that name, so the same SQL works
export const ROWID_TABLES = Object.freeze([
  'audit_logs',
  'customer_credits',
  'returns',
  'sale_items',
  'sales',
  'stock_movements',
]);
