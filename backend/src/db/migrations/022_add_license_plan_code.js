/**
 * Migration: Add the plan code to licenses
 *
 * The licence server has a legacy `tier` (BASIC/STANDARD/PROFESSIONAL/
 * ENTERPRISE) and the real plan `tierCode`, which differs for custom plans
 * created in the admin platform (e.g. GOLD_TIER, whose tier is BASIC). The
 * app stored only the tier, so a custom-plan licence looked like the free
 * plan. plan_code keeps the real plan; null for licences activated before.
 */
export function up(knex) {
  return knex.schema.alterTable('licenses', table => {
    table.string('plan_code', 100);
  });
}

export function down(knex) {
  return knex.schema.alterTable('licenses', table => {
    table.dropColumn('plan_code');
  });
}
