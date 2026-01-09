/**
 * Migration: Add professional_mode field to organizations table
 *
 * This field determines how Professional tier operates:
 * - 'local': Single PC, SQLite, no caching
 * - 'online': LAN/Network, MySQL, with caching
 */
export function up(knex) {
  return knex.schema.alterTable('organizations', (table) => {
    table.string('professional_mode').defaultTo('local');
  });
}

export function down(knex) {
  return knex.schema.alterTable('organizations', (table) => {
    table.dropColumn('professional_mode');
  });
}
