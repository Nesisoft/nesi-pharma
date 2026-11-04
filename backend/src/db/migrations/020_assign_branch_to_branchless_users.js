/**
 * Migration: Give users without a branch their organization's main branch
 *
 * Users created on the Users page used to be saved with branch_id = NULL,
 * which left them unable to use POS, the dashboard or cash sessions.
 * New users now default to the main branch; this fixes existing ones.
 */
export async function up(knex) {
  const users = await knex('users').whereNull('branch_id').select('id', 'organization_id');

  for (const user of users) {
    const mainBranch = await knex('branches')
      .where('organization_id', user.organization_id)
      .orderBy('is_main', 'desc')
      .orderBy('created_at', 'asc')
      .first();

    if (mainBranch) {
      await knex('users').where('id', user.id).update({ branch_id: mainBranch.id });
    }
  }
}

export function down() {
  // Nothing to undo: a NULL branch was never a valid state
}
