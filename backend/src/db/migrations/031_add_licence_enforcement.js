/**
 * Migration: licence enforcement (1.3.0)
 *
 * Until now a licence the server refused (revoked, suspended, expired, the
 * pharmacy's account not active) was only a warning. From 1.3.0 a PC whose
 * licence is refused for long enough goes over to the free plan
 * (services/licenceCheck.js decides when). What it needs on the licence row:
 *
 * - rejected_since, last_rejected_at, rejection_count, rejection_kind: the
 *   refusals since the last valid answer, dated by the licence server's
 *   clock (a wrong PC clock can't bring a downgrade forward);
 * - unreachable_since, unreachable_count: checks in a row that got no answer
 *   at all, for the offline expiry rule;
 * - enforced_at, enforcement_reason: when the PC went over to the free plan,
 *   and why;
 * - features_before_enforcement: the pharmacy's feature switches before
 *   that, put back when the licence is valid again.
 *
 * And database_info 'licence_enforcement_since': when this version started
 * enforcing, written once. Offline expiry counts from it, so a licence that
 * expired long ago on a PC that couldn't reach the server is not downgraded
 * on the day of the update. Refusals recorded before (check_status) are not
 * counted: enforcement starts afresh.
 *
 * Columns only, nullable (rejection_count and unreachable_count default 0),
 * each added only if missing.
 */
const COLUMNS = [
  ['rejected_since', (table) => table.datetime('rejected_since')],
  ['last_rejected_at', (table) => table.datetime('last_rejected_at')],
  ['rejection_count', (table) => table.integer('rejection_count').defaultTo(0)],
  ['rejection_kind', (table) => table.string('rejection_kind', 30)],
  ['unreachable_since', (table) => table.datetime('unreachable_since')],
  ['unreachable_count', (table) => table.integer('unreachable_count').defaultTo(0)],
  ['enforced_at', (table) => table.datetime('enforced_at')],
  ['enforcement_reason', (table) => table.string('enforcement_reason', 30)],
  ['features_before_enforcement', (table) => table.text('features_before_enforcement')],
];

export const ENFORCEMENT_SINCE_KEY = 'licence_enforcement_since';

export async function up(knex) {
  const missing = [];
  for (const [name] of COLUMNS) {
    if (!(await knex.schema.hasColumn('licenses', name))) missing.push(name);
  }
  if (missing.length) {
    await knex.schema.alterTable('licenses', (table) => {
      for (const [name, add] of COLUMNS) if (missing.includes(name)) add(table);
    });
  }

  if (!(await knex.schema.hasTable('database_info'))) {
    await knex.schema.createTable('database_info', (table) => {
      table.string('key', 100).primary();
      table.text('value');
      table.string('updated_at');
    });
  }
  const at = new Date().toISOString();
  await knex('database_info').insert({ key: ENFORCEMENT_SINCE_KEY, value: at, updated_at: at }).onConflict('key').ignore();
}

export async function down(knex) {
  const present = [];
  for (const [name] of COLUMNS) {
    if (await knex.schema.hasColumn('licenses', name)) present.push(name);
  }
  if (present.length) {
    await knex.schema.alterTable('licenses', (table) => {
      for (const name of present) table.dropColumn(name);
    });
  }
  if (await knex.schema.hasTable('database_info')) {
    await knex('database_info').where('key', ENFORCEMENT_SINCE_KEY).delete();
  }
}
