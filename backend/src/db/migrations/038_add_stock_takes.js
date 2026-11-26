/**
 * Migration: stock takes (1.5.0)
 *
 * A stock take counts a branch's batches (all of them, or one category) and,
 * once approved, adjusts each counted batch to what was found, through
 * stock_movements (reference_type 'stock_take') like any other change.
 *
 * - stock_takes: one count, numbered ST-YYYY-NNNN per branch
 *   (DOCUMENT_TYPES.stock_take). status: counting -> submitted -> approved,
 *   or back to counting (reopened), or cancelled. blind: counters don't see
 *   the quantities the system expects while they count.
 * - stock_take_lines: one batch each, with the quantity expected when the
 *   count started, what was counted (null until counted), the reason for a
 *   difference, and what approval actually changed (applied_quantity).
 *
 * Quantities only (no money): values at cost are worked out when shown.
 *
 * Also two indexes on stock_movements for the Stock History page and its
 * check that each batch's history ends at its current quantity: a batch's
 * movements in order (branch, product, batch, time), and a branch's
 * movements newest first.
 */
export async function up(knex) {
  if (!(await knex.schema.hasTable('stock_takes'))) {
    await knex.schema.createTable('stock_takes', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('stock_take_number').notNullable();
      // counting | submitted | approved | cancelled
      table.string('status', 20).notNullable();
      table.integer('blind').notNullable().defaultTo(0);
      // The category counted, or null for every batch of the branch
      table.string('category_id', 36);
      table.text('notes');
      table.string('created_by', 36).notNullable();
      table.string('submitted_by', 36);
      table.datetime('submitted_at');
      // Who approved, reopened or cancelled it, when, and why
      table.string('decided_by', 36);
      table.datetime('decided_at');
      table.text('decision_notes');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index(['branch_id', 'created_at']);
      table.index(['branch_id', 'status']);
    });
  }
  // Numbers are unique per branch for stock takes created from now on
  // (as migration 023 does for the other documents)
  await knex.raw(
    `CREATE UNIQUE INDEX IF NOT EXISTS stock_takes_branch_id_stock_take_number_unique ON stock_takes (branch_id, stock_take_number) WHERE created_at >= '${new Date().toISOString()}'`
  );

  // At most one stock take open (counting or submitted) per branch
  await knex.raw(
    "CREATE UNIQUE INDEX IF NOT EXISTS stock_takes_one_open_per_branch ON stock_takes (branch_id) WHERE status IN ('counting', 'submitted')"
  );

  if (!(await knex.schema.hasTable('stock_take_lines'))) {
    await knex.schema.createTable('stock_take_lines', (table) => {
      table.string('id', 36).primary();
      table.string('stock_take_id', 36).notNullable();
      table.string('inventory_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number');
      table.decimal('expected_quantity', 12, 2).notNullable();
      table.decimal('counted_quantity', 12, 2);
      table.text('reason');
      table.string('counted_by', 36);
      table.datetime('counted_at');
      // What approval changed the batch by (it can be less than the
      // difference when the batch sold meanwhile and would go below 0)
      table.decimal('applied_quantity', 12, 2);

      table.index('stock_take_id');
      table.unique(['stock_take_id', 'inventory_id']);
    });
  }

  await knex.raw(
    'CREATE INDEX IF NOT EXISTS stock_movements_batch_history ON stock_movements (branch_id, product_id, batch_number, created_at)'
  );
  await knex.raw('CREATE INDEX IF NOT EXISTS stock_movements_branch_created ON stock_movements (branch_id, created_at)');
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS stock_movements_branch_created');
  await knex.raw('DROP INDEX IF EXISTS stock_movements_batch_history');
  await knex.schema.dropTableIfExists('stock_take_lines');
  await knex.raw('DROP INDEX IF EXISTS stock_takes_one_open_per_branch');
  await knex.raw('DROP INDEX IF EXISTS stock_takes_branch_id_stock_take_number_unique');
  await knex.schema.dropTableIfExists('stock_takes');
}
