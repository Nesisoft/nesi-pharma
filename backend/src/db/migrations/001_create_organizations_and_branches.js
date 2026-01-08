/**
 * Migration: Create organizations and branches tables
 */
export function up(knex) {
  return knex.schema
    // Organizations table
    .createTable('organizations', table => {
      table.string('id', 36).primary();
      table.string('name').notNullable();
      table.string('email');
      table.string('phone');
      table.string('address');
      table.string('subscription_tier').defaultTo('basic');
      table.string('license_key');
      table.integer('is_active').defaultTo(1);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('name');
      table.index('subscription_tier');
    })

    // Branches table
    .createTable('branches', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('name').notNullable();
      table.string('address');
      table.string('phone');
      table.string('email');
      table.integer('is_active').defaultTo(1);
      table.integer('is_main').defaultTo(0);
      table.datetime('created_at').notNullable();

      table.index('organization_id');
      table.index('name');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('branches')
    .dropTableIfExists('organizations');
}
