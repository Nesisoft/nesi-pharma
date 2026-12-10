/**
 * Support's view of each PC (roadmap section 8, phase 5 step 3; owner's
 * decisions 2026-12-10).
 *
 * devices.stopped_code and stopped_at: a PC that stopped syncing says so
 * (DATA_RESTORED: its data was restored from a backup), when it stops and
 * every hour after, so the admin platform shows it; null once it syncs
 * again. devices.revoked_by: who stopped the token working (the admin
 * user's email when support freed the PC; null when a PC's own new join
 * replaced it).
 */
export async function up(knex) {
  await knex.schema.alterTable('devices', (table) => {
    table.text('stopped_code');
    table.text('stopped_at');
    table.text('revoked_by');
  });
}

export async function down(knex) {
  await knex.schema.alterTable('devices', (table) => {
    table.dropColumn('stopped_code');
    table.dropColumn('stopped_at');
    table.dropColumn('revoked_by');
  });
}
