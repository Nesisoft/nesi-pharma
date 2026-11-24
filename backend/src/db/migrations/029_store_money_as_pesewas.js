/**
 * Migration: store money as whole pesewas (1.3.0)
 *
 * Every money column held cedis as floating-point numbers (REAL), so sums
 * drifted (0.1 + 0.2 = 0.30000000000000004) and some amounts rounded the
 * wrong way. From here on they hold whole pesewas (12.50 cedis -> 1250).
 * The columns stay REAL (rebuilding 17 tables would take minutes on a big
 * database); triggers refuse anything that is not a whole number, and
 * database_info.money_unit = 'pesewas' records the change. The API still
 * sends cedis (backend/src/utils/moneyDb.js converts).
 *
 * Steps:
 * 1. Each table's money columns are converted with
 *    CAST(ROUND(ROUND(x * 100, 6)) AS INTEGER): rounding to 6 decimals
 *    first drops the binary noise, so 1.005 becomes 101 and 2.675 becomes
 *    268 (plain ROUND(x * 100) gets about 6% of half pesewas wrong). Text
 *    left in a money column ('1,250.00', 'abc') is read like a typed amount,
 *    0 when it is not one, and counted in the log.
 * 2. Derived figures are repaired: return lines add up to their refund
 *    (the difference goes to the largest line), sale lines' refunded
 *    amounts are the sum of their return lines, and supplier accounts are
 *    worked out again from their invoices and payments. Sale totals,
 *    refunds and payments as printed are never changed.
 * 3. The whole-pesewa triggers are created and the marker set.
 *
 * Big databases: each chunk of 50,000 rows is converted in its own short
 * transaction, which also records the last row done, and a progress
 * message goes to the desktop app after each (it extends its start-up wait
 * while they arrive). Nothing else scans or commits a whole table at once,
 * so no step takes much longer than a chunk, and a start cut off half-way
 * carries on from the next chunk. Running it again after the marker is set
 * changes nothing.
 *
 * The column list is a frozen copy of the 44 money columns in 17 tables as
 * they were at migration 028 (don't import the app's list here).
 */
import fsp from 'fs/promises';
import path from 'path';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('migration-029');

// Each chunk its own transaction (see above)
export const config = { transaction: false };

export const MONEY_COLUMNS_029 = Object.freeze({
  inventory: ['cost_price', 'selling_price'],
  customers: ['total_purchases'],
  sales: ['subtotal', 'discount_amount', 'tax_amount', 'total_amount', 'amount_tendered', 'change_amount', 'refund_total', 'net_amount'],
  sale_items: ['cost_price', 'unit_price', 'discount_amount', 'subtotal', 'refunded_amount'],
  sale_payments: ['amount'],
  returns: ['total_refund_amount'],
  return_items: ['unit_price', 'refund_amount'],
  purchase_orders: ['total_estimated_cost'],
  purchase_order_items: ['unit_cost'],
  goods_receipts: ['total_received_cost'],
  goods_receipt_items: ['unit_cost', 'selling_price'],
  supplier_invoices: ['subtotal', 'tax_amount', 'discount_amount', 'total_amount', 'amount_paid', 'balance_due'],
  supplier_invoice_items: ['unit_cost', 'line_total'],
  supplier_accounts: ['total_invoiced', 'total_paid', 'balance_due'],
  supplier_payments: ['amount'],
  cash_sessions: ['opening_balance', 'closing_balance', 'expected_balance', 'variance', 'cash_sales', 'cash_refunds'],
  held_carts: ['subtotal'],
});

export const MONEY_UNIT_KEY = 'money_unit';
const TABLE_DONE = (table) => `money_029_table:${table}`;
// The last rowid converted in a table not finished yet
const TABLE_ROWID = (table) => `money_029_rowid:${table}`;
const REPAIRS_DONE = 'money_029_repairs';
// Rows per UPDATE: about a second each on a slow PC
const CHUNK_ROWS = 50000;
// Free space needed besides the rollback journal of the biggest table
const SPACE_MARGIN_BYTES = 200 * 1024 * 1024;

const now = () => new Date().toISOString();

