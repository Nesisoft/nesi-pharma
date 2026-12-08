/**
 * Migration: fetching the cloud's changes on each PC (cloud phase 3 step 4;
 * roadmap section 8)
 *
 * - sync_outbox.tx: on the cloud (PostgreSQL), the id of the transaction
 *   that recorded the change (the capture trigger writes it). Several
 *   transactions save side by side there, so one can commit a lower seq
 *   after a higher one was read: the cloud hands a PC only changes of
 *   transactions that have all ended, in (tx, seq) order
 *   (services/syncPull.js). 0 on a PC and for the cloud's older rows.
 * - sync_state.pull_cursor: on a PC, how far it has the cloud's changes
 *   (the cloud's "tx:seq"; none yet: from the start), saved in the
 *   transaction that saves them.
 * - sync_devices.branch_ids: on the cloud, the branches each PC writes for
 *   (the directory's, kept here at join and with each sync), so the cloud
 *   refuses web changes to those branches' sales, stock and cash.
 * - recalls.release_on_close: closing the recall released the batches it
 *   held (1), so each branch's PC releases its own when the closed recall
 *   reaches it.
 *
 * Written for both databases (after the PostgreSQL baseline).
 */
import { pauseCapture } from '../../sync/changeCapture.js';

export async function up(knex) {
  if (!(await knex.schema.hasColumn('sync_outbox', 'tx'))) {
    await knex.schema.alterTable('sync_outbox', (table) => {
      table.bigInteger('tx').notNullable().defaultTo(0);
    });
  }
  await knex.raw('CREATE INDEX IF NOT EXISTS sync_outbox_tx_seq ON sync_outbox (tx, seq)');
  if (!(await knex.schema.hasColumn('sync_state', 'pull_cursor'))) {
    await knex.schema.alterTable('sync_state', (table) => {
      table.text('pull_cursor');
    });
  }
  if (!(await knex.schema.hasColumn('sync_devices', 'branch_ids'))) {
    await knex.schema.alterTable('sync_devices', (table) => {
      table.text('branch_ids').notNullable().defaultTo('[]');
    });
  }
  if (!(await knex.schema.hasColumn('recalls', 'release_on_close'))) {
    await knex.schema.alterTable('recalls', (table) => {
      table.bigInteger('release_on_close').notNullable().defaultTo(0);
    });
  }
}

// The databases' own DROP COLUMN (see migration 051): knex's on SQLite copies
// the table, which the capture triggers refuse while they are there. The
// triggers go first: recalls' lists release_on_close (they are made again at
// the next start, as after any migration)
export async function down(knex) {
  await pauseCapture(knex);
  await knex.raw('DROP INDEX IF EXISTS sync_outbox_tx_seq');
  for (const [table, column] of [
    ['recalls', 'release_on_close'],
    ['sync_devices', 'branch_ids'],
    ['sync_state', 'pull_cursor'],
    ['sync_outbox', 'tx'],
  ]) {
    if (await knex.schema.hasColumn(table, column)) {
      await knex.raw(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
    }
  }
}
