/**
 * Migration: Create cash_sessions, held_carts, and notifications tables
 */
export function up(knex) {
  return knex.schema
    // Cash sessions table
    .createTable('cash_sessions', table => {
      table.string('id', 36).primary();
      table.string('session_number').notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('user_id', 36).notNullable();
      table.decimal('opening_balance', 10, 2).notNullable();
      table.decimal('closing_balance', 10, 2);
      table.decimal('expected_balance', 10, 2);
      table.decimal('variance', 10, 2);
      table.decimal('cash_sales', 10, 2).defaultTo(0);
      table.decimal('cash_refunds', 10, 2).defaultTo(0);
      table.integer('transaction_count').defaultTo(0);
      table.integer('refund_count').defaultTo(0);
      table.string('status').defaultTo('open'); // 'open', 'closed'
      table.datetime('opened_at').notNullable();
      table.datetime('closed_at');
      table.text('opening_notes');
      table.text('closing_notes');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('branch_id');
      table.index('user_id');
      table.index('status');
      table.index('opened_at');
      table.index('closed_at');
    })

    // Held carts table
    .createTable('held_carts', table => {
      table.string('id', 36).primary();
      table.string('branch_id', 36).notNullable();
      table.string('created_by', 36).notNullable();
      table.string('label').notNullable();
      table.string('phone');
      table.text('items').notNullable(); // JSON string
      table.integer('item_count').notNullable();
      table.decimal('subtotal', 10, 2).notNullable();
      table.datetime('created_at').notNullable();

      table.index('branch_id');
      table.index('created_at');
      table.index('label');
    })

    // Notifications table
    .createTable('notifications', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('user_id', 36);
      table.string('type').notNullable();
      table.string('title');
      table.text('message').notNullable();
      table.text('data'); // JSON string
      table.boolean('read').defaultTo(false);
      table.datetime('read_at');
      table.datetime('created_at').notNullable();

      table.index('organization_id');
      table.index('user_id');
      table.index('type');
      table.index('created_at');
      table.index('read');
      table.index('read_at');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('notifications')
    .dropTableIfExists('held_carts')
    .dropTableIfExists('cash_sessions');
}
