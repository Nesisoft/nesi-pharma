/**
 * Migration: Create returns and return_items tables
 */
export function up(knex) {
  return knex.schema
    // Returns table
    .createTable('returns', table => {
      table.string('id', 36).primary();
      table.string('branch_id', 36).notNullable();
      table.string('sale_id', 36).notNullable();
      table.string('sale_number');
      table.string('return_number').notNullable();
      table.datetime('return_date').notNullable();
      table.decimal('total_refund_amount', 10, 2).notNullable();
      table.string('refund_reason').notNullable();
      table.string('refund_method').notNullable(); // 'cash', 'store_credit', 'original_method'
      table.text('notes');
      table.string('processed_by', 36).notNullable();
      table.datetime('created_at').notNullable();

      table.index('branch_id');
      table.index('sale_id');
      table.index('return_number');
      table.index('return_date');
      table.index('processed_by');
    })

    // Return items table
    .createTable('return_items', table => {
      table.string('id', 36).primary();
      table.string('return_id', 36).notNullable();
      table.string('sale_id', 36).notNullable();
      table.string('sale_item_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number');
      table.decimal('quantity_returned', 10, 2).notNullable();
      table.decimal('unit_price', 10, 2).notNullable();
      table.decimal('refund_amount', 10, 2).notNullable();
      table.boolean('restore_inventory').notNullable();
      table.datetime('created_at').notNullable();

      table.index('return_id');
      table.index('sale_id');
      table.index('sale_item_id');
      table.index('product_id');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('return_items')
    .dropTableIfExists('returns');
}
