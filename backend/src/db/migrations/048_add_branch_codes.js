/**
 * Migration: a code per branch for its document numbers (SL-ACC-2026-0001;
 * constants/branchCodes.js, roadmap section 8)
 *
 * Optional: branches without one keep numbering as before (SL-2026-0001).
 * Different for each branch of a pharmacy (both databases let several
 * branches have none). Branches are never deleted, only switched off, so a
 * code is never given to a second branch.
 *
 * Written for both databases (after the PostgreSQL baseline): a text column
 * (test/postgresSchema.test.js).
 */
export async function up(knex) {
  if (await knex.schema.hasColumn('branches', 'code')) return;
  await knex.schema.alterTable('branches', (table) => {
    table.text('code');
    table.unique(['organization_id', 'code'], { indexName: 'branches_organization_id_code_unique' });
  });
}

export async function down(knex) {
  await knex.schema.alterTable('branches', (table) => {
    table.dropUnique(['organization_id', 'code'], 'branches_organization_id_code_unique');
  });
  await knex.schema.alterTable('branches', (table) => {
    table.dropColumn('code');
  });
}
