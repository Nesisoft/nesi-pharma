import { v4 as uuidv4 } from 'uuid';
import { createLogger } from './logger.js';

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
 * Round a money amount to 2 decimal places. Money is still stored as REAL
 * (see docs/ROADMAP.md), so round every amount the server computes with this.
 */
export function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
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
 * on to the error-handling middleware
 */
export function handleRouteError(error, res, next) {
  if (error instanceof ApiError) {
    return res.status(error.status).json(errorResponse(error.code, error.message));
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
 * Generate a reference number with prefix
 * Format: PREFIX-YYYY-NNNN
 * @param {object} db - Knex database instance
 * @param {string} table - Table name
 * @param {string} column - Column name for the reference number
 * @param {string} prefix - Prefix for the reference number (e.g., 'SL', 'PO')
 * @param {string} scopeId - The ID value for scoping (organization_id or branch_id)
 * @param {string} scopeColumn - The column to use for scoping (defaults to 'organization_id', can be 'branch_id')
 */
export async function generateReferenceNumber(db, table, column, prefix, scopeId, scopeColumn = 'organization_id') {
  const year = new Date().getFullYear();
  const pattern = `${prefix}-${year}-%`;

  let query = db(table).where(column, 'like', pattern);

  // Only add scope filter if scopeId is provided and the column exists
  if (scopeId && scopeColumn) {
    query = query.where(scopeColumn, scopeId);
  }

  const lastRecord = await query.orderBy(column, 'desc').first();

  let nextNumber = 1;
  if (lastRecord && lastRecord[column]) {
    const match = lastRecord[column].match(/-(\d+)$/);
    if (match) {
      nextNumber = parseInt(match[1]) + 1;
    }
  }

  return `${prefix}-${year}-${String(nextNumber).padStart(4, '0')}`;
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
