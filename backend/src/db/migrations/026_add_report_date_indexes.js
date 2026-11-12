/**
 * Migration: Indexes for report periods
 *
 * Reports count sales by sale date and refunds by return date for one branch
 * (backend/src/services/salesMetrics.js). With only the branch_id index,
 * every report query read every sale the branch ever made, and the backend
 * answers one request at a time, so a Reports page load on a busy pharmacy's
 * database held up the till for seconds (8 s with 240,000 sales). These
 * indexes let each query read just its period.
 *
 * CREATE INDEX IF NOT EXISTS: building them takes well under a second on a
 * large database, inside the 60 s the desktop app gives the backend to start.
 */
export async function up(knex) {
  await knex.raw('CREATE INDEX IF NOT EXISTS sales_branch_id_sale_date_index ON sales (branch_id, sale_date)');
  await knex.raw('CREATE INDEX IF NOT EXISTS returns_branch_id_return_date_index ON returns (branch_id, return_date)');
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS sales_branch_id_sale_date_index');
  await knex.raw('DROP INDEX IF EXISTS returns_branch_id_return_date_index');
}
