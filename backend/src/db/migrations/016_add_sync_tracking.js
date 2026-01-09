/**
 * Migration: Add Sync Tracking
 * Phase 5: Multi-User Sync (Professional Tier)
 *
 * Adds sync_version column to key tables for change tracking.
 * This enables efficient polling for multi-user scenarios.
 */

export function up(knex) {
  const tablesToTrack = [
    'products',
    'product_categories',
    'inventory',
    'customers',
    'suppliers',
    'sales',
    'sale_items',
    'purchase_orders',
    'purchase_order_items',
    'goods_receipts',
    'goods_receipt_items',
    'supplier_invoices',
    'supplier_payments',
    'returns',
    'return_items',
    'prescriptions',
    'cash_sessions',
    'held_carts',
    'users',
    'branches',
  ];

  return Promise.all(
    tablesToTrack.map(async (table) => {
      const hasColumn = await knex.schema.hasColumn(table, 'sync_version');
      if (!hasColumn) {
        return knex.schema.alterTable(table, (t) => {
          t.bigInteger('sync_version').defaultTo(0).index();
        });
      }
    })
  ).then(() => {
    // Create sync_metadata table for tracking sync state
    return knex.schema.createTable('sync_metadata', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable().index();
      table.string('table_name', 100).notNullable();
      table.bigInteger('last_sync_version').defaultTo(0);
      table.datetime('last_sync_at');
      table.string('client_id', 100);
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.unique(['organization_id', 'table_name', 'client_id']);
    });
  }).then(() => {
    // Create sync_log table for tracking changes
    return knex.schema.createTable('sync_log', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable().index();
      table.string('table_name', 100).notNullable().index();
      table.string('record_id', 36).notNullable();
      table.string('operation', 20).notNullable(); // insert, update, delete
      table.bigInteger('sync_version').notNullable().index();
      table.text('changed_fields'); // JSON of changed field names
      table.string('changed_by', 36); // user_id
      table.datetime('created_at').notNullable();

      table.index(['organization_id', 'sync_version']);
      table.index(['table_name', 'sync_version']);
    });
  });
}

export function down(knex) {
  const tablesToTrack = [
    'products',
    'product_categories',
    'inventory',
    'customers',
    'suppliers',
    'sales',
    'sale_items',
    'purchase_orders',
    'purchase_order_items',
    'goods_receipts',
    'goods_receipt_items',
    'supplier_invoices',
    'supplier_payments',
    'returns',
    'return_items',
    'prescriptions',
    'cash_sessions',
    'held_carts',
    'users',
    'branches',
  ];

  return knex.schema.dropTableIfExists('sync_log')
    .then(() => knex.schema.dropTableIfExists('sync_metadata'))
    .then(() => {
      return Promise.all(
        tablesToTrack.map(async (table) => {
          const hasColumn = await knex.schema.hasColumn(table, 'sync_version');
          if (hasColumn) {
            return knex.schema.alterTable(table, (t) => {
              t.dropColumn('sync_version');
            });
          }
        })
      );
    });
}
