/**
 * Migration: supplier returns with credit, and expenses (1.5.0)
 *
 * supplier_returns / supplier_return_items: stock sent back to a supplier
 * (SR-YYYY-NNNN per organization). Each line takes a batch's units out of
 * stock (a stock movement out / return) at an agreed unit cost; the total is
 * the credit the supplier owes the pharmacy. credit_applied is how much of
 * it has paid the supplier's invoices (supplier_payments rows with
 * payment_method 'credit_note' and credit_return_id).
 *
 * expenses: money the pharmacy spends other than on stock (EXP-YYYY-NNNN per
 * organization), by category. One paid in cash from the till also records a
 * pay-out there (cash_movement_id). Voided ones stay, marked voided.
 *
 * Money in whole pesewas (migration 029): the money columns get the guard
 * triggers. Document numbers are unique per organization for documents
 * created from now on (as migration 023 does), with the index names
 * initializeDatabase() checks at each start.
 */
const MONEY = {
  supplier_returns: ['total_credit', 'credit_applied'],
  supplier_return_items: ['unit_cost', 'line_total'],
  expenses: ['amount'],
};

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
  const stamp = new Date().toISOString();

  if (!(await knex.schema.hasTable('supplier_returns'))) {
    await knex.schema.createTable('supplier_returns', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('supplier_id', 36).notNullable();
      table.string('return_number').notNullable();
      // A local day (YYYY-MM-DD)
      table.date('return_date').notNullable();
      // The supplier's own credit note number, when they send one
      table.string('supplier_credit_note_number', 100);
      table.text('reason');
      table.text('notes');
      table.decimal('total_credit', 12, 2).notNullable();
      table.decimal('credit_applied', 12, 2).notNullable().defaultTo(0);
      table.string('created_by', 36).notNullable();
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index(['organization_id', 'supplier_id']);
      table.index(['organization_id', 'created_at']);
    });
  }
  await knex.raw(
    `CREATE UNIQUE INDEX IF NOT EXISTS supplier_returns_organization_id_return_number_unique ON supplier_returns (organization_id, return_number) WHERE created_at >= '${stamp}'`
  );

  if (!(await knex.schema.hasTable('supplier_return_items'))) {
    await knex.schema.createTable('supplier_return_items', (table) => {
      table.string('id', 36).primary();
      table.string('return_id', 36).notNullable();
      table.string('inventory_id', 36).notNullable();
      table.string('product_id', 36).notNullable();
      table.string('batch_number');
      table.decimal('quantity', 12, 2).notNullable();
      table.decimal('unit_cost', 12, 2).notNullable();
      table.decimal('line_total', 12, 2).notNullable();

      table.index('return_id');
    });
  }

  if (!(await knex.schema.hasColumn('supplier_payments', 'credit_return_id'))) {
    await knex.schema.alterTable('supplier_payments', (table) => {
      // payment_method 'credit_note': the supplier return whose credit paid it
      table.string('credit_return_id', 36);
    });
  }
  await knex.raw('CREATE INDEX IF NOT EXISTS supplier_payments_credit_return ON supplier_payments (credit_return_id)');

  if (!(await knex.schema.hasTable('expenses'))) {
    await knex.schema.createTable('expenses', (table) => {
      table.string('id', 36).primary();
      table.string('organization_id', 36).notNullable();
      table.string('branch_id', 36).notNullable();
      table.string('expense_number').notNullable();
      // A local day (YYYY-MM-DD)
      table.date('expense_date').notNullable();
      // constants/expenses.js
      table.string('category', 40).notNullable();
      table.string('description', 300).notNullable();
      table.string('payee', 200);
      table.decimal('amount', 12, 2).notNullable();
      table.string('payment_method', 40).notNullable();
      table.string('reference', 100);
      table.integer('paid_from_till').notNullable().defaultTo(0);
      table.string('cash_movement_id', 36);
      // recorded | voided
      table.string('status', 20).notNullable().defaultTo('recorded');
      table.text('void_reason');
      table.string('voided_by', 36);
      table.datetime('voided_at');
      table.string('created_by', 36).notNullable();
      table.datetime('created_at').notNullable();
      table.datetime('updated_at').notNullable();

      table.index(['organization_id', 'expense_date']);
      table.index(['organization_id', 'category']);
    });
  }
  await knex.raw(
    `CREATE UNIQUE INDEX IF NOT EXISTS expenses_organization_id_expense_number_unique ON expenses (organization_id, expense_number) WHERE created_at >= '${stamp}'`
  );

  for (const [table, columns] of Object.entries(MONEY)) {
    for (const statement of guardStatements(table, columns)) {
      await knex.raw(statement);
    }
  }
}

export async function down(knex) {
  for (const table of Object.keys(MONEY)) {
    await knex.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_insert`);
    await knex.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_update`);
  }
  await knex.schema.dropTableIfExists('expenses');
  await knex.raw('DROP INDEX IF EXISTS supplier_payments_credit_return');
  if (await knex.schema.hasColumn('supplier_payments', 'credit_return_id')) {
    await knex.schema.alterTable('supplier_payments', (table) => table.dropColumn('credit_return_id'));
  }
  await knex.schema.dropTableIfExists('supplier_return_items');
  await knex.schema.dropTableIfExists('supplier_returns');
}