// A progress message to the desktop app, waited for so it is sent before
// the next (blocking) statement
function reportProgress(done, total) {
  return new Promise((resolve) => {
    if (!process.send || !process.connected) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, 1000);
    process.send({ type: 'progress', task: 'money', done, total, label: 'Updating your data for this version...' }, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function ensureInfoTable(knex) {
  if (!(await knex.schema.hasTable('database_info'))) {
    await knex.schema.createTable('database_info', (table) => {
      table.string('key', 100).primary();
      table.text('value');
      table.string('updated_at');
    });
  }
}

async function readInfo(knex, key) {
  const row = await knex('database_info').where('key', key).first('value');
  return row ? row.value : null;
}

function writeInfo(knex, key, value) {
  return knex('database_info').insert({ key, value, updated_at: now() }).onConflict('key').merge();
}

// '1,250.00', 'GHS 5', ' 12.5 ' -> pesewas; null when it is not an amount
export function textToPesewas(value) {
  let text = String(value ?? '').trim().replace(/^(GH\s?[₵¢]|GHS|GHC|[₵¢])\s*/i, '').replace(/\s+/g, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const pesewas = Number(Number(Number(text) * 100).toPrecision(12));
  return Number.isFinite(pesewas) ? Math.sign(pesewas) * Math.round(Math.abs(pesewas)) : null;
}

// Enough room for the biggest table's rollback journal, plus a margin
async function checkFreeSpace(knex) {
  const file = knex.client.connectionSettings?.filename;
  if (!file || file === ':memory:' || String(file).startsWith('file::memory:')) return;
  let size;
  let free;
  try {
    size = (await fsp.stat(file)).size;
    const stats = await fsp.statfs(path.dirname(path.resolve(file)));
    free = Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return; // can't tell: try anyway (a full disk rolls the table back)
  }
  const needed = Math.ceil(size * 0.6) + SPACE_MARGIN_BYTES;
  if (free < needed) {
    const mb = (bytes) => `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
    const error = new Error(
      `This update needs about ${mb(needed)} of free disk space to update your data, and only ${mb(free)} is free. ` +
        'Free up some space on the drive, then open the app again. Your data has not been changed.'
    );
    error.code = 'NOT_ENOUGH_SPACE_FOR_UPDATE';
    throw error;
  }
}

// What is left to convert in a table: the rowids from start to high
async function tablePlan(knex, table) {
  const range = await knex(table).first(knex.raw('MIN(rowid) AS low, MAX(rowid) AS high'));
  if (!range || range.low === null) return { table, start: 1, high: 0, chunks: 1 };
  const doneUpTo = await readInfo(knex, TABLE_ROWID(table));
  const start = doneUpTo === null ? Number(range.low) : Number(doneUpTo) + 1;
  const high = Number(range.high);
  return { table, start, high, chunks: Math.max(1, Math.ceil((high - start + 1) / CHUNK_ROWS)) };
}

async function convertTable(knex, plan, columns, progress) {
  const { table } = plan;
  const counts = {};
  const count = (column, kind, n = 1) => {
    if (!n) return;
    counts[column] = counts[column] || {};
    counts[column][kind] = (counts[column][kind] || 0) + n;
  };
  const sets = columns
    .map(
      (column) =>
        `${column} = CASE WHEN typeof(${column}) IN ('integer', 'real') THEN CAST(ROUND(ROUND(${column} * 100, 6)) AS INTEGER) ELSE ${column} END`
    )
    .join(', ');
  // For support: values that were not whole pesewas, or not numbers at all
  const checks = columns
    .flatMap((column) => [
      `SUM(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 ELSE 0 END) AS "${column}:text"`,
      `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ROUND(${column} * 100, 6) <> ROUND(ROUND(${column} * 100, 6)) THEN 1 ELSE 0 END) AS "${column}:fraction"`,
    ])
    .join(', ');
  const anyText = columns.map((column) => `typeof(${column}) IN ('text', 'blob')`).join(' OR ');

  for (let from = plan.start; from <= plan.high; from += CHUNK_ROWS) {
    const to = from + CHUNK_ROWS - 1;
    await knex.transaction(async (trx) => {
      const odd = await trx(table).whereBetween('rowid', [from, to]).first(trx.raw(checks));
      for (const [key, n] of Object.entries(odd || {})) {
        const [column, kind] = key.split(':');
        count(column, kind, Number(n) || 0);
      }
      // Text values are kept aside: the numeric UPDATE leaves them alone
      const texts = await trx(table)
        .whereBetween('rowid', [from, to])
        .whereRaw(anyText)
        .select(trx.raw(`rowid AS row_id, ${columns.join(', ')}`));
      await trx.raw(`UPDATE ${table} SET ${sets} WHERE rowid BETWEEN ? AND ?`, [from, to]);
      // Text left in a money column: read like a typed amount, 0 if it isn't one
      for (const row of texts) {
        for (const column of columns) {
          const value = row[column];
          if (typeof value !== 'string' && !Buffer.isBuffer(value)) continue;
          const pesewas = Buffer.isBuffer(value) ? null : textToPesewas(value);
          if (pesewas === null) count(column, 'unreadable');
          await trx.raw(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, [pesewas ?? 0, row.row_id]);
        }
      }
      await writeInfo(trx, TABLE_ROWID(table), String(to));
    });
    progress.done += 1;
    await reportProgress(progress.done, progress.total);
  }
  if (plan.high < plan.start) {
    progress.done += 1;
    await reportProgress(progress.done, progress.total);
  }
  await writeInfo(knex, TABLE_DONE(table), 'done');
  if (Object.keys(counts).length > 0) {
    log.warn({ table, counts }, 'Money values that were not whole pesewas or not numbers (converted)');
  }
}

async function repairDerivedFigures(knex) {
  await knex.transaction(async (trx) => {
    // 1. Return lines add up to their return's refund
    const mismatched = await trx('returns as r')
      .join('return_items as ri', 'ri.return_id', 'r.id')
      .groupBy('r.id')
      .havingRaw('SUM(ri.refund_amount) <> MAX(r.total_refund_amount)')
      .select('r.id', trx.raw('MAX(r.total_refund_amount) AS header'), trx.raw('SUM(ri.refund_amount) AS lines'));
    let repaired = 0;
    let skipped = 0;
    for (const refund of mismatched) {
      const difference = Number(refund.header) - Number(refund.lines);
      const largest = await trx('return_items')
        .where('return_id', refund.id)
        .orderBy('refund_amount', 'desc')
        .orderByRaw('rowid')
        .first(trx.raw('rowid AS row_id'), 'refund_amount');
      if (!largest || Number(largest.refund_amount) + difference < 0) {
        skipped += 1;
        continue;
      }
      await trx.raw('UPDATE return_items SET refund_amount = refund_amount + ? WHERE rowid = ?', [difference, largest.row_id]);
      repaired += 1;
    }

    // 2. A sale line's refunded amount is the sum of its return lines
    const refundedLines = await trx.raw(`UPDATE sale_items
      SET refunded_amount = (SELECT COALESCE(SUM(ri.refund_amount), 0) FROM return_items ri WHERE ri.sale_item_id = sale_items.id)
      WHERE id IN (SELECT sale_item_id FROM return_items WHERE sale_item_id IS NOT NULL)
        AND COALESCE(refunded_amount, 0) <> (SELECT COALESCE(SUM(ri.refund_amount), 0) FROM return_items ri WHERE ri.sale_item_id = sale_items.id)`);

    // 3. Supplier accounts from their invoices and payments. Payments on
    // cancelled or voided invoices are not counted as paid (counted here)
    const ACCOUNT_INVOICES = "si.supplier_id = supplier_accounts.supplier_id AND si.organization_id = supplier_accounts.organization_id AND si.status IN ('posted', 'partial', 'paid')";
    const invoiced = `COALESCE((SELECT SUM(si.total_amount) FROM supplier_invoices si WHERE ${ACCOUNT_INVOICES}), 0)`;
    const paid = `COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp JOIN supplier_invoices si ON sp.invoice_id = si.id WHERE ${ACCOUNT_INVOICES}), 0)`;
    const due = `COALESCE((SELECT SUM(si.balance_due) FROM supplier_invoices si WHERE ${ACCOUNT_INVOICES}), 0)`;
    const { changed } = await trx('supplier_accounts')
      .first(trx.raw(`COUNT(CASE WHEN ABS(COALESCE(total_invoiced, 0) - ${invoiced}) >= 1
        OR ABS(COALESCE(total_paid, 0) - ${paid}) >= 1
        OR ABS(COALESCE(balance_due, 0) - ${due}) >= 1 THEN 1 END) AS changed`));
    const { unallocated } = await trx('supplier_payments as sp')
      .join('supplier_invoices as si', 'sp.invoice_id', 'si.id')
      .whereIn('si.status', ['cancelled', 'voided'])
      .first(trx.raw('COUNT(*) AS unallocated'));
    await trx.raw(`UPDATE supplier_accounts SET total_invoiced = ${invoiced}, total_paid = ${paid}, balance_due = ${due}`);

    await writeInfo(trx, REPAIRS_DONE, 'done');
    log.info(
      {
        returnLinesRepaired: repaired,
        returnLinesSkipped: skipped,
        saleLinesRefundedFixed: Number(refundedLines?.changes ?? 0),
        supplierAccountsChanged: Number(changed) || 0,
        paymentsOnCancelledOrVoidedInvoices: Number(unallocated) || 0,
      },
      'Money figures repaired'
    );
  });
}

/**
 * The whole-pesewa triggers for these tables (BEFORE UPDATE OF the money
 * columns only, so a stock update doesn't check them). IF NOT EXISTS: safe
 * to run again.
 */
export function moneyGuardStatements(columnsByTable) {
  return Object.entries(columnsByTable).flatMap(([table, columns]) => {
    const notWhole = columns
      .map((column) => `(NEW.${column} IS NOT NULL AND (typeof(NEW.${column}) NOT IN ('integer', 'real') OR NEW.${column} <> ROUND(NEW.${column})))`)
      .join(' OR ');
    const body = `WHEN ${notWhole} BEGIN SELECT RAISE(ABORT, 'MONEY_NOT_PESEWAS'); END`;
    return [
      `CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_${table}_insert BEFORE INSERT ON ${table} ${body}`,
      `CREATE TRIGGER IF NOT EXISTS money_whole_pesewas_${table}_update BEFORE UPDATE OF ${columns.join(', ')} ON ${table} ${body}`,
    ];
  });
}

export async function up(knex) {
  await ensureInfoTable(knex);
  if ((await readInfo(knex, MONEY_UNIT_KEY)) === 'pesewas') {
    // Already converted (the migration's own record was lost): just the guards
    for (const statement of moneyGuardStatements(MONEY_COLUMNS_029)) await knex.raw(statement);
    return;
  }

  const tables = [];
  for (const table of Object.keys(MONEY_COLUMNS_029)) {
    if (!(await readInfo(knex, TABLE_DONE(table)))) tables.push(table);
  }
  if (tables.length > 0) await checkFreeSpace(knex);

  const started = Date.now();
  const plans = [];
  for (const table of tables) plans.push(await tablePlan(knex, table));
  const progress = { done: 0, total: plans.reduce((total, plan) => total + plan.chunks, 0) };
  await reportProgress(0, progress.total);
  for (const plan of plans) {
    await convertTable(knex, plan, MONEY_COLUMNS_029[plan.table], progress);
  }

  if (!(await readInfo(knex, REPAIRS_DONE))) await repairDerivedFigures(knex);

  await knex.transaction(async (trx) => {
    for (const statement of moneyGuardStatements(MONEY_COLUMNS_029)) await trx.raw(statement);
    await writeInfo(trx, MONEY_UNIT_KEY, 'pesewas');
    await trx('database_info').where('key', 'like', 'money_029_%').delete();
  });
  log.info({ tables: tables.length, durationMs: Date.now() - started }, 'Money stored as whole pesewas');
}

export async function down(knex) {
  await knex.transaction(async (trx) => {
    for (const [table, columns] of Object.entries(MONEY_COLUMNS_029)) {
      await trx.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_insert`);
      await trx.raw(`DROP TRIGGER IF EXISTS money_whole_pesewas_${table}_update`);
      const sets = columns.map((column) => `${column} = ${column} / 100.0`).join(', ');
      await trx.raw(`UPDATE ${table} SET ${sets}`);
    }
    if (await trx.schema.hasTable('database_info')) {
      await trx('database_info').where('key', MONEY_UNIT_KEY).delete();
    }
  });
}
