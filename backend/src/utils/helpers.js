import { roundMoney as roundMoneyShared } from '../constants/money.js';
import { randomUUID as uuidv4 } from 'node:crypto';
import { createLogger } from './logger.js';
import { isSqlite, isUniqueViolation, lockForUpdate } from '../db/dialect.js';

const log = createLogger('helpers');

/**
 * Generate a UUID
 */
export function generateId() {
  return uuidv4();
}

/**
 * Get current ISO timestamp
 */
export function now() {
  return new Date().toISOString();
}

/**
 * Get today's date on this computer as YYYY-MM-DD (the format expiry dates are stored in)
 */
export function today() {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Round an amount in cedis to the pesewa, half away from zero (the shared
 * rule in constants/money.js). The server works in pesewas (utils/moneyDb.js);
 * this is for amounts read in cedis, such as a spreadsheet's prices.
 */
export function roundMoney(value) {
  return roundMoneyShared(value);
}

/**
 * Read a number sent in a request body (a number or a numeric string).
 * Returns null for anything else, including NaN and Infinity.
 */
export function parseNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

/**
 * An error that becomes an API error response. Throwing it inside a
 * db.transaction() callback rolls the whole transaction back; the route's
 * catch block then answers with handleRouteError().
 */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Answer with an ApiError's status and errorResponse(); pass any other error
 * on to the error-handling middleware. A document saved with a number that
 * is already used (the unique index refused it) is answered as a 409.
 */
export function handleRouteError(error, res, next) {
  const apiError = error instanceof ApiError ? error : documentNumberConflict(error);
  if (apiError) {
    return res.status(apiError.status).json(errorResponse(apiError.code, apiError.message));
  }
  next(error);
}

/**
 * Format a successful response
 */
export function successResponse(data, timestamp = null) {
  return {
    success: true,
    data,
    timestamp: timestamp || now()
  };
}

/**
 * Format an error response
 */
export function errorResponse(code, message) {
  return {
    success: false,
    error: { code, message }
  };
}

/**
 * Format a paginated response
 */
export function paginatedResponse(data, total, page, limit) {
  return {
    success: true,
    data,
    total,
    page,
    limit,
    timestamp: now()
  };
}

/**
 * Parse pagination parameters from query string
 */
export function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 50));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

/**
 * The numbered documents: PREFIX-YYYY-NNNN, one sequence per type, scope
 * (branch or organization, as below) and year. Sales, returns and cash
 * sessions are numbered per branch; the others per organization.
 * (Migration 023 has its own frozen copy of this list.)
 */
export const DOCUMENT_TYPES = Object.freeze({
  sale: { table: 'sales', column: 'sale_number', prefix: 'SL', scope: 'branch_id', label: 'sale' },
  return: { table: 'returns', column: 'return_number', prefix: 'RET', scope: 'branch_id', label: 'return' },
  cash_session: { table: 'cash_sessions', column: 'session_number', prefix: 'CS', scope: 'branch_id', label: 'cash session' },
  prescription: { table: 'prescriptions', column: 'prescription_number', prefix: 'RX', scope: 'organization_id', label: 'prescription' },
  purchase_order: { table: 'purchase_orders', column: 'po_number', prefix: 'PO', scope: 'organization_id', label: 'purchase order' },
  goods_receipt: { table: 'goods_receipts', column: 'grn_number', prefix: 'GRN', scope: 'organization_id', label: 'goods receipt' },
  supplier_invoice: { table: 'supplier_invoices', column: 'invoice_number', prefix: 'SI', scope: 'organization_id', label: 'supplier invoice' },
  supplier_payment: { table: 'supplier_payments', column: 'payment_reference', prefix: 'PAY', scope: 'organization_id', label: 'supplier payment' },
  stock_take: { table: 'stock_takes', column: 'stock_take_number', prefix: 'ST', scope: 'branch_id', label: 'stock take' },
  supplier_return: { table: 'supplier_returns', column: 'return_number', prefix: 'SR', scope: 'organization_id', label: 'supplier return' },
  expense: { table: 'expenses', column: 'expense_number', prefix: 'EXP', scope: 'organization_id', label: 'expense' },
  recall: { table: 'recalls', column: 'recall_number', prefix: 'RC', scope: 'organization_id', label: 'recall' },
});

// How many numbers already in use nextDocumentNumber() steps over before it
// gives up (only rows written outside the counter can be in the way)
export const DOCUMENT_NUMBER_SKIP_LIMIT = 1000;

// Counter seeds ignore longer numbers: they can't come from this app, and a
// huge one would stop the sequence (and overflow SQLite's integers)
const SEED_NUMBER = /^\d{1,9}$/;

function documentType(type) {
  const spec = DOCUMENT_TYPES[type];
  if (!spec) {
    throw new Error(`Unknown document type: ${type}`);
  }
  return spec;
}

export function formatDocumentNumber(type, year, number) {
  return `${documentType(type).prefix}-${year}-${String(number).padStart(4, '0')}`;
}

/**
 * The name of the unique (scope, number) index of a document table
 * (created by migration 023, re-created by ensureDocumentNumberIndexes())
 */
