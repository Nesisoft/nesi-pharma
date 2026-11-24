/**
 * Migration: signed licences (1.4.0)
 *
 * licenses.licence_token: the licence the licence server signed for this PC
 * (services/licenceToken.js). Licences stored before 1.4.0 have none: they
 * count as the free plan until their first valid licence check brings one
 * (the owner's decision: no unsigned grace period).
 *
 * Column only, added if missing.
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('licenses', 'licence_token'))) {
    await knex.schema.alterTable('licenses', (table) => {
      table.text('licence_token');
    });
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('licenses', 'licence_token')) {
    await knex.schema.alterTable('licenses', (table) => {
      table.dropColumn('licence_token');
    });
  }
}
