/**
 * Migration: Create purchase_orders and purchase_order_items tables
 */
export function up(knex) {
  return knex.schema
    // Purchase orders table (INTENT/PLANNING - no stock impact)
    .createTable('purchase_orders', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('po_number').notNullable();
      table.string('supplier_id', 36).notNullable();
      table.string('status').defaultTo('draft'); // 'draft', 'approved', 'sent', 'partial', 'received', 'closed', 'cancelled'
      table.date('expected_date');
      table.decimal('total_estimated_cost', 10, 2).notNullable();
      table.text('notes');
      table.string('created_by', 36).notNullable();
      table.string('approved_by', 36);
      table.datetime('approved_at');
      table.datetime('sent_at');
      table.string('cancellation_reason');
      table.datetime('cancelled_at');
      table.string('cancelled_by', 36);
      table.datetime('closed_at');
      table.string('closed_by', 36);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('branch_id');
      table.index('po_number');
      table.index('supplier_id');
      table.index('status');
      table.index('created_at');
      table.index('expected_date');
    })

    // Purchase order items table
    .createTable('purchase_order_items', table => {
      table.string('id', 36).primary();
      table.string('po_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.decimal('expected_quantity', 10, 2).notNullable();
      table.decimal('received_quantity', 10, 2).defaultTo(0);
      table.decimal('unit_cost', 10, 2).notNullable();
      table.string('status').defaultTo('pending'); // 'pending', 'partial', 'received'
      table.datetime('created_at').notNullable();

      table.index('po_id');
      table.index('product_id');
      table.index('status');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('purchase_order_items')
    .dropTableIfExists('purchase_orders');
}
