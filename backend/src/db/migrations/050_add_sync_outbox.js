/**
 * Migration: the sync outbox (cloud phase 3 step 1; roadmap section 8)
 *
 * sync_outbox: one row per change to a synced table (src/sync/syncTables.js),
 * written by triggers in the same transaction as the change, so a change is
 * never saved without its record (src/sync/changeCapture.js makes the
 * triggers again at each start). seq orders the changes and is never used
 * twice, even after rows are removed (AUTOINCREMENT on SQLite, an identity on
 * PostgreSQL): a PC sends its changes in that order, and the cloud's PCs read
 * its changes after the last seq they saw.
 * - row_key: the row's primary key, as a JSON array;
 * - op: upsert or delete (the row as it is then is read when it is sent);
 * - origin: on the cloud, the PC whose sync made the change (null for a
 *   change made on the cloud), so that PC isn't sent its own change back.
 *
 * sync_state: one row. capture = 1 records changes: off on a PC until it
 * joins the cloud, on in every pharmacy's database there. applying = 1 while
 * changes that came from elsewhere are saved.
 *
 * Written for both databases (after the PostgreSQL baseline).
 */
const TRIGGER_PREFIX = 'sync_capture_';

export async function up(knex) {
  if (!(await knex.schema.hasTable('sync_outbox'))) {
    await knex.schema.createTable('sync_outbox', (table) => {
      table.bigIncrements('seq');
      table.text('table_name').notNullable();
      table.text('row_key').notNullable();
      table.text('op').notNullable();
      table.text('origin');
      table.text('changed_at').notNullable();
      table.index(['table_name', 'row_key'], 'sync_outbox_row');
    });
  }
  if (!(await knex.schema.hasTable('sync_state'))) {
    await knex.schema.createTable('sync_state', (table) => {
      table.bigInteger('id').primary();
      table.bigInteger('capture').notNullable().defaultTo(0);
      table.bigInteger('applying').notNullable().defaultTo(0);
      table.text('updated_at').notNullable();
    });
    await knex('sync_state').insert({ id: 1, capture: 0, applying: 0, updated_at: new Date().toISOString() });
  }
}

// The triggers write to sync_outbox: they go first (a frozen copy of
// changeCapture.js dropChangeCapture)
export async function down(knex) {
  const client = knex.client.config.client;
  if (client === 'better-sqlite3' || client === 'sqlite3') {
    const names = await knex.raw(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '${TRIGGER_PREFIX}%'`);
    for (const { name } of names) await knex.raw(`DROP TRIGGER IF EXISTS "${name}"`);
  } else {
    const rows = await knex.raw(
      `SELECT t.tgname AS name, c.relname AS "table" FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       WHERE NOT t.tgisinternal AND t.tgname LIKE '${TRIGGER_PREFIX}%' AND c.relnamespace = current_schema()::regnamespace`
    );
    for (const row of rows) await knex.raw(`DROP TRIGGER IF EXISTS "${row.name}" ON "${row.table}"`);
    await knex.raw('DROP FUNCTION IF EXISTS sync_capture_change()');
  }
  await knex.schema.dropTableIfExists('sync_state');
  await knex.schema.dropTableIfExists('sync_outbox');
}
