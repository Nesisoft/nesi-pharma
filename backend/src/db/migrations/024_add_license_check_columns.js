/**
 * Migration: Record the licence re-check on the licence row
 *
 * The backend asks the licence server about the active licence now and then
 * (src/services/licenceCheck.js). These columns keep what it found, for
 * Settings > License and the notice to admins. All nullable: rows from
 * earlier versions simply have never been checked.
 *
 * - last_checked_at: the last attempt, whatever came of it
 * - last_verified_at: the last time the server said the licence is valid
 * - check_status: the server's last answer (valid, revoked, suspended,
 *   expired, pharmacy_inactive, not_found); an attempt that could not reach
 *   the server leaves it as it was
 * - check_error: why the last attempt could not reach the server (null
 *   when it got an answer)
 */
export async function up(knex) {
  // Additive only, so it never fails on an installed database. Skip columns a
  // partly applied earlier run left behind.
  const columns = ['last_checked_at', 'last_verified_at', 'check_status', 'check_error'];
  const missing = [];
  for (const column of columns) {
    if (!(await knex.schema.hasColumn('licenses', column))) missing.push(column);
  }
  if (!missing.length) return;
  await knex.schema.alterTable('licenses', (table) => {
    if (missing.includes('last_checked_at')) table.datetime('last_checked_at');
    if (missing.includes('last_verified_at')) table.datetime('last_verified_at');
    if (missing.includes('check_status')) table.string('check_status', 30);
    if (missing.includes('check_error')) table.string('check_error', 255);
  });
}

export async function down(knex) {
  await knex.schema.alterTable('licenses', (table) => {
    table.dropColumn('last_checked_at');
    table.dropColumn('last_verified_at');
    table.dropColumn('check_status');
    table.dropColumn('check_error');
  });
}
