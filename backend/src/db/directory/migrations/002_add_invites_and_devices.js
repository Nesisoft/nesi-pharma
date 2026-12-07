/**
 * Joining the cloud with an invite code (roadmap section 8, phase 3 step 2;
 * owner's decision 2026-12-07).
 *
 * invites: one row per invite Adurofie makes (the command line now, the admin
 * platform in phase 5). It is for one pharmacy code, which it keeps for that
 * pharmacy, is used once and runs out (expires_at). Only the code's SHA-256
 * is kept: the code itself is shown once, when it is made. used_at and
 * used_by_device are set while a PC joins with it (cleared again if the join
 * fails), pharmacy_id once the pharmacy is listed.
 *
 * devices: the PCs that sync with the cloud, each with its device token (only
 * its SHA-256 is kept), the PC's own device id, its name, and the branches it
 * writes for (a JSON array of branch ids: a branch's sales, stock and cash
 * are written in one place only, owner's decision 2026-12-07). The main PC
 * writes for every branch its data had when it joined. revoked_at: the token
 * no longer works.
 */
export async function up(knex) {
  await knex.schema.createTable('invites', (table) => {
    table.text('id').primary();
    table.text('code_hash').notNullable().unique({ indexName: 'invites_code_hash_unique' });
    table.text('pharmacy_code').notNullable();
    table.text('name');
    table.text('created_at').notNullable();
    table.text('expires_at').notNullable();
    table.text('used_at');
    table.text('used_by_device');
    table.text('pharmacy_id');
    table.index(['pharmacy_code'], 'invites_pharmacy_code');
  });
  await knex.schema.createTable('devices', (table) => {
    table.text('id').primary();
    table.text('pharmacy_id').notNullable();
    table.text('token_hash').notNullable().unique({ indexName: 'devices_token_hash_unique' });
    table.text('device_id').notNullable();
    table.text('name');
    table.text('branch_ids').notNullable().defaultTo('[]');
    table.text('created_at').notNullable();
    table.text('last_seen_at');
    table.text('revoked_at');
    table.index(['pharmacy_id'], 'devices_pharmacy');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('devices');
  await knex.schema.dropTableIfExists('invites');
}
