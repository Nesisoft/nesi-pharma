/**
 * Migration: store credit (1.5.0)
 *
 * customer_credits: each customer's store credit, as a ledger in whole
 * pesewas. A refund given as store credit adds to it (amount above 0); a
 * sale paid with it takes from it (amount below 0). A customer's balance is
 * the sum of their rows (services/storeCredit.js). The credit belongs to the
 * customer in the whole organization, so any branch can take it.
 *
 * Before 1.5.0 a refund "as store credit" recorded no balance: those refunds
 * stay as they are (there are no customers' balances to carry over).
 *
 * Money in whole pesewas (migration 029): amount gets the guard triggers.
 */
const CREDIT_MONEY = ['amount'];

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
  if (!(await knex.schema.hasTable('customer_credits'))) {
    await knex.schema.createTable('customer_credits', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('customer_id', 36).notNullable();
      // Where it was given or spent
      table.string('branch_id', 36).notNullable();
      // Whole pesewas: above 0 added, below 0 spent
      table.decimal('amount', 10, 2).notNullable();
      // 'refund' (added by a refund) or 'sale' (spent on a sale)
      table.string('kind', 20).notNullable();
      table.string('sale_id', 36);
      table.string('return_id', 36);
      table.string('user_id', 36).notNullable();
      table.datetime('created_at').notNullable();

      table.index(['customer_id', 'created_at']);
      table.index('sale_id');
      table.index('return_id');
    });
  }

  for (const statement of guardStatements('customer_credits', CREDIT_MONEY)) {
    await knex.raw(statement);
  }
}

export async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_customer_credits_insert');
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_customer_credits_update');
  await knex.schema.dropTableIfExists('customer_credits');
}