export function documentNumberIndexName(type) {
  const { table, scope, column } = documentType(type);
  return `${table}_${scope}_${column}_unique`;
}

function documentNumberConflictError(spec) {
  return new ApiError(
    409,
    'DOCUMENT_NUMBER_CONFLICT',
    `This ${spec.label} wasn't saved because its number is already used by another ${spec.label}. ` +
      'Try again. If it keeps happening, contact Adurofie support.'
  );
}

/**
 * The highest number used for this type, scope and year, from the documents
 * themselves (0 if none). Counts only numbers in the exact PREFIX-YYYY-N
 * format with 1 to 9 digits, compared as numbers, never sorted as text.
 */
async function highestUsedNumber(trx, spec, scopeId, year) {
  const start = `${spec.prefix}-${year}-`;
  // Every number starting with "PREFIX-YYYY-": "." is the character after "-"
  const numbers = await trx(spec.table)
    .where(spec.scope, scopeId)
    .where(spec.column, '>=', start)
    .where(spec.column, '<', `${spec.prefix}-${year}.`)
    .pluck(spec.column);

  let highest = 0;
  for (const value of numbers) {
    if (typeof value !== 'string' || !value.startsWith(start)) continue;
    const digits = value.slice(start.length);
    if (SEED_NUMBER.test(digits)) {
      highest = Math.max(highest, Number(digits));
    }
  }
  return highest;
}

async function documentNumberTaken(trx, spec, scopeId, number) {
  // Looked up by number alone so SQLite uses the number's index (with the
  // scope in the WHERE it may scan the whole branch instead); a number is
  // shared by at most a few branches or organizations
  const scopes = await trx(spec.table).where(spec.column, number).pluck(spec.scope);
  return scopes.includes(scopeId);
}

/**
 * The next number for a new document, e.g. SL-2026-0042 (four digits or more:
 * SL-2026-9999 is followed by SL-2026-10000). Call it inside the transaction
 * that saves the document: the counter row is updated in that transaction, so
 * a document that isn't saved gives its number back. Concurrent requests: the
 * single SQLite connection runs them one at a time; on PostgreSQL the counter
 * row is locked until the document is saved.
 *
 * - The counter (document_counters) starts at the highest number already
 *   used, the first time a scope and year is numbered.
 * - Numbers that are already used (rows written outside the counter, e.g. by
 *   an import or a hand edit) are skipped. After DOCUMENT_NUMBER_SKIP_LIMIT
 *   of them it jumps past the highest number used; if even that is taken the
 *   request fails with a 409 instead of saving a duplicate.
 *
 * @param {object} trx - Knex transaction (db.transaction(async (trx) => ...))
 * @param {string} type - A key of DOCUMENT_TYPES ('sale', 'purchase_order', ...)
 * @param {string} scopeId - The branch id (sales, returns, cash sessions) or organization id
 * @param {Date} [date] - Its year goes into the number (this computer's local year)
 */
export async function nextDocumentNumber(trx, type, scopeId, date = new Date()) {
  const spec = documentType(type);
  if (!trx || !trx.isTransaction) {
    throw new Error('nextDocumentNumber() must be called with a transaction (db.transaction(async (trx) => ...))');
  }
  if (!scopeId) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      spec.scope === 'branch_id'
        ? `A branch is needed to number this ${spec.label}. Choose a branch, or ask an administrator to assign you one.`
        : `An organization is needed to number this ${spec.label}.`
    );
  }

  const year = date.getFullYear();
  const key = { document_type: type, scope_id: scopeId, year };
  // Locked until the document is saved: on PostgreSQL another till waits here
  // for this number to be taken (SQLite runs one transaction at a time)
  let counter = await lockForUpdate(trx('document_counters').where(key)).first('last_number');
  if (!counter && !isSqlite(trx)) {
    // The first document of this scope and year: make its counter row (another
    // till making it at the same moment waits for this one), then lock it
    await trx('document_counters')
      .insert({ ...key, last_number: await highestUsedNumber(trx, spec, scopeId, year), updated_at: now() })
      .onConflict(['document_type', 'scope_id', 'year'])
      .ignore();
    counter = await lockForUpdate(trx('document_counters').where(key)).first('last_number');
  }
  let number = (counter ? Number(counter.last_number) : await highestUsedNumber(trx, spec, scopeId, year)) + 1;

  let skipped = 0;
  let restarted = false;
  while (await documentNumberTaken(trx, spec, scopeId, formatDocumentNumber(type, year, number))) {
    number += 1;
    skipped += 1;
    if (skipped >= DOCUMENT_NUMBER_SKIP_LIMIT) {
      // Far behind the documents: carry on after the highest number used
      if (restarted) {
        log.error({ type, scopeId, year, number }, 'No free document number after the counter');
        throw documentNumberConflictError(spec);
      }
      restarted = true;
      skipped = 0;
      number = Math.max(number, (await highestUsedNumber(trx, spec, scopeId, year)) + 1);
    }
  }
  if (!Number.isSafeInteger(number)) {
    throw documentNumberConflictError(spec);
  }
  if (skipped > 0 || restarted) {
    log.warn({ type, scopeId, year, number }, 'Skipped document numbers that were already used');
  }

  await trx('document_counters')
    .insert({ ...key, last_number: number, updated_at: now() })
    .onConflict(['document_type', 'scope_id', 'year'])
    .merge(['last_number', 'updated_at']);

  return formatDocumentNumber(type, year, number);
}

