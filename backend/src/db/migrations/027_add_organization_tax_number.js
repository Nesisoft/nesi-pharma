/**
 * Migration: The pharmacy's tax number (TIN / VAT number)
 *
 * Settings > Pharmacy Info has always had a Tax/VAT Number field, but the
 * organizations table had no column for it, so what was typed there was
 * silently dropped. Receipts print it (services/runtimeSettings.js).
 *
 * - Nullable, no default and nothing to fill in: pharmacies that never typed
 *   a TIN simply have none, and old databases need no data change.
 * - Adding a nullable column is a quick schema change in SQLite (no table
 *   copy), so it adds nothing noticeable to the 60 s the desktop app gives
 *   the backend to start.
 * - A database that already has the column (an edited migration list) is
 *   left as it is.
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('organizations', 'tax_number'))) {
    await knex.schema.alterTable('organizations', (table) => {
      table.string('tax_number', 50);
    });
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('organizations', 'tax_number')) {
    await knex.schema.alterTable('organizations', (table) => {
      table.dropColumn('tax_number');
    });
  }
}
