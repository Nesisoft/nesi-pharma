/**
 * Migration: Create sales, sale_items, and sale_payments tables
 */
export function up(knex) {
  return knex.schema
    // Sales table
    .createTable('sales', table => {
      table.string('id', 36).primary();
      table.string('branch_id', 36).notNullable();
      table.string('sale_number').notNullable();
      table.datetime('sale_date').notNullable();
      table.string('customer_id', 36);
      table.string('prescription_id', 36);
      table.decimal('subtotal', 10, 2).notNullable();
      table.decimal('discount_amount', 10, 2).defaultTo(0);
      table.decimal('tax_amount', 10, 2).defaultTo(0);
      table.decimal('total_amount', 10, 2).notNullable();
      table.string('payment_method').notNullable();
      table.boolean('is_mixed_payment').defaultTo(false);
      table.decimal('amount_tendered', 10, 2);
      table.decimal('change_amount', 10, 2);
      table.string('status').defaultTo('completed'); // 'completed', 'partially_refunded', 'refunded'
      table.decimal('refund_total', 10, 2).defaultTo(0);
      table.decimal('net_amount', 10, 2);
      table.integer('net_item_count');
      table.string('created_by', 36).notNullable();
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('branch_id');
      table.index('sale_number');
      table.index('sale_date');
      table.index('created_by');
      table.index('status');
      table.index('prescription_id');
    })

    // Sale items table
    .createTable('sale_items', table => {
      table.string('id', 36).primary();
      table.string('sale_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number').notNullable();
      table.date('expiry_date');
      table.decimal('quantity', 10, 2).notNullable();
      table.decimal('cost_price', 10, 2);
      table.decimal('unit_price', 10, 2).notNullable();
      table.decimal('discount_amount', 10, 2).defaultTo(0);
      table.decimal('subtotal', 10, 2).notNullable();
      table.decimal('quantity_refunded', 10, 2).defaultTo(0);
      table.decimal('refunded_amount', 10, 2).defaultTo(0);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at');

      table.index('sale_id');
      table.index('product_id');
      table.index('batch_number');
    })

    // Sale payments table (for mixed payments)
    .createTable('sale_payments', table => {
      table.string('id', 36).primary();
      table.string('sale_id', 36).notNullable();
      table.string('payment_method').notNullable();
      table.decimal('amount', 10, 2).notNullable();
      table.string('reference');
      table.datetime('created_at').notNullable();

      table.index('sale_id');
      table.index('payment_method');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('sale_payments')
    .dropTableIfExists('sale_items')
    .dropTableIfExists('sales');
}
