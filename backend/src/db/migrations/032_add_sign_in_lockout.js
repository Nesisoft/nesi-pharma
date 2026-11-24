/**
 * Migration: sign-in lockout and the first-sign-in password change (1.4.0)
 *
 * - users.failed_sign_ins: wrong passwords in a row since the last good
 *   sign-in; users.locked_until: no sign-in for this user until then
 *   (services/signInLockout.js). On the user row, so closing and reopening
 *   the app doesn't give someone guessing passwords a fresh start.
 * - Every user created on the Users page was saved with
 *   password_reset_required, but the app never asked them to change it (it
 *   looked for true, and SQLite gives back 1). From 1.4.0 it does. Users who
 *   have already signed in have been using their password all along: they
 *   are not suddenly asked for a new one on the day of the update. Users who
 *   never signed in still are, as the administrator was told.
 * - Changing a user's password through PUT /users/:id wrote the new
 *   password hash into the audit entry. The audit trail is readable by more
 *   people than the users table, so the hash is taken out of those entries.
 *
 * Columns added only if missing.
 */
export async function up(knex) {
  const hasFailures = await knex.schema.hasColumn('users', 'failed_sign_ins');
  const hasLock = await knex.schema.hasColumn('users', 'locked_until');
  if (!hasFailures || !hasLock) {
    await knex.schema.alterTable('users', (table) => {
      if (!hasFailures) table.integer('failed_sign_ins').notNullable().defaultTo(0);
      if (!hasLock) table.datetime('locked_until');
    });
  }

  await knex('users')
    .whereNotNull('last_login_at')
    .where('password_reset_required', 1)
    .update({ password_reset_required: 0 });

  if (await knex.schema.hasTable('audit_logs')) {
    const leaked = await knex('audit_logs')
      .where('entity_type', 'user')
      .where('new_values', 'like', '%password_hash%')
      .select('id', 'new_values');
    for (const entry of leaked) {
      let values;
      try {
        values = JSON.parse(entry.new_values);
      } catch {
        values = null;
      }
      const cleaned = values && typeof values === 'object' && !Array.isArray(values)
        ? JSON.stringify({ ...values, password_hash: undefined })
        : null;
      await knex('audit_logs').where('id', entry.id).update({ new_values: cleaned });
    }
  }
}

export async function down(knex) {
  const hasFailures = await knex.schema.hasColumn('users', 'failed_sign_ins');
  const hasLock = await knex.schema.hasColumn('users', 'locked_until');
  if (hasFailures || hasLock) {
    await knex.schema.alterTable('users', (table) => {
      if (hasFailures) table.dropColumn('failed_sign_ins');
      if (hasLock) table.dropColumn('locked_until');
    });
  }
}
