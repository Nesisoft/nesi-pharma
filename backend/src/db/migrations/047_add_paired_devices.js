/**
 * Migration: the PCs paired with this one over the shop network (LAN, the
 * multiPc plan feature; roadmap section 8)
 *
 * The main PC's app serves the other PCs of the pharmacy. Each PC pairs once
 * with a code shown on the main PC (services/networkPairing.js) and then
 * sends its own device token with every request: only the token's SHA-256 is
 * kept (token_hash). certificate_fingerprint is the main PC's certificate the
 * PC paired with (services/networkCertificate.js): a new certificate means
 * pairing again. Removing a PC only marks it (revoked_at, revoked_by).
 *
 * Written for both databases (after the PostgreSQL baseline): text columns
 * only, as PostgreSQL keeps SQLite's text dates (test/postgresSchema.test.js).
 */
export async function up(knex) {
  if (await knex.schema.hasTable('paired_devices')) return;
  await knex.schema.createTable('paired_devices', (table) => {
    table.text('id').primary();
    table.text('organization_id').notNullable();
    table.text('name').notNullable();
    table.text('token_hash').notNullable();
    table.text('certificate_fingerprint').notNullable();
    table.text('paired_by');
    table.text('paired_at').notNullable();
    table.text('last_seen_at');
    table.text('last_seen_address');
    table.text('app_version');
    table.text('revoked_at');
    table.text('revoked_by');

    table.unique(['token_hash'], { indexName: 'paired_devices_token_hash' });
    table.index(['organization_id'], 'paired_devices_organization');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('paired_devices');
}
