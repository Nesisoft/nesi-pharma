/**
 * Migration: Add is_deletable column to users table
 *
 * This column prevents the first admin user from being deleted.
 * By default, users are deletable (1). The first admin created
 * during setup will have is_deletable = 0.
 */
export function up(knex) {
  return knex.schema.alterTable('users', table => {
    table.integer('is_deletable').defaultTo(1);
  });
}

export function down(knex) {
  return knex.schema.alterTable('users', table => {
    table.dropColumn('is_deletable');
  });
}