/**
 * The 409 ApiError for a database error that is a document saved with a
 * number already used in its scope (the unique index refused it), or null
 */
export function documentNumberConflict(error) {
  if (!error || error instanceof ApiError) return null;
  if (!isUniqueViolation(error)) return null;
  const spec = Object.values(DOCUMENT_TYPES).find((candidate) =>
    isUniqueViolation(error, {
      name: `${candidate.table}_${candidate.scope}_${candidate.column}_unique`,
      columns: `${candidate.table}.${candidate.column}`,
    })
  );
  if (!spec) return null;
  log.error({ err: error }, 'A document number was already used');
  return documentNumberConflictError(spec);
}

/**
 * Re-create a unique document number index that migration 023 couldn't
 * create (it logged why). Runs at every start, after the migrations; covers
 * documents created from now on. Never throws: the counter keeps numbers
 * unique without the index.
 *
 * @returns {Promise<{created: string[], missing: string[]|null}>} the index
 *   names created now, and the document types still without their index
 *   (null if that couldn't be checked)
 */
export async function ensureDocumentNumberIndexes(db) {
  const created = [];
  const missing = [];
  try {
    if (!isSqlite(db)) return { created, missing: null };
    if (!(await db.schema.hasTable('document_counters'))) return { created, missing: null };
    const existing = new Set(
      await db('sqlite_master').where('type', 'index').pluck('name')
    );
    for (const type of Object.keys(DOCUMENT_TYPES)) {
      const name = documentNumberIndexName(type);
      if (existing.has(name)) continue;
      const { table, scope, column } = DOCUMENT_TYPES[type];
      try {
        await db.raw(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${table} (${scope}, ${column}) WHERE created_at >= '${now()}'`
        );
        created.push(name);
        log.warn({ index: name }, 'Added a missing unique document number index');
      } catch (error) {
        missing.push(type);
        log.error({ err: error, index: name }, 'Could not add the unique document number index; numbers still come from document_counters');
      }
    }
  } catch (error) {
    log.error({ err: error }, 'Could not check the unique document number indexes');
    return { created, missing: null };
  }
  return { created, missing };
}

/**
 * The notice shown (with the backup notices) while some unique document
 * number indexes can't be created, or null when none is missing
 *
 * @param {string[]} missingTypes - Keys of DOCUMENT_TYPES
 */
export function documentNumberIndexNotice(missingTypes) {
  if (!missingTypes?.length) return null;
  const labels = missingTypes.map((type) => documentType(type).label);
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  return (
    `Adurofie couldn't switch on its extra check against repeated ${list} numbers. ` +
    'New numbers still come from a counter, so they don\'t repeat. ' +
    'It tries again at every start; if this message stays, contact Adurofie support.'
  );
}

/**
 * Create an audit log entry
 * @param {object} db - Knex database instance
 * @param {object} options - Audit log options
 * @param {string} options.organizationId - Organization ID (required)
 * @param {string} options.userId - User ID (required)
 * @param {string} options.entityType - Type of entity (e.g., 'user', 'sale', 'cash_session')
 * @param {string} options.action - Action performed (e.g., 'login', 'logout', 'create', 'update', 'delete')
 * @param {string} options.description - Human-readable description
 * @param {string} [options.branchId] - Branch ID (optional)
 * @param {string} [options.entityId] - Entity ID (optional)
 * @param {object} [options.oldValues] - Previous values (optional)
 * @param {object} [options.newValues] - New values (optional)
 * @param {object} [options.metadata] - Additional metadata (optional)
 * @param {string} [options.ipAddress] - IP address (optional)
 * @param {string} [options.userAgent] - User agent (optional)
 */
export async function createAuditLog(db, options) {
  try {
    const {
      organizationId,
      userId,
      entityType,
      action,
      description,
      branchId = null,
      entityId = null,
      oldValues = null,
      newValues = null,
      metadata = null,
      ipAddress = null,
      userAgent = null
    } = options;

    if (!organizationId || !userId || !entityType || !action || !description) {
      log.warn({ organizationId, userId, entityType, action, description }, 'createAuditLog: Missing required fields');
      return null;
    }

    const auditLog = {
      id: generateId(),
      organization_id: organizationId,
      branch_id: branchId,
      user_id: userId,
      entity_type: entityType,
      entity_id: entityId,
      action,
      description,
      old_values: oldValues ? JSON.stringify(oldValues) : null,
      new_values: newValues ? JSON.stringify(newValues) : null,
      metadata: metadata ? JSON.stringify(metadata) : null,
      ip_address: ipAddress,
      user_agent: userAgent,
      created_at: now()
    };

    await db('audit_logs').insert(auditLog);
    return auditLog;
  } catch (error) {
    // Log error but don't throw - audit logging should not break main functionality
    log.error({ err: error }, 'createAuditLog error');
    return null;
  }
}
