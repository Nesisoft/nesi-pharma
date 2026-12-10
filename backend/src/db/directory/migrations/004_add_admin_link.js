/**
 * The admin platform's link to the cloud (roadmap section 8, phase 5 step 2;
 * owner's decisions 2026-12-10): the admin platform's server sends signed
 * commands (services/adminCommands.js, routes/cloudAdmin.js).
 *
 * pharmacies and invites: admin_pharmacy_id and licence_id are the admin
 * platform's pharmacy and the licence an invite was made for (null for those
 * made on the command line). A main PC joins only with that licence, and the
 * pharmacy it adds keeps both, so the admin platform finds its pharmacies on
 * the cloud. One pharmacy on the cloud per admin platform pharmacy (a unique
 * index). invites.made_by: who made it (the admin user's email).
 *
 * admin_commands: one row per signed command, written before it runs: its
 * once-only nonce (unique, so a command sent again is refused), the admin
 * user, what it asked and when it was signed, then the answer's status.
 */
export async function up(knex) {
  await knex.schema.alterTable('pharmacies', (table) => {
    table.text('admin_pharmacy_id');
    table.text('licence_id');
  });
  await knex.raw('CREATE UNIQUE INDEX pharmacies_admin_pharmacy_unique ON pharmacies (admin_pharmacy_id) WHERE admin_pharmacy_id IS NOT NULL');
  await knex.schema.alterTable('invites', (table) => {
    table.text('admin_pharmacy_id');
    table.text('licence_id');
    table.text('made_by');
  });
  await knex.schema.createTable('admin_commands', (table) => {
    table.text('id').primary();
    table.text('nonce').notNullable().unique({ indexName: 'admin_commands_nonce_unique' });
    table.text('key_id').notNullable();
    table.text('admin_user_id').notNullable();
    table.text('admin_email');
    table.text('method').notNullable();
    table.text('path').notNullable();
    table.text('signed_at').notNullable();
    table.text('received_at').notNullable();
    table.integer('status');
    table.index(['received_at'], 'admin_commands_received');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('admin_commands');
  await knex.schema.alterTable('invites', (table) => {
    table.dropColumn('made_by');
    table.dropColumn('licence_id');
    table.dropColumn('admin_pharmacy_id');
  });
  await knex.raw('DROP INDEX IF EXISTS pharmacies_admin_pharmacy_unique');
  await knex.schema.alterTable('pharmacies', (table) => {
    table.dropColumn('licence_id');
    table.dropColumn('admin_pharmacy_id');
  });
}
