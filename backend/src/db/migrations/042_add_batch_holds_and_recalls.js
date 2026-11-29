/**
 * Migration: batches on hold (quarantine) and recalls (1.5.0)
 *
 * inventory: hold_status ('quarantined' while held, else null), hold_reason,
 * held_by, held_at, recall_id (the recall that held it). A held batch is not
 * sellable: the till leaves it out and refuses it (services/batchHolds.js).
 *
 * recalls (RC-YYYY-NNNN per organization): a batch number of a product
 * recalled (owner's decision: held in every branch, with the list of who
 * bought it). status open | closed.
 */
export async function up(knex) {
  const columns = [
    ['hold_status', (t) => t.string('hold_status', 20)],
    ['hold_reason', (t) => t.text('hold_reason')],
    ['held_by', (t) => t.string('held_by', 36)],
    ['held_at', (t) => t.datetime('held_at')],
    ['recall_id', (t) => t.string('recall_id', 36)],
  ];
  for (const [column, build] of columns) {
    if (!(await knex.schema.hasColumn('inventory', column))) {
      await knex.schema.alterTable('inventory', (t) => build(t));
    }
  }
  await knex.raw('CREATE INDEX IF NOT EXISTS inventory_recall ON inventory (recall_id)');

  if (!(await knex.schema.hasTable('recalls'))) {
    await knex.schema.createTable('recalls', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('recall_number').notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number').notNullable();
      table.text('reason').notNullable();
      // fda | manufacturer | supplier | internal
      table.string('source', 20).notNullable();
      // The notice's own number (FDA alert, manufacturer letter)
      table.string('reference', 100);
      // open | closed
      table.string('status', 20).notNullable().defaultTo('open');
      table.string('created_by', 36).notNullable();
      table.string('closed_by', 36);
      table.datetime('closed_at');
      table.text('closing_notes');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index(['organization_id', 'created_at']);
      table.index(['organization_id', 'product_id', 'batch_number']);
    });
  }
  await knex.raw(
    `CREATE UNIQUE INDEX IF NOT EXISTS recalls_organization_id_recall_number_unique ON recalls (organization_id, recall_number) WHERE created_at >= '${new Date().toISOString()}'`
  );
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('recalls');
  await knex.raw('DROP INDEX IF EXISTS inventory_recall');
  for (const column of ['recall_id', 'held_at', 'held_by', 'hold_reason', 'hold_status']) {
    if (await knex.schema.hasColumn('inventory', column)) {
      await knex.schema.alterTable('inventory', (t) => t.dropColumn(column));
    }
  }
}
