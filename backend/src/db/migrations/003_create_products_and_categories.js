/**
 * Migration: Create product_categories, products, and product_barcodes tables
 */
export function up(knex) {
  return knex.schema
    // Product categories table
    .createTable('product_categories', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('name').notNullable();
      table.string('description');
      table.integer('is_active').defaultTo(1);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('name');
    })

    // Products table
    .createTable('products', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('category_id', 36);
      table.string('name').notNullable();
      table.string('generic_name');
      table.string('brand');
      table.string('barcode');
      table.text('description');
      table.string('dosage_form');
      table.string('strength');
      table.string('unit_of_measure');
      table.integer('reorder_level').defaultTo(10);
      table.boolean('requires_prescription').defaultTo(false);
      table.integer('is_active').defaultTo(1);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();
      table.datetime('deleted_at');

      table.index('organization_id');
      table.index('category_id');
      table.index('name');
      table.index('generic_name');
      table.index('barcode');
    })

    // Product barcodes table (multiple barcodes per product)
    .createTable('product_barcodes', table => {
      table.string('id', 36).primary();
      table.string('product_id', 36).notNullable();
      table.string('barcode').notNullable();
      table.integer('is_primary').defaultTo(0);
      table.datetime('created_at').notNullable();

      table.index('product_id');
      table.index('barcode');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('product_barcodes')
    .dropTableIfExists('products')
    .dropTableIfExists('product_categories');
}
