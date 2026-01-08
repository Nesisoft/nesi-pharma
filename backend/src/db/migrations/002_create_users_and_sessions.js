/**
 * Migration: Create users, sessions, and user_permissions tables
 */
export function up(knex) {
  return knex.schema
    // Users table
    .createTable('users', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36);
      table.string('username').notNullable();
      table.string('email');
      table.string('password_hash').notNullable();
      table.string('full_name');
      table.string('phone');
      table.string('role').notNullable();
      table.integer('is_active').defaultTo(1);
      table.boolean('password_reset_required').defaultTo(false);
      table.datetime('password_reset_at');
      table.datetime('last_login_at');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('username');
      table.index('email');
      table.index('role');
    })

    // Sessions table
    .createTable('sessions', table => {
      table.string('id', 36).primary();
      table.string('user_id', 36).notNullable();
      table.string('token').notNullable();
      table.datetime('expires_at').notNullable();
      table.datetime('created_at').notNullable();

      table.index('user_id');
      table.index('token');
      table.index('expires_at');
    })

    // User permissions table
    .createTable('user_permissions', table => {
      table.string('id', 36).primary();
      table.string('user_id', 36).notNullable();
      table.string('permission').notNullable();
      table.boolean('granted').notNullable();

      table.index('user_id');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('user_permissions')
    .dropTableIfExists('sessions')
    .dropTableIfExists('users');
}
