/**
 * Migration: Number documents from a counter table
 *
 * Document numbers (SL-2026-0001) used to be worked out from the highest
 * number already in the table, sorted as text: after SL-2026-9999 every sale
 * got SL-2026-10000, and documents saved outside a transaction could share a
 * number. Numbers now come from document_counters, one row per document type,
 * scope (branch or organization) and year, updated in the same transaction as
 * the document (nextDocumentNumber() in src/utils/helpers.js).
 *
 * - The counters start at the highest number already used: the numeric
 *   maximum of numbers in the exact PREFIX-YYYY-N format (1 to 9 digits).
 *   Anything else (lowercase, extra text, absurdly long) is ignored.
 * - Existing documents are never renumbered: receipts, POs and invoices
 *   already printed keep their numbers, duplicates included.
 * - A UNIQUE index on (scope, number) covers only documents created from now
 *   on (created_at at or after this migration's time), so it can be built
 *   whatever duplicates the old data holds. Each index is created in its own
 *   savepoint: if one still fails, the error is logged and the app starts
 *   anyway (the counter keeps numbers unique); the backend retries a missing
 *   index at every start (ensureDocumentNumberIndexes()).
 *
 * Everything is set-based (one statement per table), so the migration stays
 * fast on big databases: the desktop app gives the backend 60 s to start,
 * including the safety copy taken before migrations.
 */
import { createLogger } from '../../utils/logger.js';

const log = createLogger('migration-023');

// A frozen copy of the app's document types: this migration must keep doing
// the same thing even if the app's list changes later
const DOCUMENTS = [
  { type: 'sale', table: 'sales', column: 'sale_number', prefix: 'SL', scope: 'branch_id' },
  { type: 'return', table: 'returns', column: 'return_number', prefix: 'RET', scope: 'branch_id' },
  { type: 'cash_session', table: 'cash_sessions', column: 'session_number', prefix: 'CS', scope: 'branch_id' },
  { type: 'prescription', table: 'prescriptions', column: 'prescription_number', prefix: 'RX', scope: 'organization_id' },
  { type: 'purchase_order', table: 'purchase_orders', column: 'po_number', prefix: 'PO', scope: 'organization_id' },
  { type: 'goods_receipt', table: 'goods_receipts', column: 'grn_number', prefix: 'GRN', scope: 'organization_id' },
  { type: 'supplier_invoice', table: 'supplier_invoices', column: 'invoice_number', prefix: 'SI', scope: 'organization_id' },
  { type: 'supplier_payment', table: 'supplier_payments', column: 'payment_reference', prefix: 'PAY', scope: 'organization_id' },
];

// The two number columns that had no index of their own (the others got one
// when their table was created): the app looks numbers up before using them
const NUMBER_INDEXES = [
  { name: 'cash_sessions_session_number_index', table: 'cash_sessions', column: 'session_number' },
  { name: 'supplier_payments_payment_reference_index', table: 'supplier_payments', column: 'payment_reference' },
];

function indexName(doc) {
  return `${doc.table}_${doc.scope}_${doc.column}_unique`;
}

function isSqlite(knex) {
  return /sqlite/i.test(knex.client.config.client || '');
}

/**
 * Start each (scope, year) counter at the highest number already used.
 * PREFIX-YYYY-N: '-' at prefix+1, the year at prefix+2..prefix+5, '-' at
 * prefix+6 and the number from prefix+7 (SQLite positions start at 1)
 */
async function seedCounters(knex, doc, updatedAt) {
  const p = doc.prefix.length;
  await knex.raw(
    `INSERT INTO document_counters (document_type, scope_id, year, last_number, updated_at)
     SELECT ?, scope_id, year, MAX(number), ?
       FROM (SELECT ${doc.scope} AS scope_id,
                    CAST(substr(${doc.column}, ${p + 2}, 4) AS INTEGER) AS year,
                    CAST(substr(${doc.column}, ${p + 7}) AS INTEGER) AS number
               FROM ${doc.table}
              WHERE ${doc.column} GLOB '${doc.prefix}-[0-9][0-9][0-9][0-9]-[0-9]*'
                AND substr(${doc.column}, ${p + 7}) NOT GLOB '*[^0-9]*'
                AND length(substr(${doc.column}, ${p + 7})) <= 9
                AND ${doc.scope} IS NOT NULL
                AND ${doc.scope} <> '')
      GROUP BY scope_id, year`,
    [doc.type, updatedAt]
  );
}

async function createUniqueIndex(knex, doc, since) {
  try {
    // A savepoint: a failure here must not end the migration's transaction
    await knex.transaction(async (savepoint) => {
      await savepoint.raw(
        `CREATE UNIQUE INDEX IF NOT EXISTS ${indexName(doc)} ON ${doc.table} (${doc.scope}, ${doc.column}) ` +
          `WHERE created_at >= '${since}'`
      );
    });
    return true;
  } catch (error) {
    log.error(
      { err: error, index: indexName(doc) },
      'Could not add the unique document number index; numbers still come from document_counters, and the next start tries again'
    );
    return false;
  }
}

export async function up(knex) {
  const started = Date.now();
  // Documents created from now on must have unique numbers; older ones are
  // left as they are. Written into the index definitions as a literal.
  const since = new Date().toISOString();

  await knex.schema.createTable('document_counters', (table) => {
    table.string('document_type', 30).notNullable();
    table.string('scope_id', 36).notNullable();
    table.integer('year').notNullable();
    table.integer('last_number').notNullable();
    table.datetime('updated_at').notNullable();
    table.primary(['document_type', 'scope_id', 'year']);
  });

  for (const index of NUMBER_INDEXES) {
    await knex.raw(`CREATE INDEX IF NOT EXISTS ${index.name} ON ${index.table} (${index.column})`);
  }

  const sqlite = isSqlite(knex);
  const failed = [];
  for (const doc of DOCUMENTS) {
    // GLOB is SQLite's; elsewhere nextDocumentNumber() starts each counter
    // from the table the first time it is used, with the same rules
    if (sqlite) {
      await seedCounters(knex, doc, since);
    }
    if (!(await createUniqueIndex(knex, doc, since))) {
      failed.push(indexName(doc));
    }
  }

  log.info({ ms: Date.now() - started, since, failedIndexes: failed }, 'Document counters added');
}

export async function down(knex) {
  for (const doc of DOCUMENTS) {
    await knex.raw(`DROP INDEX IF EXISTS ${indexName(doc)}`);
  }
  for (const index of NUMBER_INDEXES) {
    await knex.raw(`DROP INDEX IF EXISTS ${index.name}`);
  }
  await knex.schema.dropTableIfExists('document_counters');
}
