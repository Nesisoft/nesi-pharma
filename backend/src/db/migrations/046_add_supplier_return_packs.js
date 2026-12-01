/**
 * Migration: returns to suppliers in packs (owner's decisions, 2026-12-01)
 *
 * supplier_return_items keep which pack a line counts (pack_id, null for
 * the product's smallest unit) and, as it was then, its name and size
 * (pack_name, pack_size; 1 for the smallest unit), like the purchasing lines
 * since migration 044: quantity and unit_cost are per pack, and the return
 * takes quantity x pack_size out of stock.
 */
async function addColumn(knex, table, column, build) {
  if (!(await knex.schema.hasColumn(table, column))) {
    await knex.schema.alterTable(table, (t) => build(t));
  }
}

export async function up(knex) {
  await addColumn(knex, 'supplier_return_items', 'pack_id', (t) => t.string('pack_id', 36));
  await addColumn(knex, 'supplier_return_items', 'pack_name', (t) => t.string('pack_name', 50));
  await addColumn(knex, 'supplier_return_items', 'pack_size', (t) => t.integer('pack_size').notNullable().defaultTo(1));
}

export async function down(knex) {
  for (const column of ['pack_size', 'pack_name', 'pack_id']) {
    if (await knex.schema.hasColumn('supplier_return_items', column)) {
      await knex.schema.alterTable('supplier_return_items', (t) => t.dropColumn(column));
    }
  }
}
