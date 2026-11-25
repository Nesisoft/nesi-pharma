/**
 * Migration: pay-ins and pay-outs at the till (1.5.0)
 *
 * cash_movements: cash put into a till's drawer or taken out of it for
 * reasons other than a sale or a refund (change brought in, a delivery or
 * supplies paid from the drawer). Each belongs to one open cash session,
 * with who recorded it and why. Cash-up counts them in the expected cash
 * (services/cashSessions.js).
 *
 * cash_sessions.pay_ins / pay_outs: the totals saved when a till is closed,
 * like cash_sales and cash_refunds (null for tills closed before 1.5.0).
 *
 * Money in whole pesewas (migration 029): the new columns get the guard
 * triggers, and cash_sessions' triggers are made again with its new columns
 * (CREATE TRIGGER IF NOT EXISTS at start-up would keep the old ones).
 */
const CASH_SESSION_MONEY_BEFORE = ['opening_balance', 'closing_balance', 'expected_balance', 'variance', 'cash_sales', 'cash_refunds'];
const CASH_SESSION_MONEY = [...CASH_SESSION_MONEY_BEFORE, 'pay_ins', 'pay_outs'];
const MOVEMENT_MONEY = ['amount'];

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

export async function up(knex) {
  if (!(await knex.schema.hasTable('cash_movements'))) {
    await knex.schema.createTable('cash_movements', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('cash_session_id', 36).notNullable();
      table.string('user_id', 36).notNullable();
      // 'in' (a pay-in) or 'out' (a pay-out)
      table.string('direction', 3).notNullable();
      // Whole pesewas, always above 0
      table.decimal('amount', 10, 2).notNullable();
      table.string('reason', 200).notNullable();
      table.datetime('created_at').notNullable();

      table.index('cash_session_id');
      table.index(['branch_id', 'created_at']);
    });
  }

  const hasPayIns = await knex.schema.hasColumn('cash_sessions', 'pay_ins');
  const hasPayOuts = await knex.schema.hasColumn('cash_sessions', 'pay_outs');
  if (!hasPayIns || !hasPayOuts) {
    await knex.schema.alterTable('cash_sessions', (table) => {
      if (!hasPayIns) table.decimal('pay_ins', 10, 2);
      if (!hasPayOuts) table.decimal('pay_outs', 10, 2);
    });
  }

  for (const statement of [...guardStatements('cash_movements', MOVEMENT_MONEY), ...guardStatements('cash_sessions', CASH_SESSION_MONEY)]) {
    await knex.raw(statement);
  }
}

export async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_cash_movements_insert');
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_cash_movements_update');
  await knex.schema.dropTableIfExists('cash_movements');
  for (const statement of guardStatements('cash_sessions', CASH_SESSION_MONEY_BEFORE).slice(0, 2)) {
    await knex.raw(statement);
  }
  const hasPayIns = await knex.schema.hasColumn('cash_sessions', 'pay_ins');
  const hasPayOuts = await knex.schema.hasColumn('cash_sessions', 'pay_outs');
  if (hasPayIns || hasPayOuts) {
    await knex.schema.alterTable('cash_sessions', (table) => {
      if (hasPayIns) table.dropColumn('pay_ins');
      if (hasPayOuts) table.dropColumn('pay_outs');
    });
  }
  for (const statement of guardStatements('cash_sessions', CASH_SESSION_MONEY_BEFORE).slice(2)) {
    await knex.raw(statement);
  }
}
