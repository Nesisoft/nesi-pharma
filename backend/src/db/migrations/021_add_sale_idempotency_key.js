/**
 * Migration: Add an idempotency key to sales
 *
 * The POS sends a random key with each checkout. When the same request
 * arrives twice (double click, retry after a timeout) POST /sales returns the
 * first sale instead of selling the items again.
 */
export function up(knex) {
  return knex.schema.alterTable('sales', table => {
    table.string('idempotency_key', 100);
    table.unique(['idempotency_key']);
  });
}

export function down(knex) {
  return knex.schema.alterTable('sales', table => {
    table.dropUnique(['idempotency_key']);
    table.dropColumn('idempotency_key');
  });
}
