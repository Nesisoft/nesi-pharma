/**
 * The cloud's directory of pharmacies (roadmap section 8: a database per
 * pharmacy). One row per pharmacy: its code (typed at the cloud's sign-in),
 * its organization's id in its own database, the name of that database on
 * the same server, and whether it may be used (active) or not (suspended).
 * Only the cloud server has this database (src/db/directory/directory.js);
 * the pharmacies' databases keep their own migrations.
 */
export async function up(knex) {
  await knex.schema.createTable('pharmacies', (table) => {
    table.text('id').primary();
    table.text('code').notNullable().unique({ indexName: 'pharmacies_code_unique' });
    table.text('name').notNullable();
    table.text('organization_id').notNullable();
    table.text('database_name').notNullable().unique({ indexName: 'pharmacies_database_name_unique' });
    table.text('status').notNullable().defaultTo('active');
    table.text('created_at').notNullable();
    table.text('updated_at').notNullable();
  });
  await knex.raw("ALTER TABLE pharmacies ADD CONSTRAINT pharmacies_status_check CHECK (status IN ('active', 'suspended'))");
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('pharmacies');
}
