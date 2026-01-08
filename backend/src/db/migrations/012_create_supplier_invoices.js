/**
 * Migration: Create supplier_invoices and supplier_invoice_items tables
 */
export function up(knex) {
  return knex.schema
    // Supplier invoices table (FINANCIAL - no stock impact)
    .createTable('supplier_invoices', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('invoice_number').notNullable();
      table.string('supplier_invoice_number');
      table.string('supplier_id', 36).notNullable();
      table.string('grn_id', 36);
      table.string('status').defaultTo('draft'); // 'draft', 'posted', 'partial', 'paid', 'cancelled', 'voided'
      table.date('invoice_date').notNullable();
      table.date('due_date');
      table.decimal('subtotal', 10, 2).notNullable();
      table.decimal('tax_amount', 10, 2).defaultTo(0);
      table.decimal('discount_amount', 10, 2).defaultTo(0);
      table.decimal('total_amount', 10, 2).notNullable();
      table.decimal('amount_paid', 10, 2).defaultTo(0);
      table.decimal('balance_due', 10, 2).notNullable();
      table.text('notes');
      table.string('created_by', 36).notNullable();
      table.datetime('posted_at');
      table.string('posted_by', 36);
      table.string('cancellation_reason');
      table.datetime('cancelled_at');
      table.string('cancelled_by', 36);
      table.string('void_reason');
      table.datetime('voided_at');
      table.string('voided_by', 36);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('branch_id');
      table.index('invoice_number');
      table.index('supplier_id');
      table.index('grn_id');
      table.index('status');
      table.index('invoice_date');
      table.index('due_date');
    })

    // Supplier invoice items table
    .createTable('supplier_invoice_items', table => {
      table.string('id', 36).primary();
      table.string('invoice_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('grn_item_id', 36);
      table.string('description');
      table.decimal('quantity', 10, 2).notNullable();
      table.decimal('unit_cost', 10, 2).notNullable();
      table.decimal('line_total', 10, 2).notNullable();
      table.datetime('created_at').notNullable();

      table.index('invoice_id');
      table.index('product_id');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('supplier_invoice_items')
    .dropTableIfExists('supplier_invoices');
}
