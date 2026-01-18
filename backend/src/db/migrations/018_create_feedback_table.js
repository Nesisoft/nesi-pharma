/**
 * Migration: Create feedback table for support feedback submissions
 */
export function up(knex) {
  return knex.schema
    .createTable('feedback', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36);
      table.string('user_id', 36);
      table.string('email').notNullable();
      table.string('subject').notNullable();
      table.text('message').notNullable();
      table.string('status').defaultTo('pending'); // 'pending', 'reviewed', 'resolved', 'archived'
      table.text('admin_notes');
      table.string('reviewed_by', 36);
      table.datetime('reviewed_at');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('status');
      table.index('created_at');
    });
}

export function down(knex) {
  return knex.schema.dropTableIfExists('feedback');
}
