/**
 * Migration: Create prescriptions and prescription_items tables
 */
export function up(knex) {
  return knex.schema
    // Prescriptions table
    .createTable('prescriptions', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('prescription_number').notNullable();
      table.string('customer_id', 36);
      table.string('prescriber_name');
      table.string('prescriber_license');
      table.text('diagnosis');
      table.text('notes');
      table.datetime('created_at').notNullable();

      table.index('organization_id');
      table.index('branch_id');
      table.index('prescription_number');
      table.index('customer_id');
    })

    // Prescription items table
    .createTable('prescription_items', table => {
      table.string('id', 36).primary();
      table.string('prescription_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.decimal('quantity', 10, 2).notNullable();
      table.string('dosage');
      table.string('frequency');
      table.string('duration');
      table.text('notes');

      table.index('prescription_id');
      table.index('product_id');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('prescription_items')
    .dropTableIfExists('prescriptions');
}
