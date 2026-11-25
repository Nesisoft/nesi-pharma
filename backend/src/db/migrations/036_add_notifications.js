/**
 * Migration: notifications that work (1.5.0)
 *
 * Migration 014 made a notifications table, but the routes were stubs: nothing
 * was ever stored, the bell stayed empty and no alert was ever shown. Now:
 *
 * - notifications (014's table): what the bell and the Notifications page
 *   list, per user. The hourly check (services/alertCheck.js) writes one per
 *   kind of new problem (products out of stock, batches expiring, tills left
 *   open). Adds `link`, the app page it is about (e.g. /low-stock-alerts),
 *   and an index for a user's newest first. `read` is kept equal to
 *   read_at IS NOT NULL.
 * - alert_states: the problems a user has already been told about, one row
 *   per problem (alert_key, e.g. "stock:<branch>:<product>:out_of_stock")
 *   while it lasts. A problem that is fixed gets cleared_at, so if it comes
 *   back it is new again. At most one uncleared row per user and key.
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('notifications', 'link'))) {
    await knex.schema.alterTable('notifications', (table) => {
      table.string('link', 100);
    });
  }
  await knex.raw('CREATE INDEX IF NOT EXISTS notifications_user_created ON notifications (user_id, created_at)');

  if (!(await knex.schema.hasTable('alert_states'))) {
    await knex.schema.createTable('alert_states', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('user_id', 36).notNullable();
      table.string('alert_key', 200).notNullable();
      table.datetime('first_seen_at').notNullable();
      table.datetime('cleared_at');

      table.index(['user_id', 'cleared_at']);
    });
  }
  await knex.raw(
    'CREATE UNIQUE INDEX IF NOT EXISTS alert_states_one_open ON alert_states (user_id, alert_key) WHERE cleared_at IS NULL'
  );
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS alert_states_one_open');
  await knex.schema.dropTableIfExists('alert_states');
  await knex.raw('DROP INDEX IF EXISTS notifications_user_created');
  if (await knex.schema.hasColumn('notifications', 'link')) {
    await knex.schema.alterTable('notifications', (table) => {
      table.dropColumn('link');
    });
  }
}
