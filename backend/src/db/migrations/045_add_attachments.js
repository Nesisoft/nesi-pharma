/**
 * Migration: attachments (1.5.0; owner's decisions)
 *
 * Photos and scans kept beside the database, not in it: each file is in the
 * data folder's attachments/ (services/attachments.js), named by the SHA-256
 * of its bytes, so it never changes and the same photo added twice is kept
 * once. They have a backup track of their own (services/backups.js): each
 * new file is copied, encrypted, to the extra folder, and a restore on
 * another PC brings back the files its database names.
 *
 * attachments: one row per photo or scan of a record (entity_type +
 * entity_id: a prescription's scanned pages, a product's photo, the
 * pharmacy's receipt logo), with its file (sha256 + file_ext), type, size
 * and the small preview made on the PC (thumb_sha256 + thumb_ext). Removing
 * one only marks it (removed_at, removed_by): its file stays, so an older
 * backup restored still finds it.
 */
export async function up(knex) {
  if (await knex.schema.hasTable('attachments')) return;
  await knex.schema.createTable('attachments', (table) => {
    table.string('id', 36).primary();
    table.string('organization_id', 36).notNullable();
    // prescription | product | organization
    table.string('entity_type', 30).notNullable();
    table.string('entity_id', 36).notNullable();
    // scan | photo | logo
    table.string('kind', 20).notNullable();
    table.string('sha256', 64).notNullable();
    table.string('file_ext', 10).notNullable();
    table.string('mime_type', 50).notNullable();
    table.integer('size_bytes').notNullable();
    table.string('thumb_sha256', 64);
    table.string('thumb_ext', 10);
    table.string('original_name', 200);
    table.string('created_by', 36);
    table.datetime('created_at').notNullable();
    table.datetime('removed_at');
    table.string('removed_by', 36);

    table.index(['entity_type', 'entity_id'], 'attachments_entity');
    table.index(['organization_id'], 'attachments_organization');
    table.index(['sha256'], 'attachments_sha256');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('attachments');
}
