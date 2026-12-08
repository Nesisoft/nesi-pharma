/**
 * What syncs between a branch's PC and its pharmacy's database on the cloud,
 * and which way (cloud phase 3; owner's decisions of 2026-12-07, roadmap
 * section 8). Every table of the schema is listed here
 * (test/syncCapture.test.js), so a new table can't be left out.
 *
 * Writers:
 * - branch: a branch's own records, written in one place only: the branch's
 *   PC once it has one (the cloud keeps a copy for the owner's view), the
 *   cloud while it has none. They go up from the PC, never down to another
 *   branch's PC. `branchOf` says how a row's branch is found: its own
 *   branch_id, or its parent's. The audit log is here too: what each place
 *   did goes up, never down. Once a branch has a PC, the cloud refuses to
 *   change its records itself (step 4, the guard in sync/changeCapture.js),
 *   except those marked alsoOnCloud: entries the cloud adds of what was done
 *   there (its audit log, approvals, feedback), which never come down.
 * - anywhere: shared by every branch and changed at any of them, offline
 *   too (customers, suppliers, staff accounts): up from the PC that changed
 *   them and down to every other; when two places change the same row, the
 *   later change wins. Store credit is an insert-only ledger, so every branch
 *   sees a customer's whole balance.
 * - cloud: shared, and changed online only (products, pack sizes,
 *   categories, branches, recalls, the pharmacy's details and settings): a
 *   joined PC passes the change to the cloud first (services/cloudFirst.js),
 *   and it comes down to every PC.
 * - local: this database's own, never synced: sign-in sessions, the licence
 *   activation (each PC activates the pharmacy's key; its licence goes to the
 *   cloud with each sync), backups, the shop network's PCs, document counters
 *   (each branch numbers with its own code), alerts, a till's held sales,
 *   supplier balances (worked out again from every branch's invoices and
 *   payments on the cloud) and sync's own tables.
 *
 * Every synced table's rows are found by `key` (the primary key, ['id']
 * unless said). `localColumns` are never sent: a PC's own sign-in counters,
 * and PostgreSQL's own rowid (LOCAL_COLUMNS). `localKeys`: settings rows that
 * stay on each PC (the plan its own licence gives it).
 */

export const SYNC_WRITERS = Object.freeze({
  BRANCH: 'branch',
  ANYWHERE: 'anywhere',
  CLOUD: 'cloud',
  LOCAL: 'local',
});

const { BRANCH, ANYWHERE, CLOUD, LOCAL } = SYNC_WRITERS;

// A branch's record by its own column, or through its parent's
const ownBranch = { column: 'branch_id' };
const parent = (table, column) => ({ parent: table, column });

// Never sent, in any table: PostgreSQL's rowid numbers each database's rows
// for the newest-first lists (src/db/postgres/baselineInfo.js ROWID_TABLES)
export const LOCAL_COLUMNS = Object.freeze(['rowid']);

// Settings rows each PC keeps for itself: the plan its own licence gives it
// and the licence check's records (services/licenceCheck.js, freePlan.js),
// and how this database stores money (migration 029)
export const LOCAL_SETTING_KEYS = Object.freeze([
  'feature_config',
  'plan_features_applied',
  'licence_notice',
  'free_plan',
  'licence_enforcement_since',
  'licence_server_time',
  'money_unit',
]);

