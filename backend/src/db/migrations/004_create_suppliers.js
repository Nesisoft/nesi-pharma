/**
 * Migration: Create suppliers table
 */
export function up(knex) {
  return knex.schema
    .createTable('suppliers', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('name').notNullable();
      table.string('contact_person');
      table.string('phone');
      table.string('email');
      table.string('address');
      table.text('notes');
      table.string('payment_terms');
      table.integer('is_active').defaultTo(1);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('name');
    });
}

export function down(knex) {
  return knex.schema.dropTableIfExists('suppliers');
}
