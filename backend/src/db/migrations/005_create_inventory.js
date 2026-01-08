/**
 * Migration: Create inventory and stock_movements tables
 */
export function up(knex) {
  return knex.schema
    // Inventory table (stock by batch)
    .createTable('inventory', table => {
      table.string('id', 36).primary();
      table.string('branch_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number').notNullable();
      table.date('expiry_date');
      table.decimal('quantity_in_stock', 10, 2).notNullable();
      table.decimal('cost_price', 10, 2).notNullable();
      table.decimal('selling_price', 10, 2).notNullable();
      table.string('supplier_id', 36);
      table.date('date_received');
      table.string('invoice_number');
      table.string('grn_id', 36);
      table.integer('is_active').defaultTo(1);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('branch_id');
      table.index('product_id');
      table.index('batch_number');
      table.index('expiry_date');
      table.unique(['branch_id', 'product_id', 'batch_number']);
    })

    // Stock movements table (audit trail)
    .createTable('stock_movements', table => {
      table.string('id', 36).primary();
      table.string('branch_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number');
      table.string('movement_type').notNullable(); // 'in', 'out', 'adjustment', 'return'
      table.decimal('quantity', 10, 2).notNullable();
      table.decimal('previous_quantity', 10, 2);
      table.decimal('new_quantity', 10, 2);
      table.string('reference_type'); // 'sale', 'goods_receipt', 'adjustment', 'return'
      table.string('reference_id', 36);
      table.string('reference_number');
      table.text('reason');
      table.string('created_by', 36);
      table.datetime('created_at').notNullable();

      table.index('branch_id');
      table.index('product_id');
      table.index('created_at');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('stock_movements')
    .dropTableIfExists('inventory');
}