export const SYNC_TABLES = Object.freeze({
  alert_states: { writer: LOCAL },
  approvals: { writer: BRANCH, branchOf: ownBranch, alsoOnCloud: true },
  attachments: { writer: ANYWHERE },
  audit_logs: { writer: BRANCH, branchOf: ownBranch, alsoOnCloud: true },
  backup_history: { writer: LOCAL },
  backup_schedules: { writer: LOCAL },
  branch_pack_prices: { writer: BRANCH, branchOf: ownBranch, key: ['pack_id', 'branch_id'] },
  branches: { writer: CLOUD },
  cash_movements: { writer: BRANCH, branchOf: ownBranch },
  cash_sessions: { writer: BRANCH, branchOf: ownBranch },
  customer_credits: { writer: ANYWHERE },
  customers: { writer: ANYWHERE },
  database_info: { writer: LOCAL },
  document_counters: { writer: LOCAL },
  expenses: { writer: BRANCH, branchOf: ownBranch },
  feedback: { writer: BRANCH, branchOf: ownBranch, alsoOnCloud: true },
  goods_receipt_items: { writer: BRANCH, branchOf: parent('goods_receipts', 'grn_id') },
  goods_receipts: { writer: BRANCH, branchOf: ownBranch },
  held_carts: { writer: LOCAL },
  // Recall holds on a branch's batches are made by that branch: its PC, when
  // the recall reaches it (step 4, services/syncPull.js)
  inventory: { writer: BRANCH, branchOf: ownBranch },
  licenses: { writer: LOCAL },
  notifications: { writer: LOCAL },
  organizations: { writer: CLOUD },
  paired_devices: { writer: LOCAL },
  prescription_items: { writer: BRANCH, branchOf: parent('prescriptions', 'prescription_id') },
  prescriptions: { writer: BRANCH, branchOf: ownBranch },
  product_barcodes: { writer: CLOUD },
  product_categories: { writer: CLOUD },
  product_packs: { writer: CLOUD },
  products: { writer: CLOUD },
  purchase_order_items: { writer: BRANCH, branchOf: parent('purchase_orders', 'po_id') },
  purchase_orders: { writer: BRANCH, branchOf: ownBranch },
  recalls: { writer: CLOUD },
  return_items: { writer: BRANCH, branchOf: parent('returns', 'return_id') },
  returns: { writer: BRANCH, branchOf: ownBranch },
  sale_items: { writer: BRANCH, branchOf: parent('sales', 'sale_id') },
  sale_payments: { writer: BRANCH, branchOf: parent('sales', 'sale_id') },
  sales: { writer: BRANCH, branchOf: ownBranch },
  sessions: { writer: LOCAL },
  stock_movements: { writer: BRANCH, branchOf: ownBranch },
  stock_take_lines: { writer: BRANCH, branchOf: parent('stock_takes', 'stock_take_id') },
  stock_takes: { writer: BRANCH, branchOf: ownBranch },
  supplier_accounts: { writer: LOCAL },
  supplier_invoice_items: { writer: BRANCH, branchOf: parent('supplier_invoices', 'invoice_id') },
  supplier_invoices: { writer: BRANCH, branchOf: ownBranch },
  supplier_payments: { writer: BRANCH, branchOf: ownBranch },
  supplier_return_items: { writer: BRANCH, branchOf: parent('supplier_returns', 'return_id') },
  supplier_returns: { writer: BRANCH, branchOf: ownBranch },
  suppliers: { writer: ANYWHERE },
  // Tables of version 1.0 that nothing uses
  sync_log: { writer: LOCAL },
  sync_metadata: { writer: LOCAL },
  sync_queue: { writer: LOCAL },
  // Sync's own (migrations 050, 051)
  sync_devices: { writer: LOCAL },
  sync_outbox: { writer: LOCAL },
  sync_refusals: { writer: LOCAL },
  sync_state: { writer: LOCAL },
  system_settings: { writer: CLOUD, localKeys: { column: 'setting_key', values: LOCAL_SETTING_KEYS } },
  user_permissions: { writer: ANYWHERE },
  users: { writer: ANYWHERE, localColumns: ['failed_sign_ins', 'locked_until', 'last_login_at'] },
});

/** The tables whose changes are recorded (every writer but local), by name */
export function syncedTables() {
  return Object.keys(SYNC_TABLES).filter((table) => SYNC_TABLES[table].writer !== LOCAL);
}

/** A synced table's primary key columns */
export function keyColumns(table) {
  return SYNC_TABLES[table]?.key || ['id'];
}

/** Do this table's changes come down from the cloud to a PC? (shared ones only) */
export function comesDown(table) {
  const writer = SYNC_TABLES[table]?.writer;
  return writer === ANYWHERE || writer === CLOUD;
}

/** Is this column of the table never sent? */
export function isLocalColumn(table, column) {
  return LOCAL_COLUMNS.includes(column) || Boolean(SYNC_TABLES[table]?.localColumns?.includes(column));
}
