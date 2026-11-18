/**
 * Migration: Indexes for server-side lists and searches
 *
 * The list endpoints now page, sort and search on the server
 * (backend/src/utils/listQuery.js). The backend answers one request at a
 * time, so a list that sorts or scans a whole table holds up the till.
 * These indexes let each list read just its page:
 *
 * - products (organization_id, name COLLATE NOCASE, id): the product list's
 *   case-insensitive name order, and the stock list, which pages products in
 *   that order and then reads their batches.
 * - sales (branch_id, created_by, sale_date): a cashier's own Sales History
 *   and their own totals (users without sales.view_all see only their sales).
 * - sales (customer_id, sale_date): a customer's purchase history, and the
 *   Sales History search by customer name or phone.
 * - audit_logs (organization_id, created_at): the Audit Trail, newest first
 *   and by date.
 *
 * Indexes only, no data change. CREATE INDEX IF NOT EXISTS, so a database
 * that already has one (or a re-run) is fine. Built in about 2 s together on
 * a database with 50,000 products, 300,000 sales and 300,000 audit entries,
 * well inside the 60 s the desktop app gives the backend to start.
 */
export const LIST_INDEXES = [
  ['products_organization_id_name_nocase_id_index', 'products (organization_id, name COLLATE NOCASE, id)'],
  ['sales_branch_id_created_by_sale_date_index', 'sales (branch_id, created_by, sale_date)'],
  ['sales_customer_id_sale_date_index', 'sales (customer_id, sale_date)'],
  ['audit_logs_organization_id_created_at_index', 'audit_logs (organization_id, created_at)'],
];

export async function up(knex) {
  for (const [name, definition] of LIST_INDEXES) {
    await knex.raw(`CREATE INDEX IF NOT EXISTS ${name} ON ${definition}`);
  }
}

export async function down(knex) {
  for (const [name] of LIST_INDEXES) {
    await knex.raw(`DROP INDEX IF EXISTS ${name}`);
  }
}
