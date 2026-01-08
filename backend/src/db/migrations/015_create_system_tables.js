/**
 * Migration: Create audit_logs, system_settings, licenses, sync_queue, backup_history, backup_schedules tables
 */
export function up(knex) {
  return knex.schema
    // Audit logs table
    .createTable('audit_logs', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36);
      table.string('user_id', 36).notNullable();
      table.string('entity_type').notNullable();
      table.string('entity_id', 36);
      table.string('action').notNullable();
      table.text('description').notNullable();
      table.text('old_values'); // JSON string
      table.text('new_values'); // JSON string
      table.text('metadata'); // JSON string
      table.string('ip_address');
      table.string('user_agent');
      table.datetime('created_at').notNullable();

      table.index('organization_id');
      table.index('user_id');
      table.index('created_at');
      table.index('entity_type');
    })

    // System settings table
    .createTable('system_settings', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('setting_key').notNullable();
      table.text('setting_value').notNullable();
      table.string('setting_type'); // 'string', 'number', 'boolean', 'json'
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('setting_key');
      table.unique(['organization_id', 'setting_key']);
    })

    // Licenses table
    .createTable('licenses', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('license_key').notNullable();
      table.string('tier').notNullable(); // 'basic', 'standard', 'professional', 'enterprise'
      table.string('status').defaultTo('active'); // 'active', 'deactivated', 'replaced', 'revoked'
      table.integer('duration'); // days
      table.datetime('valid_from');
      table.datetime('activated_at');
      table.datetime('expires_at');
      table.datetime('deactivated_at');
      table.text('features'); // JSON string
      table.text('limits'); // JSON string
      table.string('activation_id');
      table.string('server_license_id');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('license_key');
      table.index('tier');
    })

    // Sync queue table
    .createTable('sync_queue', table => {
      table.string('id', 36).primary();
      table.string('status').defaultTo('pending'); // 'pending', 'processing', 'completed', 'failed'
      table.integer('priority').defaultTo(0);
      table.string('entity_type');
      table.string('entity_id', 36);
      table.string('operation'); // 'create', 'update', 'delete'
      table.text('data'); // JSON string
      table.text('error_message');
      table.integer('retry_count').defaultTo(0);
      table.datetime('created_at').notNullable();
      table.datetime('processed_at');

      table.index('status');
      table.index('priority');
      table.index('created_at');
    })

    // Backup history table
    .createTable('backup_history', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('backup_type').notNullable(); // 'local', 'google_drive', 'auto_local', 'auto_google_drive'
      table.string('status').notNullable(); // 'success', 'failed'
      table.string('filename');
      table.string('file_id'); // Google Drive file ID
      table.integer('file_size');
      table.integer('record_count');
      table.text('error_message');
      table.datetime('created_at').notNullable();

      table.index('organization_id');
      table.index('backup_type');
      table.index('status');
      table.index('created_at');
    })

    // Backup schedules table
    .createTable('backup_schedules', table => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('schedule_type').notNullable(); // 'hourly', 'daily', 'weekly'
      table.boolean('enabled').defaultTo(true);
      table.string('backup_destination').notNullable(); // 'local', 'google_drive'
      table.string('preferred_time'); // HH:MM
      table.integer('preferred_day'); // 0-6 for weekly
      table.datetime('last_run');
      table.datetime('next_run');
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index('organization_id');
      table.index('schedule_type');
      table.index('enabled');
      table.index('last_run');
      table.index('next_run');
    });
}

export function down(knex) {
  return knex.schema
    .dropTableIfExists('backup_schedules')
    .dropTableIfExists('backup_history')
    .dropTableIfExists('sync_queue')
    .dropTableIfExists('licenses')
    .dropTableIfExists('system_settings')
    .dropTableIfExists('audit_logs');
}
