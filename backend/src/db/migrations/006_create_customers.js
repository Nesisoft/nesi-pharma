/**
 * Migration: Create customers table
 */
export function up(knex) {
  return knex.schema
    .createTable('customers', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('full_name').notNullable();
      table.string('phone');
      table.string('email');
      table.string('address');
      table.date('date_of_birth');
      table.string('gender'); // 'male', 'female', 'other'
      table.text('notes');
      table.decimal('loyalty_points', 10, 2).defaultTo(0);
      table.decimal('total_purchases', 10, 2).defaultTo(0);
      table.integer('is_active').defaultTo(1);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('phone');
      table.index('full_name');
    });
}

export function down(knex) {
  return knex.schema.dropTableIfExists('customers');
}
