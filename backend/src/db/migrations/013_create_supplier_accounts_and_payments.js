/**
 * Migration: Create supplier_accounts and supplier_payments tables
 */
export function up(knex) {
  return knex.schema
    // Supplier accounts table (Accounts Payable ledger)
    .createTable('supplier_accounts', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('supplier_id', 36).notNullable();
      table.decimal('total_invoiced', 10, 2).defaultTo(0);
      table.decimal('total_paid', 10, 2).defaultTo(0);
      table.decimal('balance_due', 10, 2).defaultTo(0);
      table.date('last_invoice_date');
      table.date('last_payment_date');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('supplier_id');
    })

    // Supplier payments table
    .createTable('supplier_payments', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('supplier_id', 36).notNullable();
      table.string('invoice_id', 36).notNullable();
      table.string('payment_reference').notNullable();
      table.decimal('amount', 10, 2).notNullable();
      table.string('payment_method').notNullable(); // 'cash', 'bank_transfer', 'cheque', 'mobile_money', 'credit_note'
      table.date('payment_date').notNullable();
      table.string('reference_number');
      table.text('notes');
      table.string('created_by', 36).notNullable();
      table.datetime('created_at').notNullable();

      table.index('organization_id');
      table.index('branch_id');
      table.index('supplier_id');
      table.index('invoice_id');
      table.index('payment_date');
      table.index('payment_method');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('supplier_payments')
    .dropTableIfExists('supplier_accounts');
}
