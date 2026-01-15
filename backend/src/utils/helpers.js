import { v4 as uuidv4 } from 'uuid';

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
