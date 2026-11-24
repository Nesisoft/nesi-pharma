/**
 * Migration: what each sale line was paid (1.3.0)
 *
 * A sale's cart discount was spread over its lines again by every refund,
 * report and receipt, each with its own rounding, so a sale's refunds could
 * add up to more or less than it took, product figures didn't add up to the
 * sales totals, and receipts didn't add up after a refund. Now the sale's
 * total is split over its lines once and stored: sale_items.paid_amount, in
 * whole pesewas, by the largest remainder (the rule of allocate() in
 * constants/money.js: by line value, a remaining pesewa to the larger
 * share's remainder, then the larger line, then the earlier line).
 * POST /sales stores it for new sales; refunds, reports and receipts read it.
 *
 * Existing sales are filled here in exact integer arithmetic (the same
 * parts as allocate()), in chunks of 50,000 sales, each its own short
 * transaction that records the last sale done, with a progress message to
 * the desktop app after each (as migration 029). Lines without a sale keep
 * their own subtotal. The whole-pesewa triggers of sale_items are created
 * again with the new column.
 */
import { createLogger } from '../../utils/logger.js';

const log = createLogger('migration-030');

// Each chunk its own transaction (see above)
export const config = { transaction: false };

// sale_items' money columns with the new one, for its guard triggers
const SALE_ITEM_MONEY = ['cost_price', 'unit_price', 'discount_amount', 'subtotal', 'refunded_amount', 'paid_amount'];
const ROWID_DONE = 'money_030_rowid:sales';
const CHUNK_SALES = 50000;

function reportProgress(done, total) {
  return new Promise((resolve) => {
    if (!process.send || !process.connected) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, 1000);
    process.send({ type: 'progress', task: 'paid-amounts', done, total, label: 'Updating your data for this version...' }, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function readInfo(knex, key) {
  const row = await knex('database_info').where('key', key).first('value');
  return row ? row.value : null;
}

function writeInfo(knex, key, value) {
  return knex('database_info').insert({ key, value, updated_at: new Date().toISOString() }).onConflict('key').merge();
}

// Largest-remainder split of each sale's total over its lines, for the
// sales with rowid in [from, to]. Integer arithmetic throughout.
const FILL_SQL = `
WITH lines AS (
  SELECT si.rowid AS rid, si.sale_id,
    MAX(0, CAST(COALESCE(si.subtotal, 0) AS INTEGER)) AS w,
    CAST(COALESCE(s.total_amount, 0) AS INTEGER) AS total
  FROM sales s JOIN sale_items si ON si.sale_id = s.id
  WHERE s.rowid BETWEEN ? AND ?
),
basis AS (
  SELECT rid, sale_id, total, w,
    SUM(w) OVER (PARTITION BY sale_id) AS wsum,
    COUNT(*) OVER (PARTITION BY sale_id) AS n,
    ROW_NUMBER() OVER (PARTITION BY sale_id ORDER BY rid) AS idx
  FROM lines
),
parts AS (
  SELECT rid, sale_id, total, idx,
    CASE WHEN wsum > 0 THEN w ELSE 1 END AS bw,
    CASE WHEN wsum > 0 THEN wsum ELSE n END AS bsum
  FROM basis
),
floors AS (
  SELECT rid, sale_id, total, idx, bw,
    (ABS(total) * bw) / bsum AS fl,
    (ABS(total) * bw) % bsum AS rem
  FROM parts
),
ranked AS (
  SELECT rid, total, fl,
    ROW_NUMBER() OVER (PARTITION BY sale_id ORDER BY rem DESC, bw DESC, idx ASC) AS rk,
    ABS(total) - SUM(fl) OVER (PARTITION BY sale_id) AS left_over
  FROM floors
)
UPDATE sale_items
SET paid_amount = (CASE WHEN ranked.total < 0 THEN -1 ELSE 1 END) * (ranked.fl + CASE WHEN ranked.rk <= ranked.left_over THEN 1 ELSE 0 END)
FROM ranked
WHERE sale_items.rowid = ranked.rid`;

function guardStatements() {
  const notWhole = SALE_ITEM_MONEY
    .map((column) => `(NEW.${column} IS NOT NULL AND (typeof(NEW.${column}) NOT IN ('integer', 'real') OR NEW.${column} <> ROUND(NEW.${column})))`)
    .join(' OR ');
  const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
  return [
    'DROP TRIGGER IF EXISTS money_whole_pesewas_sale_items_insert',
    'DROP TRIGGER IF EXISTS money_whole_pesewas_sale_items_update',
    `CREATE TRIGGER money_whole_pesewas_sale_items_insert BEFORE INSERT ON sale_items ${body}`,
    `CREATE TRIGGER money_whole_pesewas_sale_items_update BEFORE UPDATE OF ${SALE_ITEM_MONEY.join(', ')} ON sale_items ${body}`,
  ];
}

export async function up(knex) {
  if (!(await knex.schema.hasColumn('sale_items', 'paid_amount'))) {
    await knex.schema.alterTable('sale_items', (table) => {
      table.decimal('paid_amount', 10, 2);
    });
  }

  const started = Date.now();
  const range = await knex('sales').first(knex.raw('MIN(rowid) AS low, MAX(rowid) AS high'));
  const doneUpTo = await readInfo(knex, ROWID_DONE);
  const start = doneUpTo === null ? Number(range?.low ?? 1) : Number(doneUpTo) + 1;
  const high = range?.high === null || range?.high === undefined ? 0 : Number(range.high);
  const total = Math.max(1, Math.ceil((high - start + 1) / CHUNK_SALES));
  let done = 0;
  await reportProgress(0, total);
  for (let from = start; from <= high; from += CHUNK_SALES) {
    const to = from + CHUNK_SALES - 1;
    await knex.transaction(async (trx) => {
      await trx.raw(FILL_SQL, [from, to]);
      await writeInfo(trx, ROWID_DONE, String(to));
    });
    done += 1;
    await reportProgress(done, total);
  }

  await knex.transaction(async (trx) => {
    // Lines without a sale (none in normal use): their own subtotal
    await trx.raw('UPDATE sale_items SET paid_amount = COALESCE(subtotal, 0) WHERE paid_amount IS NULL');
    for (const statement of guardStatements()) await trx.raw(statement);
    await trx('database_info').where('key', ROWID_DONE).delete();
  });
  await reportProgress(total, total);
  log.info({ durationMs: Date.now() - started }, 'Sale lines: paid amounts stored');
}

export async function down(knex) {
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_sale_items_insert');
  await knex.raw('DROP TRIGGER IF EXISTS money_whole_pesewas_sale_items_update');
  await knex.schema.alterTable('sale_items', (table) => {
    table.dropColumn('paid_amount');
  });
  // The guard triggers without the column (migration 029's)
  const columns = SALE_ITEM_MONEY.filter((column) => column !== 'paid_amount');
  const notWhole = columns
    .map((column) => `(NEW.${column} IS NOT NULL AND (typeof(NEW.${column}) NOT IN ('integer', 'real') OR NEW.${column} <> ROUND(NEW.${column})))`)
    .join(' OR ');
  const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
  await knex.raw(`CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_sale_items_insert BEFORE INSERT ON sale_items ${body}`);
  await knex.raw(`CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_sale_items_update BEFORE UPDATE OF ${columns.join(', ')} ON sale_items ${body}`);
}
