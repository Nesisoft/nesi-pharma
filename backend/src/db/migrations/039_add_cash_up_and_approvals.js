/**
 * Migration: cash-up controls and supervisor approvals (1.5.0)
 *
 * cash_sessions:
 * - closing_denominations: the notes and coins counted at closing, as JSON
 *   { id: pieces } (constants/denominations.js); null when only a total was
 *   entered.
 * - blind_count: 1 when its user closed it without seeing the expected cash.
 * - variance_reason: why the count was off, from whoever closed it.
 * - review_status: null (nothing to review), 'pending' (off by more than
 *   Settings' tolerance) or 'reviewed'; reviewed_by / reviewed_at /
 *   review_notes from the person who looked into it.
 *
 * approvals: a supervisor's approval, given at the till with their own
 * password, for one discount or refund up to `amount` (whole pesewas, with
 * the guard triggers), used once within a few minutes by the user who asked
 * for it (services/approvals.js).
 *
 * sales.discount_approved_by and returns.approved_by name who approved it.
 */
const APPROVAL_MONEY = ['amount'];

function guardStatements(table, columns) {
  const notWhole = columns
    .map((column) => `(NEW.${column} IS NOT NULL AND (typeof(NEW.${column}) NOT IN ('integer', 'real') OR NEW.${column} <> ROUND(NEW.${column})))`)
    .join(' OR ');
  const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
  return [
    `DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_insert`,
    `DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_update`,
    `CREATE TRIGGER money_whole_pesewas_${table}_insert BEFORE INSERT ON ${table} ${body}`,
    `CREATE TRIGGER money_whole_pesewas_${table}_update BEFORE UPDATE OF ${columns.join(', ')} ON ${table} ${body}`,
  ];
}

async function addColumn(knex, table, column, build) {
  if (!(await knex.schema.hasColumn(table, column))) {
    await knex.schema.alterTable(table, (t) => build(t));
  }
}

export async function up(knex) {
  await addColumn(knex, 'cash_sessions', 'closing_denominations', (t) => t.text('closing_denominations'));
  await addColumn(knex, 'cash_sessions', 'blind_count', (t) => t.integer('blind_count').notNullable().defaultTo(0));
  await addColumn(knex, 'cash_sessions', 'variance_reason', (t) => t.text('variance_reason'));
  await addColumn(knex, 'cash_sessions', 'review_status', (t) => t.string('review_status', 20));
  await addColumn(knex, 'cash_sessions', 'reviewed_by', (t) => t.string('reviewed_by', 36));
  await addColumn(knex, 'cash_sessions', 'reviewed_at', (t) => t.datetime('reviewed_at'));
  await addColumn(knex, 'cash_sessions', 'review_notes', (t) => t.text('review_notes'));
  await knex.raw('CREATE INDEX IF NOT EXISTS cash_sessions_branch_review ON cash_sessions (branch_id, review_status)');

  await addColumn(knex, 'sales', 'discount_approved_by', (t) => t.string('discount_approved_by', 36));
  await addColumn(knex, 'returns', 'approved_by', (t) => t.string('approved_by', 36));

  if (!(await knex.schema.hasTable('approvals'))) {
    await knex.schema.createTable('approvals', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36);
      // 'discount' | 'refund'
      table.string('action', 20).notNullable();
      // The most it allows, in whole pesewas
      table.decimal('amount', 12, 2).notNullable();
      table.string('requested_by', 36).notNullable();
      table.string('approved_by', 36).notNullable();
      table.text('note');
      table.datetime('created_at').notNullable();
      table.datetime('expires_at').notNullable();
      table.datetime('used_at');
      // The sale or return it was used for
      table.string('used_for', 36);

      table.index(['organization_id', 'created_at']);
    });
  }
  for (const statement of guardStatements('approvals', APPROVAL_MONEY)) {
    await knex.raw(statement);
  }
}

export async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_approvals_insert');
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_approvals_update');
  await knex.schema.dropTableIfExists('approvals');
  await knex.raw('DROP INDEX IF EXISTS cash_sessions_branch_review');
  for (const [table, columns] of [
    ['returns', ['approved_by']],
    ['sales', ['discount_approved_by']],
    ['cash_sessions', ['review_notes', 'reviewed_at', 'reviewed_by', 'review_status', 'variance_reason', 'blind_count', 'closing_denominations']],
  ]) {
    for (const column of columns) {
      if (await knex.schema.hasColumn(table, column)) {
        await knex.schema.alterTable(table, (t) => t.dropColumn(column));
      }
    }
  }
}
