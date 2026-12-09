/**
 * A new branch's PC joining from the cloud (roadmap section 8, phase 3 step
 * 5; owner's decision 2026-12-08).
 *
 * branch_codes: one row per code an administrator makes on the cloud's
 * Settings > Branches for one branch of their pharmacy, so that branch's PC
 * can join (services/branchJoin.js). A code is used once and runs out after
 * 24 hours (expires_at); a new code for the branch replaces any that hasn't
 * been used. Only the code's SHA-256 is kept: the code itself is shown once.
 * made_by: the user who made it. used_at and used_by_device are set while a
 * PC joins with it (cleared again if the join fails), device_row_id once the
 * PC has its device token (devices.id).
 */
export async function up(knex) {
  await knex.schema.createTable('branch_codes', (table) => {
    table.text('id').primary();
    table.text('code_hash').notNullable().unique({ indexName: 'branch_codes_code_hash_unique' });
    table.text('pharmacy_id').notNullable();
    table.text('branch_id').notNullable();
    table.text('made_by');
    table.text('created_at').notNullable();
    table.text('expires_at').notNullable();
    table.text('used_at');
    table.text('used_by_device');
    table.text('device_row_id');
    table.index(['pharmacy_id', 'branch_id'], 'branch_codes_branch');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('branch_codes');
}
