/**
 * Migration: sending a PC's changes to the cloud (cloud phase 3 step 3;
 * roadmap section 8)
 *
 * sync_state (migration 050) gets:
 * - join_id: a random id the PC writes when it joins the cloud, also kept in
 *   its cloud-link.json. Data restored from before the join has another (or
 *   none), so the PC knows it no longer matches the cloud.
 * - pushed_seq: the last outbox seq the cloud took from this PC, saved in the
 *   same transaction that removes those outbox rows. Data restored from an
 *   older backup has a smaller one than cloud-link.json.
 *
 * On the cloud (each pharmacy's database):
 * - sync_devices: per PC (its device id in the directory), the last seq of
 *   its changes the cloud took, so a batch sent twice is taken once, and how
 *   many of its changes were refused.
 * - sync_refusals: each change the cloud refused (not that PC's to make, or
 *   a value it can't hold), with the row as sent, for Adurofie support.
 *
 * Every table exists on both sides (the schemas match); the cloud's two are
 * empty on a PC. Written for both databases (after the PostgreSQL baseline).
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('sync_state', 'join_id'))) {
    await knex.schema.alterTable('sync_state', (table) => {
      table.text('join_id');
    });
  }
  if (!(await knex.schema.hasColumn('sync_state', 'pushed_seq'))) {
    await knex.schema.alterTable('sync_state', (table) => {
      table.bigInteger('pushed_seq').notNullable().defaultTo(0);
    });
  }
  if (!(await knex.schema.hasTable('sync_devices'))) {
    await knex.schema.createTable('sync_devices', (table) => {
      table.text('device_id').primary();
      table.bigInteger('last_seq').notNullable().defaultTo(0);
      table.bigInteger('refused_count').notNullable().defaultTo(0);
      table.text('last_push_at');
      table.text('updated_at').notNullable();
    });
  }
  if (!(await knex.schema.hasTable('sync_refusals'))) {
    await knex.schema.createTable('sync_refusals', (table) => {
      table.text('id').primary();
      table.text('device_id').notNullable();
      table.text('table_name').notNullable();
      table.text('row_key').notNullable();
      table.text('op').notNullable();
      table.text('reason').notNullable();
      table.text('message').notNullable();
      table.text('row_data');
      table.text('changed_at');
      table.text('received_at').notNullable();
      table.index(['device_id', 'received_at'], 'sync_refusals_device');
    });
  }
}

// The columns go with the databases' own DROP COLUMN: knex's on SQLite copies
// the table and renames it back, which the capture triggers (they read
// sync_state) refuse while they are there
export async function down(knex) {
  await knex.schema.dropTableIfExists('sync_refusals');
  await knex.schema.dropTableIfExists('sync_devices');
  for (const column of ['pushed_seq', 'join_id']) {
    if (await knex.schema.hasColumn('sync_state', column)) {
      await knex.raw(`ALTER TABLE "sync_state" DROP COLUMN "${column}"`);
    }
  }
}
