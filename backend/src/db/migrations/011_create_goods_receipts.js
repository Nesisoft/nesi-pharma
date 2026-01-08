/**
 * Migration: Create goods_receipts and goods_receipt_items tables
 */
export function up(knex) {
  return knex.schema
    // Goods receipts table (REALITY - stock changes happen here)
    .createTable('goods_receipts', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('grn_number').notNullable();
      table.string('po_id', 36);
      table.string('supplier_id', 36).notNullable();
      table.string('status').defaultTo('draft'); // 'draft', 'posted', 'cancelled'
      table.date('received_date').notNullable();
      table.string('invoice_number');
      table.text('notes');
      table.decimal('total_received_cost', 10, 2).notNullable();
      table.string('received_by', 36).notNullable();
      table.datetime('posted_at');
      table.string('posted_by', 36);
      table.string('cancellation_reason');
      table.datetime('cancelled_at');
      table.string('cancelled_by', 36);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('branch_id');
      table.index('grn_number');
      table.index('po_id');
      table.index('supplier_id');
      table.index('status');
      table.index('received_date');
    })

    // Goods receipt items table
    .createTable('goods_receipt_items', table => {
      table.string('id', 36).primary();
      table.string('grn_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('po_item_id', 36);
      table.string('batch_number').notNullable();
      table.date('expiry_date');
      table.decimal('received_quantity', 10, 2).notNullable();
      table.decimal('unit_cost', 10, 2).notNullable();
      table.decimal('selling_price', 10, 2).notNullable();
      table.datetime('created_at').notNullable();

      table.index('grn_id');
      table.index('product_id');
      table.index('batch_number');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('goods_receipt_items')
    .dropTableIfExists('goods_receipts');
}
