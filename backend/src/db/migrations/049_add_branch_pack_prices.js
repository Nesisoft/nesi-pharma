/**
 * Migration: a pack's own price per branch (cloud phase 1; owner's decisions
 * of 2026-12-04, roadmap section 8)
 *
 * A pack (product_packs, migration 044) keeps one price for the whole
 * pharmacy, or none (size x the batch's price). A branch can set its own,
 * which replaces it at that branch only: one row per pack and branch. A
 * branch without one sells at the pharmacy's price, so a pharmacy with one
 * branch sees no change.
 *
 * Money in whole pesewas (migration 029): written for both databases (after
 * the PostgreSQL baseline), a bigint column, and on SQLite the guard
 * triggers that refuse anything else (MONEY_NOT_PESEWAS;
 * utils/moneyDb.js MONEY_COLUMNS re-creates them at each start).
 */
import { isSqlite } from '../dialect.js';

const TABLE = 'branch_pack_prices';

// A frozen copy of utils/moneyDb.js moneyGuardStatements() for this table
function guardStatements() {
  const notWhole = "(NEW.selling_price IS NOT NULL AND (typeof(NEW.selling_price) NOT IN ('integer', 'real') OR NEW.selling_price <> ROUND(NEW.selling_price)))";
  const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
  return [
    `CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_${TABLE}_insert BEFORE INSERT ON ${TABLE} ${body}`,
    `CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_${TABLE}_update BEFORE UPDATE OF selling_price ON ${TABLE} ${body}`,
  ];
}

export async function up(knex) {
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.text('pack_id').notNullable();
      table.text('branch_id').notNullable();
      // Whole pesewas: the price of one pack at this branch
      table.bigInteger('selling_price').notNullable();
      table.text('updated_by');
      table.text('created_at').notNullable();
      table.text('updated_at').notNullable();
      table.primary(['pack_id', 'branch_id']);
      table.index(['branch_id'], 'branch_pack_prices_branch_id_index');
    });
  }
  if (isSqlite(knex)) {
    for (const statement of guardStatements()) await knex.raw(statement);
  }
}

export async function down(knex) {
  if (isSqlite(knex)) {
    await knex.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${TABLE}_insert`);
    await knex.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${TABLE}_update`);
  }
  await knex.schema.dropTableIfExists(TABLE);
}
