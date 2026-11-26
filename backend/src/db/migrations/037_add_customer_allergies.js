/**
 * Migration: customers' allergies and medical conditions (1.5.0)
 *
 * The Customers page has asked for allergies and medical conditions since
 * the start, but the customers table had no columns for them, so the server
 * dropped what was typed. Free text as the pharmacy writes it ("Penicillin -
 * rash"); the till shows the allergies when the customer is chosen.
 */
const COLUMNS = ['allergies', 'medical_conditions'];

export async function up(knex) {
  for (const column of COLUMNS) {
    if (!(await knex.schema.hasColumn('customers', column))) {
      await knex.schema.alterTable('customers', (table) => {
        table.text(column);
      });
    }
  }
}

export async function down(knex) {
  for (const column of COLUMNS) {
    if (await knex.schema.hasColumn('customers', column)) {
      await knex.schema.alterTable('customers', (table) => {
        table.dropColumn(column);
      });
    }
  }
}
