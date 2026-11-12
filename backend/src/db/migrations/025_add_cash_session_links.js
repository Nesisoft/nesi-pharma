/**
 * Migration: Link sales and refunds to the cash session (till) they went
 * through
 *
 * Cash-up used to guess which sales and refunds belonged to a till from who
 * made them and when. A refund that a pharmacist paid out of a cashier's
 * drawer was never taken off that drawer, so the cashier's cash-up showed a
 * difference that wasn't there. POST /sales and POST /returns now record the
 * till's open session in cash_session_id (see services/cashSessions.js).
 *
 * - Nullable, and existing rows are NOT filled in: a correlated update over
 *   every sale would run at startup, after the safety copy, and could go past
 *   the 60 s the desktop app gives the backend to start. Cash-up still finds
 *   sales and refunds without a link by the old rule (same user, same branch,
 *   while the session was open).
 * - Sales made while no session was open stay unlinked.
 * - Adding a nullable column is a quick schema change in SQLite (no table
 *   copy); each index is one pass over its table.
 * - A database whose migration list was edited can already have the column,
 *   with or without its index: each step is skipped when it is already done.
 */
const LINKED_TABLES = ['sales', 'returns'];

const indexName = (tableName) => `${tableName}_cash_session_id_index`;

export async function up(knex) {
  for (const tableName of LINKED_TABLES) {
    if (!(await knex.schema.hasColumn(tableName, 'cash_session_id'))) {
      await knex.schema.alterTable(tableName, (table) => {
        table.string('cash_session_id', 36);
      });
    }
    await knex.raw(`CREATE INDEX IF NOT EXISTS ?? ON ?? (??)`, [indexName(tableName), tableName, 'cash_session_id']);
  }
}

export async function down(knex) {
  for (const tableName of LINKED_TABLES) {
    await knex.raw('DROP INDEX IF EXISTS ??', [indexName(tableName)]);
    if (await knex.schema.hasColumn(tableName, 'cash_session_id')) {
      await knex.schema.alterTable(tableName, (table) => {
        table.dropColumn('cash_session_id');
      });
    }
  }
}
